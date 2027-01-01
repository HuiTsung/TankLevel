from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _resolve_frontend_dist() -> Path:
    env_dist = os.getenv("FRONTEND_DIST_DIR")
    if env_dist:
        return Path(env_dist)
    # Inside Docker image: /app/frontend/dist
    docker_dist = Path("/app/frontend/dist")
    if docker_dist.exists():
        return docker_dist
    # Local development repo layout: <repo>/frontend/dist
    return BASE_DIR.parent / "frontend" / "dist"


DATA_DIR = Path(os.getenv("DATA_DIR", str(BASE_DIR.parent / "data")))
DB_PATH = Path(os.getenv("DB_PATH", str(DATA_DIR / "tanklevel.db")))
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin123")
TZ_NAME = os.getenv("TZ", "Asia/Taipei")
FRONTEND_DIST_DIR = _resolve_frontend_dist()
PORT = int(os.getenv("PORT", "8080"))
SCAN_COOLDOWN_SEC = 2.0
SESSION_COOKIE_NAME = "tanklevel_session"
SESSION_TTL_SEC = 7 * 24 * 3600

# Security hardening settings
TRUSTED_PROXIES = os.getenv(
    "TRUSTED_PROXIES",
    "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7",
)
LOGIN_POW_ENABLED = os.getenv("LOGIN_POW_ENABLED", "true").strip().lower() not in {
    "0",
    "false",
    "no",
    "off",
}
LOGIN_POW_BASE_DIFFICULTY = int(os.getenv("LOGIN_POW_BASE_DIFFICULTY", "14"))
LOGIN_FAIL_DELAY_BASE_SEC = float(os.getenv("LOGIN_FAIL_DELAY_BASE_SEC", "0.4"))
