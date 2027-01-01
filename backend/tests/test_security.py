from __future__ import annotations

import hashlib
import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.auth import (
    compute_totp,
    has_leading_zero_bits,
    hash_password,
    needs_rehash,
    verify_password,
    verify_totp,
)
from app.config import LOGIN_FAIL_DELAY_BASE_SEC, LOGIN_POW_BASE_DIFFICULTY, LOGIN_POW_ENABLED, SESSION_COOKIE_NAME
from app.main import create_app


def _make_client(
    tmp_path: Path,
    db_name: str = "sec.db",
    admin_password: str = "InitStrong1!",
    pow_base_difficulty: int = 4,
    require_pow: bool = True,
) -> TestClient:
    app = create_app(
        db_path=tmp_path / db_name,
        admin_password=admin_password,
        frontend_dist_dir=tmp_path / "nonexistent_dist",
        start_poller=False,
        require_pow=require_pow,
        pow_base_difficulty=pow_base_difficulty,
        login_fail_delay_base=0.0,
    )
    return TestClient(app)


def _solve_pow(challenge: str, difficulty: int) -> str:
    nonce = 0
    while True:
        candidate = str(nonce)
        digest = hashlib.sha256(f"{challenge}:{candidate}".encode("utf-8")).digest()
        if has_leading_zero_bits(digest, difficulty):
            return candidate
        nonce += 1


def _login(
    client: TestClient,
    password: str,
    headers: dict[str, str] | None = None,
    totp_code: str | None = None,
):
    ch_res = client.get("/api/auth/challenge", headers=headers or {})
    assert ch_res.status_code == 200
    ch = ch_res.json()
    payload: dict[str, str] = {"password": password}
    if ch.get("pow_enabled") and ch.get("challenge"):
        payload["pow_challenge"] = ch["challenge"]
        payload["pow_nonce"] = _solve_pow(ch["challenge"], ch["difficulty"])
    if totp_code is not None:
        payload["totp_code"] = totp_code
    return client.post("/api/auth/login", json=payload, headers=headers or {})


def test_security_defaults() -> None:
    assert LOGIN_POW_ENABLED is True
    assert LOGIN_POW_BASE_DIFFICULTY >= 12
    assert LOGIN_FAIL_DELAY_BASE_SEC >= 0.4


def test_scrypt_hash_and_legacy_pbkdf2_upgrade(tmp_path: Path) -> None:
    new_hash = hash_password("MySecurePass#99")
    assert new_hash.startswith("scrypt$65536$8$1$")
    assert verify_password("MySecurePass#99", new_hash) is True
    assert verify_password("wrong", new_hash) is False
    assert needs_rehash(new_hash) is False

    # Build a legacy PBKDF2 hash
    salt = "legacy-salt"
    legacy_digest = hashlib.pbkdf2_hmac("sha256", b"LegacyPass1!", salt.encode("utf-8"), 1000).hex()
    legacy_hash = f"pbkdf2_sha256$1000${salt}${legacy_digest}"
    assert verify_password("LegacyPass1!", legacy_hash) is True
    assert needs_rehash(legacy_hash) is True

    with _make_client(tmp_path, admin_password="LegacyPass1!") as client:
        client.app.state.db.set_setting("admin_password_hash", legacy_hash)
        r = _login(client, "LegacyPass1!")
        assert r.status_code == 200
        upgraded = client.app.state.db.get_setting("admin_password_hash")
        assert upgraded is not None and upgraded.startswith("scrypt$65536$8$1$")


