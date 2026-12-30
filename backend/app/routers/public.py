from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request

from ..database import RANGE_CONFIG

router = APIRouter(prefix="/api", tags=["public"])


@router.get("/health")
async def health(request: Request) -> dict:
    poller = request.app.state.poller
    status = poller.build_status_payload()
    return {
        "status": "ok",
        "driver_mode": status["driver_mode"],
        "scan_mode": status["scan_mode"],
        "enabled_tanks": len(status["tanks"]),
        "last_scan_at": status["last_scan_at"],
    }


@router.get("/status")
async def get_status(request: Request) -> dict:
    return request.app.state.poller.build_status_payload()


@router.post("/scan")
async def trigger_scan(request: Request) -> dict:
    return await request.app.state.poller.scan_now()


@router.get("/history")
async def get_history(
    request: Request,
    range: Literal["1h", "6h", "24h", "7d", "30d"] = Query(default="24h"),
    slot: str = Query(default="all"),
) -> dict:
    if range not in RANGE_CONFIG:
        raise HTTPException(status_code=400, detail="不支援的時間區間")
    if slot != "all":
        if slot not in {"1", "2", "3", "4"}:
            raise HTTPException(status_code=400, detail="槽位參數須為 all 或 1~4")
    return request.app.state.db.query_history(range_key=range, slot_filter=slot)


@router.get("/alarms")
async def get_alarms(
    request: Request,
    limit: int = Query(default=50, ge=1, le=500),
) -> dict:
    events = request.app.state.db.get_alarm_events(limit=limit)
    return {"events": events}


@router.get("/display")
async def get_display(request: Request) -> dict:
    return request.app.state.poller.build_display_payload()
