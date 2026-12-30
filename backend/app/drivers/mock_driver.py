from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Callable, Optional

from ..level_math import ma_to_adc, percent_to_adc
from .base import BaseDriver

WIRE_BREAK_ADC = 200  # ~0.98 mA (< 3.5 mA fault threshold)


@dataclass
class MockSlotState:
    slot: int
    mode: str = "wave"  # wave | manual | wire_break | comm_timeout
    manual_pct: float = 65.0
    manual_ma: Optional[float] = None


class MockDriver(BaseDriver):
    """Interactive simulator matching LORA-MODBUS-4AI ADC registers (0-4095)."""

    def __init__(self, sensors_provider: Callable[[], list[dict]]) -> None:
        self._sensors_provider = sensors_provider
        self._start_time = time.monotonic()
        self._slots: dict[int, MockSlotState] = {
            1: MockSlotState(slot=1, mode="wave", manual_pct=68.0),
            2: MockSlotState(slot=2, mode="wave", manual_pct=45.0),
            3: MockSlotState(slot=3, mode="wave", manual_pct=82.0),
            4: MockSlotState(slot=4, mode="wave", manual_pct=30.0),
        }

    def get_state(self) -> list[dict]:
        return [
            {
                "slot": st.slot,
                "mode": st.mode,
                "manual_pct": st.manual_pct,
                "manual_ma": st.manual_ma,
            }
            for st in (self._slots[i] for i in range(1, 5))
        ]

    def update_slots(self, updates: list[dict]) -> list[dict]:
        for item in updates:
            slot = int(item["slot"])
            if slot not in self._slots:
                continue
            st = self._slots[slot]
            st.mode = str(item["mode"])
            if item.get("manual_pct") is not None:
                st.manual_pct = float(item["manual_pct"])
            if "manual_ma" in item:
                st.manual_ma = float(item["manual_ma"]) if item["manual_ma"] is not None else None
        return self.get_state()

    def _compute_wave_adc(self, sensor: dict, elapsed: float) -> int:
        slot = int(sensor["slot"])
        phase = (slot - 1) * 1.4
        # Smooth realistic wave oscillating between ~30% and ~82%
        period_sec = 240.0 + (slot - 1) * 45.0
        pct = 56.0 + 26.0 * math.sin((2.0 * math.pi * elapsed / period_sec) + phase)
        pct += 2.0 * math.sin((2.0 * math.pi * elapsed / 55.0) + slot)
        pct = max(5.0, min(96.0, pct))
        return percent_to_adc(
            percent=pct,
            sensor_range_m=float(sensor["sensor_range_m"]),
            empty_level_m=float(sensor["empty_level_m"]),
            full_level_m=float(sensor["full_level_m"]),
            offset_m=float(sensor["offset_m"]),
        )

    async def read_slaves(self, slave_ids: list[int]) -> dict[int, Optional[list[int]]]:
        elapsed = time.monotonic() - self._start_time
        sensors = self._sensors_provider()
        unique_ids = sorted({int(sid) for sid in slave_ids})
        # Default mid-scale (~12mA) for unmapped channels
        results: dict[int, Optional[list[int]]] = {
            sid: [ma_to_adc(12.0)] * 4 for sid in unique_ids
        }
        timed_out_slaves: set[int] = set()

        for sensor in sensors:
            sid = int(sensor["slave_id"])
            ch = int(sensor["channel"])
            slot = int(sensor["slot"])
            if sid not in results or not (0 <= ch <= 3):
                continue
            st = self._slots.get(slot)
            if st is None:
                continue

            if st.mode == "comm_timeout":
                timed_out_slaves.add(sid)
                continue
            if st.mode == "wire_break":
                adc = WIRE_BREAK_ADC
            elif st.mode == "manual":
                if st.manual_ma is not None:
                    adc = ma_to_adc(st.manual_ma)
                else:
                    adc = percent_to_adc(
                        percent=st.manual_pct,
                        sensor_range_m=float(sensor["sensor_range_m"]),
                        empty_level_m=float(sensor["empty_level_m"]),
                        full_level_m=float(sensor["full_level_m"]),
                        offset_m=float(sensor["offset_m"]),
                    )
            else:
                adc = self._compute_wave_adc(sensor, elapsed)

            regs = results[sid]
            if regs is not None:
                regs[ch] = max(0, min(4095, int(adc)))

        for sid in timed_out_slaves:
            results[sid] = None

        return results

    async def close(self) -> None:
        return None
