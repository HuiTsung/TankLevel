from __future__ import annotations

import asyncio
import secrets
from typing import Any, Callable

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from ..auth import (
    build_totp_uri,
    compute_pow_difficulty,
    create_session_token,
    generate_totp_secret,
    get_client_ip,
    get_hash_scheme,
    hash_password,
    is_authenticated,
    needs_rehash,
    require_admin,
    verify_password,
    verify_totp,
)
from ..config import SESSION_COOKIE_NAME, SESSION_TTL_SEC
from ..models import ChangePasswordRequest, LoginRequest, TotpActionRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(request: Request, response: Response, secret: str) -> None:
    token = create_session_token(secret, ttl_sec=SESSION_TTL_SEC)
    # Do NOT force secure=True because fnOS NAS LAN commonly runs over HTTP
    is_https = request.url.scheme == "https" or (
        request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SEC,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )


async def _run_password_op(request: Request, fn: Callable[..., Any], *args: Any) -> Any:
    sem: asyncio.Semaphore = request.app.state.auth_verify_semaphore
    async with sem:
        return await asyncio.to_thread(fn, *args)


def _format_lock_detail(scope: str, retry_after: int) -> str:
    if scope == "global":
        return f"系統偵測到大量異常登入嘗試，外網登入暫停，請於 {retry_after} 秒後再試"
    return f"登入失敗次數過多，請於 {retry_after} 秒後再試"


@router.get("/challenge")
async def get_challenge(request: Request) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    pow_manager = request.app.state.pow_manager
    client_ip = get_client_ip(request)
    totp_required = bool(db.get_setting("totp_secret"))

    retry_after, lock_scope = limiter.check_locked(client_ip)
    if retry_after > 0:
        return {
            "locked": True,
            "retry_after_sec": retry_after,
            "lock_scope": lock_scope,
            "pow_enabled": bool(request.app.state.require_pow),
            "challenge": None,
            "difficulty": 0,
            "expires_at": None,
            "totp_required": totp_required,
        }

    if not request.app.state.require_pow:
        return {
            "locked": False,
            "retry_after_sec": 0,
            "lock_scope": "",
            "pow_enabled": False,
            "challenge": None,
            "difficulty": 0,
            "expires_at": None,
            "totp_required": totp_required,
        }

    failure_level = limiter.get_recent_failure_level(client_ip)
    difficulty = compute_pow_difficulty(failure_level, request.app.state.pow_base_difficulty)
    secret = db.get_setting("session_secret")
    issued = pow_manager.issue(secret=secret, client_ip=client_ip, difficulty=difficulty)
    return {
        "locked": False,
        "retry_after_sec": 0,
        "lock_scope": "",
        "pow_enabled": True,
        "challenge": issued["challenge"],
        "difficulty": issued["difficulty"],
        "expires_at": issued["expires_at"],
        "totp_required": totp_required,
    }


