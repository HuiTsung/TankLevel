from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

ADC_MAX = 4095.0
MA_MAX = 20.0
MA_ZERO = 4.0
MA_SPAN = 16.0

STATUS_NORMAL = "normal"
STATUS_HIGH_ALARM = "high_alarm"
STATUS_LOW_ALARM = "low_alarm"
STATUS_SENSOR_FAULT = "sensor_fault"
STATUS_COMM_ERROR = "comm_error"
STATUS_UNKNOWN = "unknown"

ALARM_STATUSES = {
    STATUS_HIGH_ALARM,
    STATUS_LOW_ALARM,
    STATUS_SENSOR_FAULT,
    STATUS_COMM_ERROR,
}


@dataclass(frozen=True)
class ConvertedReading:
    raw_adc: int
    current_ma: float
    level_m: Optional[float]
    raw_percent: Optional[float]
    percent: Optional[float]
    sensor_fault: bool


def ma_to_adc(current_ma: float) -> int:
    clamped = max(0.0, min(MA_MAX, current_ma))
    return int(round((clamped / MA_MAX) * ADC_MAX))


def percent_to_adc(
    percent: float,
    sensor_range_m: float,
    empty_level_m: float,
    full_level_m: float,
    offset_m: float = 0.0,
) -> int:
    clamped_pct = max(0.0, min(100.0, percent))
    target_level_m = empty_level_m + (clamped_pct / 100.0) * (full_level_m - empty_level_m)
    sensor_m = target_level_m - offset_m
    if sensor_range_m <= 0:
        return ma_to_adc(MA_ZERO)
    current_ma = MA_ZERO + (sensor_m / sensor_range_m) * MA_SPAN
    return ma_to_adc(max(MA_ZERO, min(MA_MAX, current_ma)))


def convert_adc_to_reading(
    raw_adc: int,
    sensor_cfg: dict,
    fault_ma_threshold: float = 3.5,
) -> ConvertedReading:
    clamped_adc = max(0, min(int(ADC_MAX), int(raw_adc)))
    current_ma = (clamped_adc / ADC_MAX) * MA_MAX

    if current_ma < fault_ma_threshold:
        return ConvertedReading(
            raw_adc=clamped_adc,
            current_ma=round(current_ma, 3),
            level_m=None,
            raw_percent=None,
            percent=None,
            sensor_fault=True,
        )

    sensor_range_m = float(sensor_cfg["sensor_range_m"])
    empty_level_m = float(sensor_cfg["empty_level_m"])
    full_level_m = float(sensor_cfg["full_level_m"])
    offset_m = float(sensor_cfg["offset_m"])

    level_m = ((current_ma - MA_ZERO) / MA_SPAN) * sensor_range_m + offset_m
    if level_m < 0.0:
        level_m = 0.0

    span = full_level_m - empty_level_m
    if span <= 0.0:
        raw_percent = 0.0
    else:
        raw_percent = ((level_m - empty_level_m) / span) * 100.0

    percent = max(0.0, min(100.0, raw_percent))

    return ConvertedReading(
        raw_adc=clamped_adc,
        current_ma=round(current_ma, 3),
        level_m=round(level_m, 3),
        raw_percent=round(raw_percent, 2),
        percent=round(percent, 2),
        sensor_fault=False,
    )


def evaluate_alarm_state(
    prev_state: str,
    comm_error: bool,
    sensor_fault: bool,
    raw_percent: Optional[float],
    high_pct: float,
    low_pct: float,
    hysteresis_pct: float,
    alarms_enabled: bool,
) -> str:
    """Evaluate alarm state with priority and hysteresis deadband.

    Priority: comm_error > sensor_fault > (normal if alarms disabled) > high/low > normal
    """
    if comm_error:
        return STATUS_COMM_ERROR
    if sensor_fault or raw_percent is None:
        return STATUS_SENSOR_FAULT
    if not alarms_enabled:
        return STATUS_NORMAL

    hyst = max(0.0, float(hysteresis_pct))

    if prev_state == STATUS_HIGH_ALARM:
        if raw_percent <= high_pct - hyst:
            if raw_percent <= low_pct:
                return STATUS_LOW_ALARM
            return STATUS_NORMAL
        return STATUS_HIGH_ALARM

    if prev_state == STATUS_LOW_ALARM:
        if raw_percent >= low_pct + hyst:
            if raw_percent >= high_pct:
                return STATUS_HIGH_ALARM
            return STATUS_NORMAL
        return STATUS_LOW_ALARM

    if raw_percent >= high_pct:
        return STATUS_HIGH_ALARM
    if raw_percent <= low_pct:
        return STATUS_LOW_ALARM
    return STATUS_NORMAL


def build_alarm_message(
    sensor_name: str,
    prev_state: str,
    new_state: str,
    level_m: Optional[float],
    percent: Optional[float],
    current_ma: Optional[float],
) -> str:
    if new_state == STATUS_COMM_ERROR:
        return f"{sensor_name} 通訊異常（Modbus 連線逾時或無回應）"
    if new_state == STATUS_SENSOR_FAULT:
        ma_txt = f"{current_ma:.2f}mA" if current_ma is not None else "未知"
        return f"{sensor_name} 感測器斷線或故障（目前電流 {ma_txt}）"
    if new_state == STATUS_HIGH_ALARM:
        pct_txt = f"{percent:.1f}%" if percent is not None else "--"
        m_txt = f"{level_m:.2f}M" if level_m is not None else "--"
        return f"{sensor_name} 高水位警報：{pct_txt}（{m_txt}）"
    if new_state == STATUS_LOW_ALARM:
        pct_txt = f"{percent:.1f}%" if percent is not None else "--"
        m_txt = f"{level_m:.2f}M" if level_m is not None else "--"
        return f"{sensor_name} 低水位警報：{pct_txt}（{m_txt}）"
    if new_state == STATUS_NORMAL and prev_state in ALARM_STATUSES:
        pct_txt = f"{percent:.1f}%" if percent is not None else "--"
        m_txt = f"{level_m:.2f}M" if level_m is not None else "--"
        return f"{sensor_name} 已恢復正常：{pct_txt}（{m_txt}）"
    return f"{sensor_name} 狀態變更為 {new_state}"
