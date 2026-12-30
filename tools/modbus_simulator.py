#!/usr/bin/env python3
"""Standalone Modbus TCP simulator for Amsamotion LORA-ETH + LORA-MODBUS-4AI.

Simulates FC 0x04 Read Input Registers at address 0x0000-0x0003 (AI0-AI3),
where raw ADC 0-4095 corresponds to 0-20mA (4-20mA sensor = ~819-4095).

Usage examples:
    python tools/modbus_simulator.py --port 506 --slave-id 1 --mode wave
    python tools/modbus_simulator.py --port 15060 --slave-id 1,2 --mode static --ma 12.0,8.5,16.0,4.0
"""
from __future__ import annotations

import argparse
import asyncio
import logging
import math
import signal
import time

from pymodbus.datastore import (
    ModbusSequentialDataBlock,
    ModbusServerContext,
    ModbusSlaveContext,
)
from pymodbus.server import StartAsyncTcpServer

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [SIM] %(message)s",
)
logger = logging.getLogger("modbus_sim")


def ma_to_adc(ma: float) -> int:
    clamped = max(0.0, min(20.0, ma))
    return int(round((clamped / 20.0) * 4095.0))


def adc_to_ma(adc: int) -> float:
    return (adc / 4095.0) * 20.0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="LORA-ETH + LORA-MODBUS-4AI Modbus TCP 模擬器")
    parser.add_argument("--host", default="0.0.0.0", help="監聽位址（預設 0.0.0.0）")
    parser.add_argument("--port", type=int, default=506, help="Modbus TCP 連接埠（預設 506）")
    parser.add_argument(
        "--slave-id",
        default="1",
        help="模擬站號，支援逗號分隔多站號（例如 1 或 1,2）",
    )
    parser.add_argument(
        "--mode",
        choices=["wave", "static"],
        default="wave",
        help="wave=自動波形變化, static=固定電流輸出",
    )
    parser.add_argument(
        "--ma",
        default="12.0,8.0,16.0,4.0",
        help="static 模式下 AI0~AI3 的固定電流(mA)，以逗號分隔",
    )
    parser.add_argument(
        "--range-m",
        type=float,
        default=3.0,
        help="日誌顯示用感測器量程(M)，預設 3.0",
    )
    parser.add_argument(
        "--update-sec",
        type=float,
        default=1.0,
        help="wave 模式更新週期(秒)，預設 1.0",
    )
    return parser.parse_args()


def build_context(slave_ids: list[int], initial_adcs: list[int]) -> ModbusServerContext:
    slaves: dict[int, ModbusSlaveContext] = {}
    for idx, sid in enumerate(slave_ids):
        # pymodbus 3.8.6 ModbusSlaveContext offsets addresses by +1 internally,
        # so starting the datablock at 1 maps wire address 0x0000 to vals[0].
        vals = list(initial_adcs)
        if idx > 0:
            vals = [max(0, min(4095, v - idx * 120)) for v in vals]
        store = ModbusSlaveContext(
            ir=ModbusSequentialDataBlock(1, vals),
            hr=ModbusSequentialDataBlock(1, vals),
        )
        slaves[sid] = store
    return ModbusServerContext(slaves=slaves, single=False)


async def update_loop(
    context: ModbusServerContext,
    slave_ids: list[int],
    mode: str,
    static_adcs: list[int],
    range_m: float,
    update_sec: float,
    stop_event: asyncio.Event,
) -> None:
    start = time.monotonic()
    tick = 0
    while not stop_event.is_set():
        elapsed = time.monotonic() - start
        for s_idx, sid in enumerate(slave_ids):
            if mode == "static":
                values = list(static_adcs)
            else:
                values = []
                for ch in range(4):
                    phase = ch * 1.3 + s_idx * 0.9
                    ma = 10.5 + 5.0 * math.sin((2.0 * math.pi * elapsed / (120.0 + ch * 30.0)) + phase)
                    values.append(ma_to_adc(ma))
            # FC 4 = input registers, starting at address 0
            context[sid].setValues(4, 0, values)

            if tick % 5 == 0:
                parts = []
                for ch, adc in enumerate(values):
                    ma = adc_to_ma(adc)
                    lvl_m = max(0.0, ((ma - 4.0) / 16.0) * range_m)
                    parts.append(f"AI{ch}={adc:4d} ({ma:5.2f}mA ≈ {lvl_m:.2f}m)")
                logger.info("Slave %d | %s", sid, " | ".join(parts))

        tick += 1
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=max(0.2, update_sec))
        except asyncio.TimeoutError:
            pass


async def async_main() -> None:
    args = parse_args()
    slave_ids = [int(x.strip()) for x in str(args.slave_id).split(",") if x.strip()]
    ma_values = [float(x.strip()) for x in str(args.ma).split(",") if x.strip()]
    while len(ma_values) < 4:
        ma_values.append(4.0)
    static_adcs = [ma_to_adc(v) for v in ma_values[:4]]

    context = build_context(slave_ids, static_adcs)
    stop_event = asyncio.Event()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    logger.info(
        "啟動 Modbus TCP 模擬器：%s:%d | 站號=%s | 模式=%s",
        args.host,
        args.port,
        slave_ids,
        args.mode,
    )
    updater = asyncio.create_task(
        update_loop(
            context=context,
            slave_ids=slave_ids,
            mode=args.mode,
            static_adcs=static_adcs,
            range_m=args.range_m,
            update_sec=args.update_sec,
            stop_event=stop_event,
        )
    )
    try:
        await StartAsyncTcpServer(context=context, address=(args.host, args.port))
    finally:
        stop_event.set()
        updater.cancel()
        try:
            await updater
        except asyncio.CancelledError:
            pass


if __name__ == "__main__":
    try:
        asyncio.run(async_main())
    except KeyboardInterrupt:
        logger.info("模擬器已停止")