@router.post("/login")
async def login(body: LoginRequest, request: Request, response: Response) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    pow_manager = request.app.state.pow_manager
    client_ip = get_client_ip(request)

    retry_after, lock_scope = limiter.check_locked(client_ip)
    if retry_after > 0:
        event_type = "global_locked" if lock_scope == "global" else "login_locked"
        db.insert_auth_audit(client_ip, event_type, f"鎖定期間嘗試登入（剩餘 {retry_after} 秒）")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=_format_lock_detail(lock_scope, retry_after),
            headers={"Retry-After": str(retry_after)},
        )

    secret = db.get_setting("session_secret")
    if request.app.state.require_pow:
        failure_level = limiter.get_recent_failure_level(client_ip)
        min_difficulty = compute_pow_difficulty(failure_level, request.app.state.pow_base_difficulty)
        pow_ok, pow_reason = pow_manager.verify_and_consume(
            secret=secret,
            client_ip=client_ip,
            challenge=body.pow_challenge,
            nonce=body.pow_nonce,
            min_difficulty=min_difficulty,
        )
        if not pow_ok:
            db.insert_auth_audit(client_ip, "pow_failed", f"PoW 驗證失敗 ({pow_reason})")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="安全運算驗證失敗或已過期，請重試",
            )

    stored_hash = db.get_setting("admin_password_hash", "") or ""
    pwd_ok = await _run_password_op(request, verify_password, body.password, stored_hash)

    totp_secret = db.get_setting("totp_secret")
    totp_ok = True
    matched_step = None
    if totp_secret:
        last_step_raw = db.get_setting("totp_last_step")
        last_step = int(last_step_raw) if last_step_raw and last_step_raw.isdigit() else None
        totp_ok, matched_step = verify_totp(
            totp_secret,
            body.totp_code or "",
            last_used_step=last_step,
        )

    if not (pwd_ok and totp_ok):
        lock_sec, scope, recent_fails = limiter.record_failure(client_ip)
        if lock_sec > 0:
            event_type = "global_locked" if scope == "global" else "login_locked"
            db.insert_auth_audit(
                client_ip,
                event_type,
                f"連續失敗觸發鎖定（{lock_sec} 秒）",
            )
        else:
            detail_msg = "密碼或雙重驗證碼錯誤" if totp_secret else "密碼錯誤"
            db.insert_auth_audit(client_ip, "login_failed", f"{detail_msg}（累計 {recent_fails} 次）")

        base_delay = float(request.app.state.login_fail_delay_base)
        if base_delay > 0:
            delay = min(base_delay * (2 ** min(max(recent_fails - 1, 0), 3)), 3.0)
            await asyncio.sleep(delay)

        if lock_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_format_lock_detail(scope, lock_sec),
                headers={"Retry-After": str(lock_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="密碼或雙重驗證碼錯誤" if totp_secret else "密碼錯誤",
        )

    # Upgrade legacy hash (e.g. PBKDF2) transparently to scrypt
    if needs_rehash(stored_hash):
        upgraded_hash = await _run_password_op(request, hash_password, body.password)
        db.set_setting("admin_password_hash", upgraded_hash)

    if totp_secret and matched_step is not None:
        db.set_setting("totp_last_step", str(matched_step))

    limiter.reset(client_ip)
    db.insert_auth_audit(client_ip, "login_success", "管理員登入成功")
    _set_session_cookie(request, response, secret)
    return {"authenticated": True}


@router.post("/logout")
async def logout(response: Response) -> dict:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"authenticated": False}


@router.get("/me")
async def me(request: Request) -> dict:
    return {"authenticated": is_authenticated(request)}


@router.put("/password", dependencies=[Depends(require_admin)])
async def change_password(
    body: ChangePasswordRequest,
    request: Request,
    response: Response,
) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    client_ip = get_client_ip(request)

    retry_after, lock_scope = limiter.check_locked(client_ip)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=_format_lock_detail(lock_scope, retry_after),
            headers={"Retry-After": str(retry_after)},
        )

    stored_hash = db.get_setting("admin_password_hash", "") or ""
    if not await _run_password_op(request, verify_password, body.current_password, stored_hash):
        lock_sec, scope, _ = limiter.record_failure(client_ip)
        db.insert_auth_audit(client_ip, "password_change_failed", "修改密碼時目前密碼不正確")
        if lock_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_format_lock_detail(scope, lock_sec),
                headers={"Retry-After": str(lock_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="目前密碼不正確",
        )

    new_hash = await _run_password_op(request, hash_password, body.new_password)
    new_secret = secrets.token_hex(32)
    db.set_setting("admin_password_hash", new_hash)
    db.set_setting("session_secret", new_secret)
    db.set_setting("using_default_password", "0")
    limiter.reset(client_ip)
    db.insert_auth_audit(client_ip, "password_changed", "已更新管理員密碼並輪替登入金鑰")
    _set_session_cookie(request, response, new_secret)
    return {"ok": True, "message": "管理員密碼已更新，其他裝置需重新登入"}


@router.get("/security", dependencies=[Depends(require_admin)])
async def get_security_status(request: Request) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    stored_hash = db.get_setting("admin_password_hash", "") or ""
    return {
        "is_default_password": db.get_setting("using_default_password") == "1",
        "hash_scheme": get_hash_scheme(stored_hash),
        "pow_enabled": bool(request.app.state.require_pow),
        "pow_base_difficulty": int(request.app.state.pow_base_difficulty),
        "totp_enabled": bool(db.get_setting("totp_secret")),
        "active_lockouts": limiter.get_active_lockouts(),
        "recent_logs": db.get_auth_audit_logs(limit=30),
    }


@router.post("/totp/setup", dependencies=[Depends(require_admin)])
async def setup_totp(request: Request) -> dict:
    db = request.app.state.db
    secret = generate_totp_secret()
    db.set_setting("totp_pending_secret", secret)
    return {
        "secret": secret,
        "otpauth_uri": build_totp_uri(secret, account="admin", issuer="TankLevel"),
    }


@router.post("/totp/enable", dependencies=[Depends(require_admin)])
async def enable_totp(
    body: TotpActionRequest,
    request: Request,
    response: Response,
) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    client_ip = get_client_ip(request)

    retry_after, lock_scope = limiter.check_locked(client_ip)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=_format_lock_detail(lock_scope, retry_after),
            headers={"Retry-After": str(retry_after)},
        )

    stored_hash = db.get_setting("admin_password_hash", "") or ""
    if not await _run_password_op(request, verify_password, body.current_password, stored_hash):
        lock_sec, scope, _ = limiter.record_failure(client_ip)
        db.insert_auth_audit(client_ip, "totp_failed", "啟用 2FA 時目前密碼不正確")
        if lock_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_format_lock_detail(scope, lock_sec),
                headers={"Retry-After": str(lock_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="目前密碼不正確",
        )

    pending_secret = db.get_setting("totp_pending_secret")
    if not pending_secret:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="尚未產生雙重驗證金鑰，請先點擊建立金鑰",
        )

    ok, matched_step = verify_totp(pending_secret, body.code)
    if not ok or matched_step is None:
        db.insert_auth_audit(client_ip, "totp_failed", "啟用 2FA 時驗證碼錯誤")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="雙重驗證碼不正確或已過期",
        )

    new_session_secret = secrets.token_hex(32)
    db.set_setting("totp_secret", pending_secret)
    db.set_setting("totp_last_step", str(matched_step))
    db.delete_setting("totp_pending_secret")
    db.set_setting("session_secret", new_session_secret)
    limiter.reset(client_ip)
    db.insert_auth_audit(client_ip, "totp_enabled", "已啟用 TOTP 雙重驗證並輪替登入金鑰")
    _set_session_cookie(request, response, new_session_secret)
    return {"ok": True, "message": "已啟用雙重驗證 (2FA)"}