def test_password_strength_policy_and_session_rotation(tmp_path: Path) -> None:
    with _make_client(tmp_path, admin_password="admin123") as client:
        r_login = _login(client, "admin123")
        assert r_login.status_code == 200
        old_cookie = client.cookies.get(SESSION_COOKIE_NAME)
        assert old_cookie is not None

        sec = client.get("/api/auth/security").json()
        assert sec["is_default_password"] is True
        assert sec["hash_scheme"].startswith("scrypt")

        # Weak passwords rejected
        for weak in ("short1!", "12345678", "onlylowercase", "admin123", "1234567890"):
            r_bad = client.put(
                "/api/auth/password",
                json={"current_password": "admin123", "new_password": weak},
            )
            assert r_bad.status_code == 422, f"Expected 422 for weak password {weak!r}"

        # Strong password accepted and rotates session secret
        r_ok = client.put(
            "/api/auth/password",
            json={"current_password": "admin123", "new_password": "StrongPass99!"},
        )
        assert r_ok.status_code == 200

        # Current session remains authenticated with rotated cookie
        assert client.get("/api/settings").status_code == 200
        assert client.get("/api/auth/security").json()["is_default_password"] is False

        # Old session cookie is invalidated
        with TestClient(client.app) as other_client:
            other_client.cookies.set(SESSION_COOKIE_NAME, old_cookie)
            assert other_client.get("/api/settings").status_code == 401

        # Explicit revoke-sessions rotates again
        prev_cookie = client.cookies.get(SESSION_COOKIE_NAME)
        assert client.post("/api/auth/revoke-sessions").status_code == 200
        assert client.get("/api/settings").status_code == 200
        with TestClient(client.app) as stale_client:
            stale_client.cookies.set(SESSION_COOKIE_NAME, prev_cookie or "")
            assert stale_client.get("/api/settings").status_code == 401


