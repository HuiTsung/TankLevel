from __future__ import annotations

import pytest

from app.level_math import (
    STATUS_COMM_ERROR,
    STATUS_HIGH_ALARM,
    STATUS_LOW_ALARM,
    STATUS_NORMAL,
    STATUS_SENSOR_FAULT,
    STATUS_UNKNOWN,
    convert_adc_to_reading,
    evaluate_alarm_state,
    ma_to_adc,
    percent_to_adc,
)

DEFAULT_SENSOR = {
    "sensor_range_m": 3.0,
    "empty_level_m": 0.0,
    "full_level_m": 1.8,
    "offset_m": 0.0,
}


def test_ma_and_adc_conversion_roundtrip() -> None:
    assert ma_to_adc(0.0) == 0
    assert ma_to_adc(20.0) == 4095
    assert 818 <= ma_to_adc(4.0) <= 820


def test_4ma_is_zero_level() -> None:
    res = convert_adc_to_reading(ma_to_adc(4.0), DEFAULT_SENSOR)
    assert not res.sensor_fault
    assert res.current_ma == pytest.approx(4.0, abs=0.01)
    assert res.level_m == pytest.approx(0.0, abs=0.01)
    assert res.percent == pytest.approx(0.0, abs=0.2)


def test_20ma_full_range_clamps_percent_to_100() -> None:
    res = convert_adc_to_reading(4095, DEFAULT_SENSOR)
    assert not res.sensor_fault
    assert res.current_ma == pytest.approx(20.0, abs=0.01)
    assert res.level_m == pytest.approx(3.0, abs=0.01)
    assert res.percent == 100.0
    assert res.raw_percent > 160.0


def test_scaled_tank_full_height_1_8m() -> None:
    # 0.9m is 50% of a 1.8m full tank (0.9/3.0 of 16mA + 4mA = 8.8mA)
    adc = ma_to_adc(8.8)
    res = convert_adc_to_reading(adc, DEFAULT_SENSOR)
    assert not res.sensor_fault
    assert res.level_m == pytest.approx(0.9, abs=0.02)
    assert res.percent == pytest.approx(50.0, abs=0.8)


def test_empty_level_and_offset() -> None:
    cfg = {
        "sensor_range_m": 3.0,
        "empty_level_m": 0.2,
        "full_level_m": 1.7,
        "offset_m": 0.1,
    }
    adc = percent_to_adc(60.0, 3.0, 0.2, 1.7, 0.1)
    res = convert_adc_to_reading(adc, cfg)
    assert not res.sensor_fault
    assert res.level_m == pytest.approx(1.1, abs=0.02)
    assert res.percent == pytest.approx(60.0, abs=0.8)


def test_sensor_fault_below_3_5ma() -> None:
    res = convert_adc_to_reading(ma_to_adc(2.0), DEFAULT_SENSOR, fault_ma_threshold=3.5)
    assert res.sensor_fault is True
    assert res.level_m is None
    assert res.percent is None
    assert res.current_ma == pytest.approx(2.0, abs=0.02)


def test_alarm_hysteresis_and_priority() -> None:
    # Trigger high alarm at 90%
    st = evaluate_alarm_state(STATUS_UNKNOWN, False, False, 91.0, 90.0, 20.0, 3.0, True)
    assert st == STATUS_HIGH_ALARM

    # Stay in high alarm inside deadband (88% > 90-3=87%)
    st = evaluate_alarm_state(STATUS_HIGH_ALARM, False, False, 88.0, 90.0, 20.0, 3.0, True)
    assert st == STATUS_HIGH_ALARM

    # Clear high alarm at or below 87%
    st = evaluate_alarm_state(STATUS_HIGH_ALARM, False, False, 87.0, 90.0, 20.0, 3.0, True)
    assert st == STATUS_NORMAL

    # Trigger low alarm at 20%
    st = evaluate_alarm_state(STATUS_NORMAL, False, False, 19.5, 90.0, 20.0, 3.0, True)
    assert st == STATUS_LOW_ALARM

    # Stay in low alarm inside deadband (22% < 20+3=23%)
    st = evaluate_alarm_state(STATUS_LOW_ALARM, False, False, 22.0, 90.0, 20.0, 3.0, True)
    assert st == STATUS_LOW_ALARM

    # Clear low alarm at or above 23%
    st = evaluate_alarm_state(STATUS_LOW_ALARM, False, False, 23.0, 90.0, 20.0, 3.0, True)
    assert st == STATUS_NORMAL

    # Priority: comm_error > sensor_fault > alarms_enabled=False
    assert (
        evaluate_alarm_state(STATUS_HIGH_ALARM, True, True, 95.0, 90.0, 20.0, 3.0, False)
        == STATUS_COMM_ERROR
    )
    assert (
        evaluate_alarm_state(STATUS_HIGH_ALARM, False, True, None, 90.0, 20.0, 3.0, False)
        == STATUS_SENSOR_FAULT
    )
    assert (
        evaluate_alarm_state(STATUS_HIGH_ALARM, False, False, 95.0, 90.0, 20.0, 3.0, False)
        == STATUS_NORMAL
    )
