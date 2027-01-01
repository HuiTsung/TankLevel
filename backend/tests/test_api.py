from __future__ import annotations

import hashlib
from pathlib import Path

from fastapi.testclient import TestClient

from app.auth import has_leading_zero_bits
from app.main import create_app


def _make_client(tmp_path: Path) -> TestClient:
    app = create_app(
        db_path=tmp_path / "test.db",
        admin_password="secret",
        frontend_dist_dir=tmp_path / "nonexistent_dist",
        start_poller=True,
        pow_base_difficulty=4,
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


def test_public_endpoints_and_display_schema(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"

        r_status = client.get("/api/status")
        assert r_status.status_code == 200
        st = r_status.json()
        assert st["driver_mode"] == "mock"
        assert st["scan_mode"] == "auto"
        assert len(st["tanks"]) == 1
        assert st["tanks"][0]["slot"] == 1
        assert st["tanks"][0]["percent"] is not None

        r_disp = client.get("/api/display")
        assert r_disp.status_code == 200
        disp = r_disp.json()
        assert {"ts", "time_str", "scan_mode", "driver_mode", "has_alarm", "tanks"} <= set(disp.keys())
        assert len(disp["tanks"]) == 1
        tank = disp["tanks"][0]
        assert {"slot", "label", "pct", "m", "full_m", "hi", "lo", "status"} <= set(tank.keys())
        assert tank["label"] == "T1"


def test_manual_scan_and_cooldown(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r1 = client.post("/api/scan")
        assert r1.status_code == 200
        assert r1.json()["throttled"] is False

        r2 = client.post("/api/scan")
        assert r2.status_code == 200
        assert r2.json()["throttled"] is True
        assert r2.json()["retry_after_sec"] > 0


def test_admin_auth_settings_mock_alarms_and_password_change(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        # Unauthenticated admin requests must fail with 401
        assert client.get("/api/settings").status_code == 401
        assert client.put("/api/settings", json={"scan_interval_sec": 10}).status_code == 401
        assert client.put("/api/mock", json={"slots": []}).status_code == 401
        assert client.delete("/api/alarms").status_code == 401

        # Wrong password rejected
        assert _login(client, "wrong").status_code == 401

        # Correct login succeeds (and does not leak raw token in JSON body)
        r_login = _login(client, "secret")
        assert r_login.status_code == 200
        assert r_login.json() == {"authenticated": True}
        assert "token" not in r_login.json()
        assert client.get("/api/auth/me").json()["authenticated"] is True

        # Switch to manual scan mode & interval
        r_upd = client.put(
            "/api/settings",
            json={"scan_mode": "manual", "scan_interval_sec": 15, "retention_days": 60},
        )
        assert r_upd.status_code == 200
        assert r_upd.json()["settings"]["scan_mode"] == "manual"
        assert r_upd.json()["settings"]["scan_interval_sec"] == 15
        assert r_upd.json()["settings"]["retention_days"] == 60

        # Enable slot 2 with ASCII label & custom full level
        r_s2 = client.put(
            "/api/sensors/2",
            json={
                "enabled": True,
                "name": "頂樓水塔",
                "short_label": "TOP2",
                "slave_id": 1,
                "channel": 1,
                "sensor_range_m": 3.0,
                "empty_level_m": 0.0,
                "full_level_m": 2.0,
                "offset_m": 0.0,
                "high_alarm_pct": 85.0,
                "low_alarm_pct": 25.0,
                "alarms_enabled": True,
            },
        )
        assert r_s2.status_code == 200
        assert len(client.get("/api/display").json()["tanks"]) == 2

        # Non-ASCII short_label rejected
        r_bad = client.put(
            "/api/sensors/2",
            json={
                "enabled": True,
                "name": "頂樓水塔",
                "short_label": "水塔二",
                "slave_id": 1,
                "channel": 1,
                "sensor_range_m": 3.0,
                "empty_level_m": 0.0,
                "full_level_m": 2.0,
                "offset_m": 0.0,
                "high_alarm_pct": 85.0,
                "low_alarm_pct": 25.0,
                "alarms_enabled": True,
            },
        )
        assert r_bad.status_code == 422

        # Inject high alarm via mock driver
        r_mock = client.put(
            "/api/mock",
            json={"slots": [{"slot": 1, "mode": "manual", "manual_pct": 95.0}]},
        )
        assert r_mock.status_code == 200
        st = client.get("/api/status").json()
        t1 = next(t for t in st["tanks"] if t["slot"] == 1)
        assert t1["status"] == "high_alarm"
        assert len(st["active_alarms"]) >= 1
        assert client.get("/api/display").json()["has_alarm"] is True

        # Inject wire break -> sensor_fault
        client.put("/api/mock", json={"slots": [{"slot": 1, "mode": "wire_break"}]})
        t1 = next(t for t in client.get("/api/status").json()["tanks"] if t["slot"] == 1)
        assert t1["status"] == "sensor_fault"
        assert t1["percent"] is None

        # Inject comm timeout -> comm_error
        client.put("/api/mock", json={"slots": [{"slot": 1, "mode": "comm_timeout"}]})
        t1 = next(t for t in client.get("/api/status").json()["tanks"] if t["slot"] == 1)
        assert t1["status"] == "comm_error"

        # Verify alarms logged
        alarms = client.get("/api/alarms").json()["events"]
        alarm_types = {e["alarm_type"] for e in alarms}
        assert {"high_alarm", "sensor_fault", "comm_error"} <= alarm_types

        # Recover back to normal
        client.put(
            "/api/mock",
            json={"slots": [{"slot": 1, "mode": "manual", "manual_pct": 55.0}]},
        )
        t1 = next(t for t in client.get("/api/status").json()["tanks"] if t["slot"] == 1)
        assert t1["status"] == "normal"

        # Check history query across ranges
        for rng in ("1h", "6h", "24h", "7d", "30d"):
            rh = client.get(f"/api/history?range={rng}&slot=all")
            assert rh.status_code == 200
            assert len(rh.json()["sensors"]) == 2
            assert len(rh.json()["sensors"][0]["points"]) >= 1

        # Change password and re-login (new password meets strength policy)
        r_pw = client.put(
            "/api/auth/password",
            json={"current_password": "secret", "new_password": "NewPassword123!"},
        )
        assert r_pw.status_code == 200
        client.post("/api/auth/logout")
        assert client.get("/api/settings").status_code == 401
        assert _login(client, "secret").status_code == 401
        assert _login(client, "NewPassword123!").status_code == 200

        # Clear alarms
        r_clr = client.delete("/api/alarms")
        assert r_clr.status_code == 200
        assert r_clr.json()["deleted"] > 0
        assert client.get("/api/alarms").json()["events"] == []


def test_login_rate_limit(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        ip1_headers = {"X-Forwarded-For": "203.0.113.10, 172.17.0.1"}
        ip2_headers = {"X-Forwarded-For": "203.0.113.20"}

        # First 4 wrong attempts return 401
        for _ in range(4):
            r = _login(client, "wrong", headers=ip1_headers)
            assert r.status_code == 401

        # 5th wrong attempt triggers lockout -> 429 with Retry-After
        r5 = _login(client, "wrong", headers=ip1_headers)
        assert r5.status_code == 429
        assert int(r5.headers["Retry-After"]) > 0

        # Subsequent attempt with correct password is still locked for ip1
        r6 = _login(client, "secret", headers=ip1_headers)
        assert r6.status_code == 429

        # Different IP can still log in normally
        r_other = _login(client, "secret", headers=ip2_headers)
        assert r_other.status_code == 200
        assert r_other.json()["authenticated"] is True