def test_xff_anti_spoofing(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        # Attacker rotates fake leftmost XFF IPs while real client is 198.51.100.5 behind proxy 172.17.0.1
        for i in range(4):
            hdr = {"X-Forwarded-For": f"1.1.1.{i + 1}, 198.51.100.5, 172.17.0.1"}
            assert _login(client, "wrong", headers=hdr).status_code == 401

        hdr5 = {"X-Forwarded-For": "9.9.9.9, 198.51.100.5, 172.17.0.1"}
        r5 = _login(client, "wrong", headers=hdr5)
        assert r5.status_code == 429

        # Same real client still blocked even with new spoofed prefix
        hdr6 = {"X-Forwarded-For": "8.8.8.8, 198.51.100.5, 172.17.0.1"}
        assert _login(client, "InitStrong1!", headers=hdr6).status_code == 429

        # Different real client is unaffected
        hdr_other = {"X-Forwarded-For": "198.51.100.6, 172.17.0.1"}
        assert _login(client, "InitStrong1!", headers=hdr_other).status_code == 200


def test_pow_enforcement_replay_ip_binding_and_dynamic_difficulty(tmp_path: Path) -> None:
    with _make_client(tmp_path, pow_base_difficulty=4) as client:
        ip_a = {"X-Forwarded-For": "203.0.113.10"}
        ip_b = {"X-Forwarded-For": "203.0.113.11"}

        # Missing PoW rejected with 400
        assert client.post("/api/auth/login", json={"password": "InitStrong1!"}, headers=ip_a).status_code == 400

        ch = client.get("/api/auth/challenge", headers=ip_a).json()
        assert ch["pow_enabled"] is True
        assert ch["difficulty"] == 4

        # Wrong nonce rejected
        r_wrong_nonce = client.post(
            "/api/auth/login",
            json={
                "password": "InitStrong1!",
                "pow_challenge": ch["challenge"],
                "pow_nonce": "bad",
            },
            headers=ip_a,
        )
        assert r_wrong_nonce.status_code == 400

        # Valid challenge replayed -> rejected on second use
        ch2 = client.get("/api/auth/challenge", headers=ip_a).json()
        nonce2 = _solve_pow(ch2["challenge"], ch2["difficulty"])
        assert (
            client.post(
                "/api/auth/login",
                json={
                    "password": "wrong",
                    "pow_challenge": ch2["challenge"],
                    "pow_nonce": nonce2,
                },
                headers=ip_a,
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/auth/login",
                json={
                    "password": "InitStrong1!",
                    "pow_challenge": ch2["challenge"],
                    "pow_nonce": nonce2,
                },
                headers=ip_a,
            ).status_code
            == 400
        )

        # Cross-IP PoW rejected
        ch_a = client.get("/api/auth/challenge", headers=ip_a).json()
        nonce_a = _solve_pow(ch_a["challenge"], ch_a["difficulty"])
        assert (
            client.post(
                "/api/auth/login",
                json={
                    "password": "InitStrong1!",
                    "pow_challenge": ch_a["challenge"],
                    "pow_nonce": nonce_a,
                },
                headers=ip_b,
            ).status_code
            == 400
        )

        # Failure raises dynamic PoW difficulty for IP A
        assert _login(client, "wrong", headers=ip_a).status_code == 401
        ch_harder = client.get("/api/auth/challenge", headers=ip_a).json()
        assert ch_harder["difficulty"] > 4

        # Valid PoW + password succeeds
        assert _login(client, "InitStrong1!", headers=ip_a).status_code == 200


def test_persistent_escalating_lockout_across_restart(tmp_path: Path) -> None:
    hdr = {"X-Forwarded-For": "198.51.100.10"}

    # First lockout (300s)
    with _make_client(tmp_path, db_name="persist.db") as client:
        for _ in range(4):
            assert _login(client, "wrong", headers=hdr).status_code == 401
        r5 = _login(client, "wrong", headers=hdr)
        assert r5.status_code == 429
        assert 290 <= int(r5.headers["Retry-After"]) <= 300

    # Recreate app (simulate container restart) against same SQLite DB
    with _make_client(tmp_path, db_name="persist.db") as client2:
        r_still = _login(client2, "InitStrong1!", headers=hdr)
        assert r_still.status_code == 429
        ch = client2.get("/api/auth/challenge", headers=hdr).json()
        assert ch["locked"] is True
        assert ch["retry_after_sec"] > 0

        # Expire lock timer while keeping strike_count=1 -> next lockout escalates to 900s
        state = client2.app.state.db.get_rate_state("ip:198.51.100.10")
        client2.app.state.db.upsert_rate_state(
            scope_key="ip:198.51.100.10",
            failure_timestamps=[],
            strike_count=state["strike_count"],
            locked_until=time.time() - 5,
            updated_at=time.time(),
        )
        for _ in range(4):
            assert _login(client2, "wrong", headers=hdr).status_code == 401
        r_escalated = _login(client2, "wrong", headers=hdr)
        assert r_escalated.status_code == 429
        assert 890 <= int(r_escalated.headers["Retry-After"]) <= 900


def test_global_distributed_bruteforce_guard_spares_lan(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        # 15 distinct public IPs each fail once -> triggers global lockout on 15th
        for i in range(1, 15):
            assert _login(client, "wrong", headers={"X-Forwarded-For": f"1.2.3.{i}"}).status_code == 401
        r15 = _login(client, "wrong", headers={"X-Forwarded-For": "1.2.3.15"})
        assert r15.status_code == 429

        # Brand new public IP is blocked
        r_new_pub = _login(client, "InitStrong1!", headers={"X-Forwarded-For": "1.2.3.200"})
        assert r_new_pub.status_code == 429
        assert any(
            item["scope"] == "global"
            for item in client.app.state.login_limiter.get_active_lockouts()
        )

        # Private LAN IP is NOT blocked and can log in normally
        lan_hdr = {"X-Forwarded-For": "192.168.1.50"}
        assert _login(client, "InitStrong1!", headers=lan_hdr).status_code == 200

        # Admin can also inspect and manually clear active lockouts via API
        with TestClient(client.app) as attacker:
            for _ in range(4):
                assert _login(attacker, "wrong", headers={"X-Forwarded-For": "1.2.4.10"}).status_code == 401
            assert _login(attacker, "wrong", headers={"X-Forwarded-For": "1.2.4.10"}).status_code == 429

        sec = client.get("/api/auth/security").json()
        assert any(item["scope"] == "ip" and item["target"] == "1.2.4.10" for item in sec["active_lockouts"])

        r_clr = client.delete("/api/auth/lockouts")
        assert r_clr.status_code == 200
        assert r_clr.json()["cleared"] >= 1
        assert client.get("/api/auth/security").json()["active_lockouts"] == []


def test_totp_2fa_full_flow_and_replay_protection(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        assert _login(client, "InitStrong1!").status_code == 200

        setup = client.post("/api/auth/totp/setup").json()
        secret = setup["secret"]
        assert setup["otpauth_uri"].startswith("otpauth://totp/")

        # Invalid password or code fails
        assert (
            client.post("/api/auth/totp/enable", json={"current_password": "wrong", "code": "000000"}).status_code
            == 400
        )
        assert (
            client.post("/api/auth/totp/enable", json={"current_password": "InitStrong1!", "code": "000000"}).status_code
            == 400
        )

        # Enable with valid TOTP code
        step_now = int(time.time() // 30)
        valid_code = compute_totp(secret, step_now)
        r_en = client.post(
            "/api/auth/totp/enable",
            json={"current_password": "InitStrong1!", "code": valid_code},
        )
        assert r_en.status_code == 200
        assert client.get("/api/auth/security").json()["totp_enabled"] is True

        # Logout and verify challenge signals totp_required
        client.post("/api/auth/logout")
        ch = client.get("/api/auth/challenge").json()
        assert ch["totp_required"] is True

        # Missing or wrong TOTP fails with uniform generic error
        r_no_totp = _login(client, "InitStrong1!")
        assert r_no_totp.status_code == 401
        assert r_no_totp.json()["detail"] == "密碼或雙重驗證碼錯誤"

        r_wrong_totp = _login(client, "InitStrong1!", totp_code="000000")
        assert r_wrong_totp.status_code == 401
        assert r_wrong_totp.json()["detail"] == "密碼或雙重驗證碼錯誤"

        # Replaying the exact code used during enable is rejected
        r_replay_enable = _login(client, "InitStrong1!", totp_code=valid_code)
        assert r_replay_enable.status_code == 401

        # A newer step code succeeds
        next_code = compute_totp(secret, step_now + 1)
        r_ok = _login(client, "InitStrong1!", totp_code=next_code)
        assert r_ok.status_code == 200

        # Unit check: verify_totp rejects last_used_step replay
        ok_rep, _ = verify_totp(secret, next_code, last_used_step=step_now + 1, now=(step_now + 1) * 30)
        assert ok_rep is False

        # Backdate last step so disable test can use current window code cleanly
        client.app.state.db.set_setting("totp_last_step", str(step_now - 2))
        r_dis = client.post(
            "/api/auth/totp/disable",
            json={"current_password": "InitStrong1!", "code": compute_totp(secret, step_now)},
        )
        assert r_dis.status_code == 200
        assert client.get("/api/auth/challenge").json()["totp_required"] is False


def test_security_headers_and_no_token_leak(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r_health = client.get("/api/health")
        assert r_health.headers["X-Content-Type-Options"] == "nosniff"
        assert r_health.headers["X-Frame-Options"] == "DENY"
        assert r_health.headers["Referrer-Policy"] == "same-origin"
        assert "camera=()" in r_health.headers["Permissions-Policy"]

        r_ch = client.get("/api/auth/challenge")
        assert r_ch.headers["Cache-Control"] == "no-store"
        assert r_ch.headers["Pragma"] == "no-cache"

        r_login = _login(client, "InitStrong1!")
        assert r_login.status_code == 200
        assert r_login.headers["Cache-Control"] == "no-store"
        assert r_login.json() == {"authenticated": True}
        assert "token" not in r_login.json()
