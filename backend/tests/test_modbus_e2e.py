from __future__ import annotations

import asyncio
import socket

import pytest
from pymodbus.datastore import (
    ModbusSequentialDataBlock,
    ModbusServerContext,
    ModbusSlaveContext,
)
from pymodbus.server import StartAsyncTcpServer

from app.drivers.modbus_driver import ModbusDriver


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.mark.asyncio
async def test_modbus_driver_reads_multiple_slaves_and_handles_offline() -> None:
    port = _pick_free_port()
    # pymodbus 3.8.6 ModbusSlaveContext offsets addresses by +1 internally,
    # so starting the datablock at 1 maps wire address 0x0000 to index 0.
    slave1 = ModbusSlaveContext(
        ir=ModbusSequentialDataBlock(1, [2048, 1200, 3000, 819]),
    )
    slave2 = ModbusSlaveContext(
        ir=ModbusSequentialDataBlock(1, [1600, 2500, 1000, 4095]),
    )
    context = ModbusServerContext(slaves={1: slave1, 2: slave2}, single=False)

    server_task = asyncio.create_task(
        StartAsyncTcpServer(context=context, address=("127.0.0.1", port))
    )
    await asyncio.sleep(0.3)

    driver = ModbusDriver(host="127.0.0.1", port=port, timeout_sec=1.5)
    try:
        data = await driver.read_slaves([1, 2])
        assert data[1] == [2048, 1200, 3000, 819]
        assert data[2] == [1600, 2500, 1000, 4095]

        test_res = await driver.test_connection("127.0.0.1", port, 1.5, 1)
        assert test_res["ok"] is True
        assert test_res["channels"][0]["raw_adc"] == 2048
        assert test_res["channels"][0]["current_ma"] == pytest.approx(10.0, abs=0.02)

        # Offline port returns ok=False and None on read_slaves
        offline_port = _pick_free_port()
        await driver.configure("127.0.0.1", offline_port, 0.8)
        offline_data = await driver.read_slaves([1])
        assert offline_data[1] is None
    finally:
        await driver.close()
        server_task.cancel()
        try:
            await server_task
        except asyncio.CancelledError:
            pass
