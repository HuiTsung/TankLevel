from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from ..auth import (
    create_session_token,
    get_client_ip,
    hash_password,
    is_authenticated,
    require_admin,
    verify_password,
)
from ..config import SESSION_COOKIE_NAME, SESSION_TTL_SEC
from ..models import ChangePasswordRequest, LoginRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/login")
async def login(body: LoginRequest, request: Request, response: Response) -> dict:
    db = request.app.state.db
    limiter = request.app.state.login_limiter
    client_ip = get_client_ip(request)

    retry_after = limiter.check_locked(client_ip)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"登入失敗次數過多，請於 {retry_after} 秒後再試",
            headers={"Retry-After": str(retry_after)},
        )

    stored_hash = db.get_setting("admin_password_hash", "")
    if not verify_password(body.password, stored_hash or ""):
        lock_sec = limiter.record_failure(client_ip)
        if lock_sec > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"登入失敗次數過多，請於 {lock_sec} 秒後再試",
                headers={"Retry-After": str(lock_sec)},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="密碼錯誤",
        )

    limiter.reset(client_ip)
    secret = db.get_setting("session_secret")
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
    return {"authenticated": True, "token": token}


@router.post("/logout")
async def logout(response: Response) -> dict:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"authenticated": False}


@router.get("/me")
async def me(request: Request) -> dict:
    return {"authenticated": is_authenticated(request)}


@router.put("/password", dependencies=[Depends(require_admin)])
async def change_password(body: ChangePasswordRequest, request: Request) -> dict:
    db = request.app.state.db
    stored_hash = db.get_setting("admin_password_hash", "")
    if not verify_password(body.current_password, stored_hash or ""):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="目前密碼不正確",
        )
    db.set_setting("admin_password_hash", hash_password(body.new_password))
    return {"ok": True, "message": "管理員密碼已更新"}
