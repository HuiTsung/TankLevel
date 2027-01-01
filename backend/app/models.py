from __future__ import annotations

import re
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from .auth import validate_password_strength

ASCII_LABEL_RE = re.compile(r"^[ -~]{1,10}$")


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)
    pow_challenge: Optional[str] = Field(default=None, max_length=512)
    pow_nonce: Optional[str] = Field(default=None, max_length=64)
    totp_code: Optional[str] = Field(default=None, max_length=16)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def check_strength(cls, v: str) -> str:
        return validate_password_strength(v)


class TotpActionRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    code: str = Field(min_length=6, max_length=16)


class SystemSettingsUpdate(BaseModel):
    driver_mode: Optional[Literal["mock", "modbus"]] = None
    modbus_host: Optional[str] = Field(default=None, min_length=1, max_length=255)
    modbus_port: Optional[int] = Field(default=None, ge=1, le=65535)
    modbus_timeout_sec: Optional[float] = Field(default=None, ge=0.5, le=30.0)
    scan_mode: Optional[Literal["auto", "manual"]] = None
    scan_interval_sec: Optional[int] = Field(default=None, ge=5, le=3600)
    retention_days: Optional[int] = Field(default=None, ge=1, le=3650)
    hysteresis_pct: Optional[float] = Field(default=None, ge=0.0, le=30.0)
    fault_ma_threshold: Optional[float] = Field(default=None, ge=0.5, le=4.5)

    @field_validator("modbus_host")
    @classmethod
    def strip_host(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Gateway IP / 主機位址不可為空白")
        return cleaned


class SensorUpdate(BaseModel):
    enabled: bool
    name: str = Field(min_length=1, max_length=32)
    short_label: str = Field(min_length=1, max_length=10)
    slave_id: int = Field(ge=1, le=255)
    channel: int = Field(ge=0, le=3)
    sensor_range_m: float = Field(gt=0.1, le=50.0)
    empty_level_m: float = Field(ge=0.0, le=50.0)
    full_level_m: float = Field(gt=0.0, le=50.0)
    offset_m: float = Field(ge=-10.0, le=10.0)
    high_alarm_pct: float = Field(ge=1.0, le=100.0)
    low_alarm_pct: float = Field(ge=0.0, le=99.0)
    alarms_enabled: bool

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("顯示名稱不可為空白")
        return cleaned

    @field_validator("short_label")
    @classmethod
    def validate_short_label(cls, v: str) -> str:
        cleaned = v.strip()
        if not ASCII_LABEL_RE.match(cleaned):
            raise ValueError("短標籤須為 1–10 個 ASCII 字元（例如 T1、MAIN）以相容 1.9 吋螢幕")
        return cleaned

    @model_validator(mode="after")
    def validate_ranges(self) -> "SensorUpdate":
        if self.full_level_m <= self.empty_level_m:
            raise ValueError("滿水高度必須大於空水高度")
        if self.high_alarm_pct <= self.low_alarm_pct:
            raise ValueError("高水位警報門檻必須大於低水位警報門檻")
        return self


class TestModbusRequest(BaseModel):
    host: Optional[str] = None
    port: Optional[int] = Field(default=None, ge=1, le=65535)
    timeout_sec: Optional[float] = Field(default=None, ge=0.5, le=30.0)
    slave_id: int = Field(default=1, ge=1, le=255)


class MockSlotUpdate(BaseModel):
    slot: int = Field(ge=1, le=4)
    mode: Literal["wave", "manual", "wire_break", "comm_timeout"]
    manual_pct: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    manual_ma: Optional[float] = Field(default=None, ge=0.0, le=20.0)


class MockBatchUpdate(BaseModel):
    slots: list[MockSlotUpdate]
