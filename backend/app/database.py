from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Optional

from .auth import hash_password, verify_password

RANGE_CONFIG: dict[str, tuple[int, int]] = {
    "1h": (3600, 0),          # raw points
    "6h": (6 * 3600, 60),     # 1-min buckets
    "24h": (24 * 3600, 300),  # 5-min buckets
    "7d": (7 * 86400, 1800),  # 30-min buckets
    "30d": (30 * 86400, 7200),  # 2-hr buckets
}

DEFAULT_SETTINGS_CAST: dict[str, type] = {
    "driver_mode": str,
    "modbus_host": str,
    "modbus_port": int,
    "modbus_timeout_sec": float,
    "scan_mode": str,
    "scan_interval_sec": int,
    "retention_days": int,
    "hysteresis_pct": float,
    "fault_ma_threshold": float,
}

PUBLIC_SETTING_KEYS = list(DEFAULT_SETTINGS_CAST.keys())


class Database:
    def __init__(self, db_path: Path, initial_admin_password: str = "admin123") -> None:
        self.db_path = Path(db_path)
        self.initial_admin_password = initial_admin_password
        self._lock = threading.RLock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema_and_seed()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
        return conn

    def _init_schema_and_seed(self) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS system_settings (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS sensors (
                        slot INTEGER PRIMARY KEY,
                        enabled INTEGER NOT NULL,
                        name TEXT NOT NULL,
                        short_label TEXT NOT NULL,
                        slave_id INTEGER NOT NULL,
                        channel INTEGER NOT NULL,
                        sensor_range_m REAL NOT NULL,
                        empty_level_m REAL NOT NULL,
                        full_level_m REAL NOT NULL,
                        offset_m REAL NOT NULL,
                        high_alarm_pct REAL NOT NULL,
                        low_alarm_pct REAL NOT NULL,
                        alarms_enabled INTEGER NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS readings (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        sensor_slot INTEGER NOT NULL,
                        recorded_at REAL NOT NULL,
                        raw_adc INTEGER,
                        current_ma REAL,
                        level_m REAL,
                        percent REAL,
                        status TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_readings_slot_time
                        ON readings (sensor_slot, recorded_at);
                    CREATE INDEX IF NOT EXISTS idx_readings_time
                        ON readings (recorded_at);

                    CREATE TABLE IF NOT EXISTS alarm_events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        sensor_slot INTEGER NOT NULL,
                        sensor_name TEXT NOT NULL,
                        alarm_type TEXT NOT NULL,
                        level_m REAL,
                        percent REAL,
                        message TEXT NOT NULL,
                        created_at REAL NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_alarm_events_created
                        ON alarm_events (created_at DESC);

                    CREATE TABLE IF NOT EXISTS login_rate_state (
                        scope_key TEXT PRIMARY KEY,
                        failure_timestamps TEXT NOT NULL,
                        strike_count INTEGER NOT NULL DEFAULT 0,
                        locked_until REAL NOT NULL DEFAULT 0.0,
                        updated_at REAL NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS auth_audit_logs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        client_ip TEXT NOT NULL,
                        event_type TEXT NOT NULL,
                        detail TEXT NOT NULL,
                        created_at REAL NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_auth_audit_created
                        ON auth_audit_logs (created_at DESC);
                    """
                )

                default_settings = {
                    "driver_mode": "mock",
                    "modbus_host": "192.168.100.50",
                    "modbus_port": "506",
                    "modbus_timeout_sec": "3.0",
                    "scan_mode": "auto",
                    "scan_interval_sec": "30",
                    "retention_days": "90",
                    "hysteresis_pct": "3.0",
                    "fault_ma_threshold": "3.5",
                    "session_secret": secrets.token_hex(32),
                    "admin_password_hash": hash_password(self.initial_admin_password),
                }
                for key, value in default_settings.items():
                    conn.execute(
                        "INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)",
                        (key, value),
                    )

                has_default_flag = conn.execute(
                    "SELECT value FROM system_settings WHERE key = 'using_default_password'"
                ).fetchone()
                if has_default_flag is None:
                    pwd_row = conn.execute(
                        "SELECT value FROM system_settings WHERE key = 'admin_password_hash'"
                    ).fetchone()
                    is_default = verify_password("admin123", str(pwd_row["value"]) if pwd_row else "")
                    conn.execute(
                        "INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)",
                        ("using_default_password", "1" if is_default else "0"),
                    )

                existing_sensors = conn.execute("SELECT COUNT(*) FROM sensors").fetchone()[0]
                if existing_sensors == 0:
                    seed_sensors = [
                        (1, 1, "主水塔", "T1", 1, 0, 3.0, 0.0, 1.8, 0.0, 90.0, 20.0, 1),
                        (2, 0, "水塔 2", "T2", 1, 1, 3.0, 0.0, 1.8, 0.0, 90.0, 20.0, 1),
                        (3, 0, "水塔 3", "T3", 1, 2, 3.0, 0.0, 1.8, 0.0, 90.0, 20.0, 1),
                        (4, 0, "水塔 4", "T4", 1, 3, 3.0, 0.0, 1.8, 0.0, 90.0, 20.0, 1),
                    ]
                    conn.executemany(
                        """
                        INSERT INTO sensors (
                            slot, enabled, name, short_label, slave_id, channel,
                            sensor_range_m, empty_level_m, full_level_m, offset_m,
                            high_alarm_pct, low_alarm_pct, alarms_enabled
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        seed_sensors,
                    )
                conn.commit()
            finally:
                conn.close()

    def get_setting(self, key: str, default: Optional[str] = None) -> Optional[str]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT value FROM system_settings WHERE key = ?", (key,)
                ).fetchone()
                return str(row["value"]) if row else default
            finally:
                conn.close()

    def set_setting(self, key: str, value: Any) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO system_settings (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    (key, str(value)),
                )
                conn.commit()
            finally:
                conn.close()

    def delete_setting(self, key: str) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM system_settings WHERE key = ?", (key,))
                conn.commit()
            finally:
                conn.close()

    def get_public_settings(self) -> dict[str, Any]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute("SELECT key, value FROM system_settings").fetchall()
                raw = {row["key"]: row["value"] for row in rows}
            finally:
                conn.close()
        result: dict[str, Any] = {}
        for key, caster in DEFAULT_SETTINGS_CAST.items():
            if key in raw:
                result[key] = caster(raw[key])
        return result

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            conn = self._connect()
            try:
                for key, value in updates.items():
                    if key not in DEFAULT_SETTINGS_CAST:
                        continue
                    conn.execute(
                        """
                        INSERT INTO system_settings (key, value) VALUES (?, ?)
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value
                        """,
                        (key, str(value)),
                    )
                conn.commit()
            finally:
                conn.close()
        return self.get_public_settings()

    @staticmethod
    def _row_to_sensor(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "slot": int(row["slot"]),
            "enabled": bool(row["enabled"]),
            "name": str(row["name"]),
            "short_label": str(row["short_label"]),
            "slave_id": int(row["slave_id"]),
            "channel": int(row["channel"]),
            "sensor_range_m": float(row["sensor_range_m"]),
            "empty_level_m": float(row["empty_level_m"]),
            "full_level_m": float(row["full_level_m"]),
            "offset_m": float(row["offset_m"]),
            "high_alarm_pct": float(row["high_alarm_pct"]),
            "low_alarm_pct": float(row["low_alarm_pct"]),
            "alarms_enabled": bool(row["alarms_enabled"]),
        }

    def get_sensors(self, enabled_only: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT * FROM sensors"
        if enabled_only:
            sql += " WHERE enabled = 1"
        sql += " ORDER BY slot ASC"
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(sql).fetchall()
                return [self._row_to_sensor(r) for r in rows]
            finally:
                conn.close()

    def get_sensor(self, slot: int) -> Optional[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM sensors WHERE slot = ?", (slot,)
                ).fetchone()
                return self._row_to_sensor(row) if row else None
            finally:
                conn.close()

    def update_sensor(self, slot: int, data: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    UPDATE sensors SET
                        enabled = ?,
                        name = ?,
                        short_label = ?,
                        slave_id = ?,
                        channel = ?,
                        sensor_range_m = ?,
                        empty_level_m = ?,
                        full_level_m = ?,
                        offset_m = ?,
                        high_alarm_pct = ?,
                        low_alarm_pct = ?,
                        alarms_enabled = ?
                    WHERE slot = ?
                    """,
                    (
                        1 if data["enabled"] else 0,
                        data["name"],
                        data["short_label"],
                        int(data["slave_id"]),
                        int(data["channel"]),
                        float(data["sensor_range_m"]),
                        float(data["empty_level_m"]),
                        float(data["full_level_m"]),
                        float(data["offset_m"]),
                        float(data["high_alarm_pct"]),
                        float(data["low_alarm_pct"]),
                        1 if data["alarms_enabled"] else 0,
                        int(slot),
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        updated = self.get_sensor(slot)
        assert updated is not None
        return updated

    def insert_readings(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        with self._lock:
            conn = self._connect()
            try:
                conn.executemany(
                    """
                    INSERT INTO readings (
                        sensor_slot, recorded_at, raw_adc, current_ma,
                        level_m, percent, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            r["sensor_slot"],
                            r["recorded_at"],
                            r["raw_adc"],
                            r["current_ma"],
                            r["level_m"],
                            r["percent"],
                            r["status"],
                        )
                        for r in rows
                    ],
                )
                conn.commit()
            finally:
                conn.close()

    def get_latest_readings(self) -> dict[int, dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT r.*
                    FROM readings r
                    INNER JOIN (
                        SELECT sensor_slot, MAX(id) AS max_id
                        FROM readings
                        GROUP BY sensor_slot
                    ) latest ON r.id = latest.max_id
                    """
                ).fetchall()
                return {
                    int(r["sensor_slot"]): {
                        "sensor_slot": int(r["sensor_slot"]),
                        "recorded_at": float(r["recorded_at"]),
                        "raw_adc": r["raw_adc"],
                        "current_ma": r["current_ma"],
                        "level_m": r["level_m"],
                        "percent": r["percent"],
                        "status": str(r["status"]),
                    }
                    for r in rows
                }
            finally:
                conn.close()

    def query_history(self, range_key: str, slot_filter: str = "all") -> dict[str, Any]:
        window_sec, bucket_sec = RANGE_CONFIG.get(range_key, RANGE_CONFIG["24h"])
        now = time.time()
        since = now - window_sec

        if slot_filter == "all":
            sensors = self.get_sensors(enabled_only=True)
        else:
            slot_num = int(slot_filter)
            s = self.get_sensor(slot_num)
            sensors = [s] if s else []

        slot_ids = [s["slot"] for s in sensors]
        series_map: dict[int, list[dict[str, Any]]] = {sid: [] for sid in slot_ids}

        if slot_ids:
            placeholders = ",".join("?" for _ in slot_ids)
            with self._lock:
                conn = self._connect()
                try:
                    if bucket_sec == 0:
                        rows = conn.execute(
                            f"""
                            SELECT sensor_slot, recorded_at, level_m, percent, current_ma, status
                            FROM readings
                            WHERE sensor_slot IN ({placeholders}) AND recorded_at >= ?
                            ORDER BY recorded_at ASC
                            """,
                            (*slot_ids, since),
                        ).fetchall()
                        for r in rows:
                            series_map[int(r["sensor_slot"])].append(
                                {
                                    "ts": round(float(r["recorded_at"]), 1),
                                    "level_m": round(float(r["level_m"]), 3) if r["level_m"] is not None else None,
                                    "percent": round(float(r["percent"]), 2) if r["percent"] is not None else None,
                                    "current_ma": round(float(r["current_ma"]), 2) if r["current_ma"] is not None else None,
                                    "status": str(r["status"]),
                                }
                            )
                    else:
                        rows = conn.execute(
                            f"""
                            SELECT
                                sensor_slot,
                                (CAST(recorded_at / ? AS INTEGER) * ?) AS bucket_ts,
                                AVG(level_m) AS avg_level_m,
                                AVG(percent) AS avg_percent,
                                AVG(current_ma) AS avg_current_ma,
                                MAX(CASE WHEN status IN ('comm_error','sensor_fault','high_alarm','low_alarm') THEN status ELSE 'normal' END) AS agg_status
                            FROM readings
                            WHERE sensor_slot IN ({placeholders}) AND recorded_at >= ?
                            GROUP BY sensor_slot, bucket_ts
                            ORDER BY bucket_ts ASC
                            """,
                            (bucket_sec, bucket_sec, *slot_ids, since),
                        ).fetchall()
                        for r in rows:
                            series_map[int(r["sensor_slot"])].append(
                                {
                                    "ts": float(r["bucket_ts"]),
                                    "level_m": round(float(r["avg_level_m"]), 3) if r["avg_level_m"] is not None else None,
                                    "percent": round(float(r["avg_percent"]), 2) if r["avg_percent"] is not None else None,
                                    "current_ma": round(float(r["avg_current_ma"]), 2) if r["avg_current_ma"] is not None else None,
                                    "status": str(r["agg_status"]),
                                }
                            )
                finally:
                    conn.close()

        return {
            "range": range_key,
            "bucket_sec": bucket_sec,
            "from_ts": since,
            "to_ts": now,
            "sensors": [
                {
                    "slot": s["slot"],
                    "name": s["name"],
                    "short_label": s["short_label"],
                    "full_level_m": s["full_level_m"],
                    "empty_level_m": s["empty_level_m"],
                    "high_alarm_pct": s["high_alarm_pct"],
                    "low_alarm_pct": s["low_alarm_pct"],
                    "alarms_enabled": s["alarms_enabled"],
                    "points": series_map.get(s["slot"], []),
                }
                for s in sensors
            ],
        }

    def insert_alarm_event(
        self,
        sensor_slot: int,
        sensor_name: str,
        alarm_type: str,
        level_m: Optional[float],
        percent: Optional[float],
        message: str,
        created_at: Optional[float] = None,
    ) -> dict[str, Any]:
        ts = float(created_at if created_at is not None else time.time())
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """
                    INSERT INTO alarm_events (
                        sensor_slot, sensor_name, alarm_type, level_m, percent, message, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (sensor_slot, sensor_name, alarm_type, level_m, percent, message, ts),
                )
                conn.commit()
                event_id = cur.lastrowid
            finally:
                conn.close()
        return {
            "id": int(event_id),
            "sensor_slot": sensor_slot,
            "sensor_name": sensor_name,
            "alarm_type": alarm_type,
            "level_m": level_m,
            "percent": percent,
            "message": message,
            "created_at": ts,
        }

    def get_alarm_events(self, limit: int = 50) -> list[dict[str, Any]]:
        safe_limit = max(1, min(500, int(limit)))
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT id, sensor_slot, sensor_name, alarm_type, level_m, percent, message, created_at
                    FROM alarm_events
                    ORDER BY created_at DESC, id DESC
                    LIMIT ?
                    """,
                    (safe_limit,),
                ).fetchall()
                return [
                    {
                        "id": int(r["id"]),
                        "sensor_slot": int(r["sensor_slot"]),
                        "sensor_name": str(r["sensor_name"]),
                        "alarm_type": str(r["alarm_type"]),
                        "level_m": r["level_m"],
                        "percent": r["percent"],
                        "message": str(r["message"]),
                        "created_at": float(r["created_at"]),
                    }
                    for r in rows
                ]
            finally:
                conn.close()

    def clear_alarm_events(self) -> int:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute("DELETE FROM alarm_events")
                conn.commit()
                return int(cur.rowcount)
            finally:
                conn.close()

    def get_rate_state(self, scope_key: str) -> Optional[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    """
                    SELECT scope_key, failure_timestamps, strike_count, locked_until, updated_at
                    FROM login_rate_state WHERE scope_key = ?
                    """,
                    (scope_key,),
                ).fetchone()
                if not row:
                    return None
                try:
                    ts_list = json.loads(row["failure_timestamps"])
                    if not isinstance(ts_list, list):
                        ts_list = []
                except Exception:
                    ts_list = []
                return {
                    "scope_key": str(row["scope_key"]),
                    "failure_timestamps": [float(ts) for ts in ts_list],
                    "strike_count": int(row["strike_count"]),
                    "locked_until": float(row["locked_until"]),
                    "updated_at": float(row["updated_at"]),
                }
            finally:
                conn.close()

    def upsert_rate_state(
        self,
        scope_key: str,
        failure_timestamps: list[float],
        strike_count: int,
        locked_until: float,
        updated_at: float,
    ) -> None:
        encoded = json.dumps([float(ts) for ts in failure_timestamps], separators=(",", ":"))
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO login_rate_state (
                        scope_key, failure_timestamps, strike_count, locked_until, updated_at
                    ) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(scope_key) DO UPDATE SET
                        failure_timestamps = excluded.failure_timestamps,
                        strike_count = excluded.strike_count,
                        locked_until = excluded.locked_until,
                        updated_at = excluded.updated_at
                    """,
                    (scope_key, encoded, int(strike_count), float(locked_until), float(updated_at)),
                )
                conn.commit()
            finally:
                conn.close()

    def delete_rate_state(self, scope_key: str) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM login_rate_state WHERE scope_key = ?", (scope_key,))
                conn.commit()
            finally:
                conn.close()

    def list_active_lockouts(self, now: float) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT scope_key, strike_count, locked_until, updated_at
                    FROM login_rate_state
                    WHERE locked_until > ?
                    ORDER BY locked_until DESC
                    """,
                    (float(now),),
                ).fetchall()
                return [
                    {
                        "scope_key": str(r["scope_key"]),
                        "strike_count": int(r["strike_count"]),
                        "locked_until": float(r["locked_until"]),
                        "updated_at": float(r["updated_at"]),
                    }
                    for r in rows
                ]
            finally:
                conn.close()

    def clear_all_rate_states(self) -> int:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute("DELETE FROM login_rate_state")
                conn.commit()
                return int(cur.rowcount)
            finally:
                conn.close()

    def prune_rate_states(self, cutoff_ts: float, max_rows: int = 2000) -> int:
        now = time.time()
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """
                    DELETE FROM login_rate_state
                    WHERE locked_until <= ? AND updated_at < ?
                    """,
                    (now, float(cutoff_ts)),
                )
                deleted = int(cur.rowcount)
                total = conn.execute("SELECT COUNT(*) FROM login_rate_state").fetchone()[0]
                if total > max_rows:
                    overflow = int(total - max_rows)
                    cur2 = conn.execute(
                        """
                        DELETE FROM login_rate_state
                        WHERE scope_key IN (
                            SELECT scope_key FROM login_rate_state
                            WHERE scope_key != '__global__'
                            ORDER BY locked_until ASC, updated_at ASC
                            LIMIT ?
                        )
                        """,
                        (overflow,),
                    )
                    deleted += int(cur2.rowcount)
                conn.commit()
                return deleted
            finally:
                conn.close()

    def insert_auth_audit(
        self,
        client_ip: str,
        event_type: str,
        detail: str,
        created_at: Optional[float] = None,
    ) -> dict[str, Any]:
        ts = float(created_at if created_at is not None else time.time())
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """
                    INSERT INTO auth_audit_logs (client_ip, event_type, detail, created_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (client_ip[:64], event_type[:32], detail[:200], ts),
                )
                # Keep at most latest 200 audit rows to prevent unbounded growth
                conn.execute(
                    """
                    DELETE FROM auth_audit_logs
                    WHERE id NOT IN (
                        SELECT id FROM auth_audit_logs ORDER BY id DESC LIMIT 200
                    )
                    """
                )
                conn.commit()
                row_id = int(cur.lastrowid)
            finally:
                conn.close()
        return {
            "id": row_id,
            "client_ip": client_ip[:64],
            "event_type": event_type[:32],
            "detail": detail[:200],
            "created_at": ts,
        }

    def get_auth_audit_logs(self, limit: int = 30) -> list[dict[str, Any]]:
        safe_limit = max(1, min(200, int(limit)))
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT id, client_ip, event_type, detail, created_at
                    FROM auth_audit_logs
                    ORDER BY created_at DESC, id DESC
                    LIMIT ?
                    """,
                    (safe_limit,),
                ).fetchall()
                return [
                    {
                        "id": int(r["id"]),
                        "client_ip": str(r["client_ip"]),
                        "event_type": str(r["event_type"]),
                        "detail": str(r["detail"]),
                        "created_at": float(r["created_at"]),
                    }
                    for r in rows
                ]
            finally:
                conn.close()

    def cleanup_old_data(self, retention_days: int) -> dict[str, int]:
        now = time.time()
        cutoff = now - max(1, int(retention_days)) * 86400
        with self._lock:
            conn = self._connect()
            try:
                cur_r = conn.execute("DELETE FROM readings WHERE recorded_at < ?", (cutoff,))
                cur_a = conn.execute("DELETE FROM alarm_events WHERE created_at < ?", (cutoff,))
                cur_audit = conn.execute(
                    "DELETE FROM auth_audit_logs WHERE created_at < ?", (cutoff,)
                )
                cur_rate = conn.execute(
                    "DELETE FROM login_rate_state WHERE locked_until <= ? AND updated_at < ?",
                    (now, now - 86400),
                )
                conn.commit()
                return {
                    "readings_deleted": int(cur_r.rowcount),
                    "alarms_deleted": int(cur_a.rowcount),
                    "audit_deleted": int(cur_audit.rowcount),
                    "rate_states_deleted": int(cur_rate.rowcount),
                }
            finally:
                conn.close()
