from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .auth import LoginRateLimiter
from .config import ADMIN_PASSWORD, DB_PATH, FRONTEND_DIST_DIR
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
) -> FastAPI:
    resolved_db = Path(db_path) if db_path is not None else DB_PATH
    resolved_pwd = admin_password if admin_password is not None else ADMIN_PASSWORD
    resolved_dist = Path(frontend_dist_dir) if frontend_dist_dir is not None else FRONTEND_DIST_DIR

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db = Database(db_path=resolved_db, initial_admin_password=resolved_pwd)
        ws_manager = WebSocketManager()
        poller = TankPoller(db=db, ws_manager=ws_manager)
        app.state.db = db
        app.state.ws_manager = ws_manager
        app.state.poller = poller
        app.state.login_limiter = LoginRateLimiter()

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