@router.post("/totp/disable", dependencies=[Depends(require_admin)])
async def disable_totp(body: TotpActionRequest, request: Request) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    client_ip = get_client_ip(request)

    retry_after, lock_scope = limiter.check_locked(client_ip)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=_format_lock_detail(lock_scope, retry_after),
            headers={"Retry-After": str(retry_after)},
        )

    stored_hash = db.get_setting("admin_password_hash", "") or ""
    if not await _run_password_op(request, verify_password, body.current_password, stored_hash):
        lock_sec, scope, _ = limiter.record_failure(client_ip)
        db.insert_auth_audit(client_ip, "totp_failed", "停用 2FA 時目前密碼不正確")
        if lock_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_format_lock_detail(scope, lock_sec),
                headers={"Retry-After": str(lock_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="目前密碼不正確",
        )

    totp_secret = db.get_setting("totp_secret")
    if not totp_secret:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="目前尚未啟用雙重驗證",
        )

    last_step_raw = db.get_setting("totp_last_step")
    last_step = int(last_step_raw) if last_step_raw and last_step_raw.isdigit() else None
    ok, _ = verify_totp(totp_secret, body.code, last_used_step=last_step)
    if not ok:
        db.insert_auth_audit(client_ip, "totp_failed", "停用 2FA 時驗證碼錯誤")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="雙重驗證碼不正確或已過期",
        )

    db.delete_setting("totp_secret")
    db.delete_setting("totp_last_step")
    db.delete_setting("totp_pending_secret")
    limiter.reset(client_ip)
    db.insert_auth_audit(client_ip, "totp_disabled", "已停用 TOTP 雙重驗證")
    return {"ok": True, "message": "已停用雙重驗證 (2FA)"}


@router.post("/revoke-sessions", dependencies=[Depends(require_admin)])
async def revoke_sessions(request: Request, response: Response) -> dict:
    db = request.app.state.db
    client_ip = get_client_ip(request)
    new_secret = secrets.token_hex(32)
    db.set_setting("session_secret", new_secret)
    db.insert_auth_audit(client_ip, "sessions_revoked", "已強制登出所有其他裝置")
    _set_session_cookie(request, response, new_secret)
    return {"ok": True, "message": "已強制登出所有其他裝置"}


@router.delete("/lockouts", dependencies=[Depends(require_admin)])
async def clear_lockouts(request: Request) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    client_ip = get_client_ip(request)
    cleared = limiter.clear_all()
    db.insert_auth_audit(client_ip, "lockouts_cleared", f"已手動解除 {cleared} 筆鎖定狀態")
    return {"ok": True, "cleared": cleared}
