from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Path, Request

from ..auth import require_admin
from ..models import MockBatchUpdate, SensorUpdate, SystemSettingsUpdate, TestModbusRequest

router = APIRouter(
    prefix="/api",
    tags=["admin"],
    dependencies=[Depends(require_admin)],
)


@router.get("/settings")
async def get_settings(request: Request) -> dict:
    db = request.app.state.db
    poller = request.app.state.poller
    return {
        "settings": db.get_public_settings(),
        "sensors": poller.get_all_sensors_with_latest(),
        "mock_slots": poller.mock_driver.get_state(),
    }


@router.put("/settings")
async def update_settings(body: SystemSettingsUpdate, request: Request) -> dict:
    db = request.app.state.db
    poller = request.app.state.poller
    updates = body.model_dump(exclude_none=True)
    prev = db.get_public_settings()
    updated = db.update_settings(updates)
    driver_changed = prev["driver_mode"] != updated["driver_mode"]
    connection_changed = (
        prev["modbus_host"] != updated["modbus_host"]
        or prev["modbus_port"] != updated["modbus_port"]
        or prev["modbus_timeout_sec"] != updated["modbus_timeout_sec"]
    )
    thresholds_changed = (
        prev["hysteresis_pct"] != updated["hysteresis_pct"]
        or prev["fault_ma_threshold"] != updated["fault_ma_threshold"]
    )
    await poller.notify_settings_changed(
        trigger_scan=driver_changed or connection_changed or thresholds_changed
    )
    return {
        "settings": updated,
        "sensors": poller.get_all_sensors_with_latest(),
    }


@router.put("/sensors/{slot}")
async def update_sensor(
    body: SensorUpdate,
    request: Request,
    slot: int = Path(..., ge=1, le=4),
) -> dict:
    db = request.app.state.db
    poller = request.app.state.poller
    existing = db.get_sensor(slot)
    if existing is None:
        raise HTTPException(status_code=404, detail="找不到指定的感測器槽位")
    updated = db.update_sensor(slot, body.model_dump())
    await poller.notify_settings_changed(trigger_scan=True)
    return {
        "sensor": updated,
        "sensors": poller.get_all_sensors_with_latest(),
    }


@router.post("/test-modbus")
async def test_modbus(body: TestModbusRequest, request: Request) -> dict:
    db = request.app.state.db
    poller = request.app.state.poller
    settings = db.get_public_settings()
    host = (body.host or settings["modbus_host"]).strip()
    port = int(body.port or settings["modbus_port"])
    timeout_sec = float(body.timeout_sec or settings["modbus_timeout_sec"])
    return await poller.modbus_driver.test_connection(
        host=host,
        port=port,
        timeout_sec=timeout_sec,
        slave_id=int(body.slave_id),
    )


@router.get("/mock")
async def get_mock_state(request: Request) -> dict:
    poller = request.app.state.poller
    return {
        "driver_mode": request.app.state.db.get_public_settings()["driver_mode"],
        "slots": poller.mock_driver.get_state(),
    }


@router.put("/mock")
async def update_mock_state(body: MockBatchUpdate, request: Request) -> dict:
    poller = request.app.state.poller
    updated_slots = poller.mock_driver.update_slots(
        [item.model_dump() for item in body.slots]
    )
    settings = request.app.state.db.get_public_settings()
    if settings["driver_mode"] == "mock":
        await poller.scan_once()
    return {
        "driver_mode": settings["driver_mode"],
        "slots": updated_slots,
    }


@router.delete("/alarms")
async def clear_alarms(request: Request) -> dict:
    deleted = request.app.state.db.clear_alarm_events()
    return {"ok": True, "deleted": deleted}
