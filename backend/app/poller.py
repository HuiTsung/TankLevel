from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from .config import SCAN_COOLDOWN_SEC, TZ_NAME
from .database import Database
from .drivers.mock_driver import MockDriver
from .drivers.modbus_driver import ModbusDriver
from .level_math import (
    ALARM_STATUSES,
    STATUS_COMM_ERROR,
    STATUS_UNKNOWN,
    build_alarm_message,
    convert_adc_to_reading,
    evaluate_alarm_state,
)
from .ws_manager import WebSocketManager

logger = logging.getLogger(__name__)


def _get_tz() -> ZoneInfo:
    try:
        return ZoneInfo(TZ_NAME)
    except Exception:
        return ZoneInfo("UTC")


class TankPoller:
    def __init__(self, db: Database, ws_manager: WebSocketManager) -> None:
        self.db = db
        self.ws_manager = ws_manager
        self.tz = _get_tz()
        self.mock_driver = MockDriver(sensors_provider=lambda: self.db.get_sensors(enabled_only=True))
        settings = self.db.get_public_settings()
        self.modbus_driver = ModbusDriver(
            host=settings["modbus_host"],
            port=settings["modbus_port"],
            timeout_sec=settings["modbus_timeout_sec"],
        )

        self._scan_lock = asyncio.Lock()
        self._wake_event = asyncio.Event()
        self._stop_event = asyncio.Event()
        self._poll_task: Optional[asyncio.Task] = None
        self._cleanup_task: Optional[asyncio.Task] = None

        self._is_scanning = False
        self._last_scan_at: Optional[float] = None
        self._next_scan_at: Optional[float] = None
        self._last_manual_monotonic: float = 0.0

        # Track per-slot latest reading and alarm state
        self._latest_by_slot: dict[int, dict[str, Any]] = self.db.get_latest_readings()
        self._alarm_states: dict[int, str] = {
            slot: row["status"] for slot, row in self._latest_by_slot.items()
        }

    async def start(self) -> None:
        self._stop_event.clear()
        self._run_cleanup()
        # Perform an initial scan immediately so dashboard & display have fresh data on boot
        try:
            await self.scan_once()
        except Exception as exc:
            logger.exception("Initial scan failed: %s", exc)
        self._recalculate_next_scan()
        self._poll_task = asyncio.create_task(self._poll_loop(), name="tank-poller-loop")
        self._cleanup_task = asyncio.create_task(self._cleanup_loop(), name="tank-cleanup-loop")

    async def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()
        for task in (self._poll_task, self._cleanup_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        await self.modbus_driver.close()
        await self.mock_driver.close()

    def _run_cleanup(self) -> None:
        try:
            retention_days = int(self.db.get_public_settings()["retention_days"])
            deleted = self.db.cleanup_old_data(retention_days)
            if deleted["readings_deleted"] or deleted["alarms_deleted"]:
                logger.info("Cleaned up expired records: %s", deleted)
        except Exception as exc:
            logger.warning("Data cleanup failed: %s", exc)

    async def _cleanup_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=3600.0)
            except asyncio.TimeoutError:
                self._run_cleanup()

    def _recalculate_next_scan(self) -> None:
        settings = self.db.get_public_settings()
        if settings["scan_mode"] == "auto":
            base = self._last_scan_at if self._last_scan_at is not None else time.time()
            self._next_scan_at = base + float(settings["scan_interval_sec"])
        else:
            self._next_scan_at = None

    async def notify_settings_changed(self, trigger_scan: bool = False) -> None:
        settings = self.db.get_public_settings()
        await self.modbus_driver.configure(
            host=settings["modbus_host"],
            port=settings["modbus_port"],
            timeout_sec=settings["modbus_timeout_sec"],
        )
        if trigger_scan:
            await self.scan_once()
        self._recalculate_next_scan()
        self._wake_event.set()
        await self.ws_manager.broadcast("settings_updated", self.build_status_payload())

    async def _poll_loop(self) -> None:
        while not self._stop_event.is_set():
            settings = self.db.get_public_settings()
            if settings["scan_mode"] != "auto":
                self._next_scan_at = None
                self._wake_event.clear()
                await self._wake_event.wait()
                continue

            interval = max(5.0, float(settings["scan_interval_sec"]))
            now = time.time()
            if self._next_scan_at is None:
                self._next_scan_at = now + interval

            wait_sec = self._next_scan_at - now
            if wait_sec > 0:
                self._wake_event.clear()
                try:
                    await asyncio.wait_for(self._wake_event.wait(), timeout=wait_sec)
                    continue
                except asyncio.TimeoutError:
                    pass

            if self._stop_event.is_set():
                break

            try:
                await self.scan_once()
            except Exception as exc:
                logger.exception("Scheduled scan failed: %s", exc)
            self._next_scan_at = time.time() + interval

    async def scan_now(self) -> dict[str, Any]:
        """Public manual trigger with 2-second anti-spam cooldown."""
        now_mono = time.monotonic()
        elapsed = now_mono - self._last_manual_monotonic
        if self._last_manual_monotonic > 0 and elapsed < SCAN_COOLDOWN_SEC:
            retry_after = round(max(0.1, SCAN_COOLDOWN_SEC - elapsed), 1)
            payload = self.build_status_payload()
            payload["throttled"] = True
            payload["retry_after_sec"] = retry_after
            return payload

        if self._scan_lock.locked():
            payload = self.build_status_payload()
            payload["throttled"] = True
            payload["retry_after_sec"] = 0.5
            return payload

        self._last_manual_monotonic = now_mono
        await self.scan_once()
        self._recalculate_next_scan()
        self._wake_event.set()
        payload = self.build_status_payload()
        payload["throttled"] = False
        payload["retry_after_sec"] = 0.0
        return payload

    async def scan_once(self) -> dict[str, Any]:
        async with self._scan_lock:
            self._is_scanning = True
            try:
                settings = self.db.get_public_settings()
                enabled_sensors = self.db.get_sensors(enabled_only=True)
                driver_mode = settings["driver_mode"]
                driver = self.modbus_driver if driver_mode == "modbus" else self.mock_driver

                slave_ids = sorted({int(s["slave_id"]) for s in enabled_sensors})
                slave_data = await driver.read_slaves(slave_ids) if slave_ids else {}

                now = time.time()
                reading_rows: list[dict[str, Any]] = []
                new_alarm_events: list[dict[str, Any]] = []

                hysteresis_pct = float(settings["hysteresis_pct"])
                fault_ma_threshold = float(settings["fault_ma_threshold"])

                for sensor in enabled_sensors:
                    slot = int(sensor["slot"])
                    sid = int(sensor["slave_id"])
                    ch = int(sensor["channel"])
                    regs = slave_data.get(sid)
                    prev_state = self._alarm_states.get(slot, STATUS_UNKNOWN)

                    if regs is None or ch < 0 or ch >= len(regs):
                        comm_error = True
                        sensor_fault = False
                        raw_adc = None
                        current_ma = None
                        level_m = None
                        percent = None
                        raw_percent = None
                    else:
                        comm_error = False
                        converted = convert_adc_to_reading(
                            regs[ch], sensor, fault_ma_threshold=fault_ma_threshold
                        )
                        sensor_fault = converted.sensor_fault
                        raw_adc = converted.raw_adc
                        current_ma = converted.current_ma
                        level_m = converted.level_m
                        percent = converted.percent
                        raw_percent = converted.raw_percent

                    new_state = evaluate_alarm_state(
                        prev_state=prev_state,
                        comm_error=comm_error,
                        sensor_fault=sensor_fault,
                        raw_percent=raw_percent,
                        high_pct=float(sensor["high_alarm_pct"]),
                        low_pct=float(sensor["low_alarm_pct"]),
                        hysteresis_pct=hysteresis_pct,
                        alarms_enabled=bool(sensor["alarms_enabled"]),
                    )

                    row = {
                        "sensor_slot": slot,
                        "recorded_at": now,
                        "raw_adc": raw_adc,
                        "current_ma": current_ma,
                        "level_m": level_m,
                        "percent": percent,
                        "status": new_state,
                    }
                    reading_rows.append(row)
                    self._latest_by_slot[slot] = row

                    if new_state != prev_state and (
                        new_state in ALARM_STATUSES
                        or (prev_state in ALARM_STATUSES and new_state == "normal")
                    ):
                        msg = build_alarm_message(
                            sensor_name=sensor["name"],
                            prev_state=prev_state,
                            new_state=new_state,
                            level_m=level_m,
                            percent=percent,
                            current_ma=current_ma,
                        )
                        alarm_type = "recovered" if new_state == "normal" else new_state
                        event = self.db.insert_alarm_event(
                            sensor_slot=slot,
                            sensor_name=sensor["name"],
                            alarm_type=alarm_type,
                            level_m=level_m,
                            percent=percent,
                            message=msg,
                            created_at=now,
                        )
                        new_alarm_events.append(event)

                    self._alarm_states[slot] = new_state

                self.db.insert_readings(reading_rows)
                self._last_scan_at = now
                if settings["scan_mode"] == "auto":
                    self._next_scan_at = now + float(settings["scan_interval_sec"])
                else:
                    self._next_scan_at = None

                status_payload = self.build_status_payload()
                await self.ws_manager.broadcast("reading_update", status_payload)
                for ev in new_alarm_events:
                    await self.ws_manager.broadcast("alarm_event", ev)
                return status_payload
            finally:
                self._is_scanning = False

    def build_status_payload(self) -> dict[str, Any]:
        settings = self.db.get_public_settings()
        enabled_sensors = self.db.get_sensors(enabled_only=True)
        tanks: list[dict[str, Any]] = []
        active_alarms: list[dict[str, Any]] = []

        for s in enabled_sensors:
            slot = int(s["slot"])
            latest = self._latest_by_slot.get(slot)
            status = latest["status"] if latest else STATUS_UNKNOWN
            item = {
                "slot": slot,
                "name": s["name"],
                "short_label": s["short_label"],
                "slave_id": s["slave_id"],
                "channel": s["channel"],
                "sensor_range_m": s["sensor_range_m"],
                "empty_level_m": s["empty_level_m"],
                "full_level_m": s["full_level_m"],
                "offset_m": s["offset_m"],
                "high_alarm_pct": s["high_alarm_pct"],
                "low_alarm_pct": s["low_alarm_pct"],
                "alarms_enabled": s["alarms_enabled"],
                "raw_adc": latest["raw_adc"] if latest else None,
                "current_ma": latest["current_ma"] if latest else None,
                "level_m": latest["level_m"] if latest else None,
                "percent": latest["percent"] if latest else None,
                "status": status,
                "recorded_at": latest["recorded_at"] if latest else None,
            }
            tanks.append(item)
            if status in ALARM_STATUSES:
                active_alarms.append(
                    {
                        "sensor_slot": slot,
                        "sensor_name": s["name"],
                        "alarm_type": status,
                        "level_m": item["level_m"],
                        "percent": item["percent"],
                        "message": build_alarm_message(
                            sensor_name=s["name"],
                            prev_state=STATUS_UNKNOWN,
                            new_state=status,
                            level_m=item["level_m"],
                            percent=item["percent"],
                            current_ma=item["current_ma"],
                        ),
                    }
                )

        return {
            "server_time": time.time(),
            "scan_mode": settings["scan_mode"],
            "scan_interval_sec": settings["scan_interval_sec"],
            "driver_mode": settings["driver_mode"],
            "last_scan_at": self._last_scan_at,
            "next_scan_at": self._next_scan_at if settings["scan_mode"] == "auto" else None,
            "is_scanning": self._is_scanning,
            "hysteresis_pct": settings["hysteresis_pct"],
            "fault_ma_threshold": settings["fault_ma_threshold"],
            "tanks": tanks,
            "active_alarms": active_alarms,
        }

    def get_all_sensors_with_latest(self) -> list[dict[str, Any]]:
        sensors = self.db.get_sensors(enabled_only=False)
        out: list[dict[str, Any]] = []
        for s in sensors:
            latest = self._latest_by_slot.get(int(s["slot"]))
            item = dict(s)
            item["latest"] = (
                {
                    "raw_adc": latest["raw_adc"],
                    "current_ma": latest["current_ma"],
                    "level_m": latest["level_m"],
                    "percent": latest["percent"],
                    "status": latest["status"],
                    "recorded_at": latest["recorded_at"],
                }
                if latest
                else None
            )
            out.append(item)
        return out

    def build_display_payload(self) -> dict[str, Any]:
        """Compact read-only JSON payload specifically for LILYGO T-Display-S3."""
        settings = self.db.get_public_settings()
        enabled_sensors = self.db.get_sensors(enabled_only=True)
        now_ts = int(time.time())
        time_str = datetime.fromtimestamp(now_ts, tz=self.tz).strftime("%H:%M:%S")
        tanks: list[dict[str, Any]] = []
        has_alarm = False

        for s in enabled_sensors:
            latest = self._latest_by_slot.get(int(s["slot"]))
            status = latest["status"] if latest else STATUS_UNKNOWN
            if status in ALARM_STATUSES:
                has_alarm = True
            pct = (
                round(float(latest["percent"]), 1)
                if latest and latest["percent"] is not None
                else None
            )
            lvl_m = (
                round(float(latest["level_m"]), 2)
                if latest and latest["level_m"] is not None
                else None
            )
            tanks.append(
                {
                    "slot": int(s["slot"]),
                    "label": s["short_label"],
                    "pct": pct,
                    "m": lvl_m,
                    "full_m": round(float(s["full_level_m"]), 2),
                    "hi": round(float(s["high_alarm_pct"]), 1),
                    "lo": round(float(s["low_alarm_pct"]), 1),
                    "status": status,
                }
            )

        return {
            "ts": now_ts,
            "time_str": time_str,
            "scan_mode": settings["scan_mode"],
            "driver_mode": settings["driver_mode"],
            "has_alarm": has_alarm,
            "tanks": tanks,
        }

    def is_comm_error_active(self) -> bool:
        return any(
            st == STATUS_COMM_ERROR for st in self._alarm_states.values()
        )
