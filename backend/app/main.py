from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .auth import LoginRateLimiter, PowChallengeManager, parse_trusted_proxies
from .config import (
    ADMIN_PASSWORD,
    DB_PATH,
    FRONTEND_DIST_DIR,
    LOGIN_FAIL_DELAY_BASE_SEC,
    LOGIN_POW_BASE_DIFFICULTY,
    LOGIN_POW_ENABLED,
    TRUSTED_PROXIES,
)
from .database import Database
from .poller import TankPoller
from .routers import admin, auth_router, public
from .ws_manager import WebSocketManager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


def create_app(
    db_path: Path | None = None,
    admin_password: str | None = None,
    frontend_dist_dir: Path | None = None,
    start_poller: bool = True,
    require_pow: bool | None = None,
    pow_base_difficulty: int | None = None,
    login_fail_delay_base: float | None = None,
    trusted_proxies: str | None = None,
) -> FastAPI:
    resolved_db = Path(db_path) if db_path is not None else DB_PATH
    resolved_pwd = admin_password if admin_password is not None else ADMIN_PASSWORD
    resolved_dist = Path(frontend_dist_dir) if frontend_dist_dir is not None else FRONTEND_DIST_DIR
    resolved_require_pow = LOGIN_POW_ENABLED if require_pow is None else bool(require_pow)
    resolved_pow_difficulty = (
        LOGIN_POW_BASE_DIFFICULTY if pow_base_difficulty is None else int(pow_base_difficulty)
    )
    resolved_fail_delay = (
        LOGIN_FAIL_DELAY_BASE_SEC if login_fail_delay_base is None else float(login_fail_delay_base)
    )
    resolved_proxies = TRUSTED_PROXIES if trusted_proxies is None else trusted_proxies

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db = Database(db_path=resolved_db, initial_admin_password=resolved_pwd)
        ws_manager = WebSocketManager()
        poller = TankPoller(db=db, ws_manager=ws_manager)
        app.state.db = db
        app.state.ws_manager = ws_manager
        app.state.poller = poller
        app.state.trusted_proxies = parse_trusted_proxies(resolved_proxies)
        app.state.login_limiter = LoginRateLimiter(db=db)
        app.state.pow_manager = PowChallengeManager()
        app.state.require_pow = resolved_require_pow
        app.state.pow_base_difficulty = resolved_pow_difficulty
        app.state.login_fail_delay_base = resolved_fail_delay
        app.state.auth_verify_semaphore = asyncio.Semaphore(2)

        if db.get_setting("using_default_password") == "1":
            logger.warning(
                "SECURITY WARNING: TankLevel is currently using the default password 'admin123'. "
                "Please change it immediately in Settings -> Security before exposing to the Internet."
            )

        if start_poller:
            await poller.start()
        logger.info("TankLevel server started (DB: %s, Frontend: %s)", resolved_db, resolved_dist)
        try:
            yield
        finally:
            if start_poller:
                await poller.stop()
            else:
                await poller.modbus_driver.close()
                await poller.mock_driver.close()
            logger.info("TankLevel server stopped")

    app = FastAPI(
        title="TankLevel 水塔水位監測系統",
        version="1.0.0",
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
        )
        if request.url.path.startswith("/api/auth/"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Pragma"] = "no-cache"
        return response

    app.include_router(public.router)
    app.include_router(auth_router.router)
    app.include_router(admin.router)

    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        ws_manager: WebSocketManager = app.state.ws_manager
        poller: TankPoller = app.state.poller
        await ws_manager.connect(websocket)
        await ws_manager.send_personal(websocket, "reading_update", poller.build_status_payload())
        try:
            while True:
                # Keep connection alive; ignore unexpected client payloads
                await websocket.receive_text()
        except WebSocketDisconnect:
            await ws_manager.disconnect(websocket)
        except Exception:
            await ws_manager.disconnect(websocket)

    if resolved_dist.exists() and (resolved_dist / "index.html").exists():
        assets_dir = resolved_dist / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        index_file = resolved_dist / "index.html"

        @app.get("/", include_in_schema=False)
        async def serve_index() -> FileResponse:
            return FileResponse(str(index_file))

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            if full_path.startswith("api/") or full_path == "ws":
                raise HTTPException(status_code=404, detail="Not found")
            candidate = (resolved_dist / full_path).resolve()
            if (
                candidate.is_file()
                and str(candidate).startswith(str(resolved_dist.resolve()))
            ):
                return FileResponse(str(candidate))
            return FileResponse(str(index_file))
    else:
        @app.get("/", include_in_schema=False)
        async def serve_missing_frontend() -> dict:
            return {
                "service": "TankLevel API",
                "message": "前端尚未建置，請先於 frontend/ 執行 npm run build",
            }

    return app


app = create_app()
