from __future__ import annotations

import asyncio
import logging
from typing import Optional

from pymodbus.client import AsyncModbusTcpClient

from .base import BaseDriver

logger = logging.getLogger(__name__)


class ModbusDriver(BaseDriver):
    """Single-connection Modbus TCP driver tailored for LORA-ETH (1 client max)."""

    def __init__(
        self,
        host: str = "192.168.100.50",
        port: int = 506,
        timeout_sec: float = 3.0,
    ) -> None:
        self._host = host
        self._port = int(port)
        self._timeout_sec = float(timeout_sec)
        self._client: Optional[AsyncModbusTcpClient] = None
        self._lock = asyncio.Lock()

    async def configure(self, host: str, port: int, timeout_sec: float) -> None:
        async with self._lock:
            changed = (
                host != self._host
                or int(port) != self._port
                or float(timeout_sec) != self._timeout_sec
            )
            self._host = host
            self._port = int(port)
            self._timeout_sec = float(timeout_sec)
            if changed and self._client is not None:
                self._close_unlocked()

    def _close_unlocked(self) -> None:
        if self._client is not None:
            try:
                self._client.close()
            except Exception as exc:
                logger.debug("Error closing Modbus client: %s", exc)
            self._client = None

    async def _ensure_connected_unlocked(self) -> bool:
        if self._client is not None and self._client.connected:
            return True
        self._close_unlocked()
        client = AsyncModbusTcpClient(
            host=self._host,
            port=self._port,
            timeout=self._timeout_sec,
            retries=1,
        )
        try:
            connected = await asyncio.wait_for(
                client.connect(), timeout=self._timeout_sec + 1.0
            )
        except Exception as exc:
            logger.warning("Modbus TCP connect failed (%s:%s): %s", self._host, self._port, exc)
            try:
                client.close()
            except Exception:
                pass
            return False

        if not connected or not client.connected:
            logger.warning("Modbus TCP unable to connect to %s:%s", self._host, self._port)
            try:
                client.close()
            except Exception:
                pass
            return False

        self._client = client
        return True

    async def read_slaves(self, slave_ids: list[int]) -> dict[int, Optional[list[int]]]:
        unique_ids = sorted({int(sid) for sid in slave_ids})
        results: dict[int, Optional[list[int]]] = {sid: None for sid in unique_ids}
        if not unique_ids:
            return results

        async with self._lock:
            for sid in unique_ids:
                if not await self._ensure_connected_unlocked():
                    results[sid] = None
                    continue
                assert self._client is not None
                try:
                    response = await asyncio.wait_for(
                        self._client.read_input_registers(address=0, count=4, slave=sid),
                        timeout=self._timeout_sec + 1.0,
                    )
                    if response is None or response.isError():
                        logger.warning("Modbus read error for slave %s: %s", sid, response)
                        results[sid] = None
                        self._close_unlocked()
                        continue
                    regs = list(response.registers[:4])
                    if len(regs) < 4:
                        logger.warning("Modbus slave %s returned short response: %s", sid, regs)
                        results[sid] = None
                        continue
                    results[sid] = [max(0, min(4095, int(v))) for v in regs]
                except Exception as exc:
                    logger.warning("Modbus read exception for slave %s: %s", sid, exc)
                    results[sid] = None
                    self._close_unlocked()

        return results

    async def test_connection(
        self, host: str, port: int, timeout_sec: float, slave_id: int
    ) -> dict:
        """One-shot diagnostic read.

        If targeting the currently active Gateway, temporarily reuses the locked
        connection to avoid hitting LORA-ETH's 1-client limit.
        """
        async with self._lock:
            same_target = (host == self._host and int(port) == self._port)
            if same_target and self._client is not None:
                self._close_unlocked()

            client = AsyncModbusTcpClient(
                host=host,
                port=int(port),
                timeout=float(timeout_sec),
                retries=0,
            )
            try:
                connected = await asyncio.wait_for(
                    client.connect(), timeout=float(timeout_sec) + 1.0
                )
                if not connected or not client.connected:
                    return {
                        "ok": False,
                        "error": f"無法連線至 {host}:{port}",
                        "channels": None,
                    }
                response = await asyncio.wait_for(
                    client.read_input_registers(address=0, count=4, slave=int(slave_id)),
                    timeout=float(timeout_sec) + 1.0,
                )
                if response is None or response.isError():
                    return {
                        "ok": False,
                        "error": f"Modbus 讀取站號 {slave_id} 失敗：{response}",
                        "channels": None,
                    }
                regs = [max(0, min(4095, int(v))) for v in response.registers[:4]]
                channels = [
                    {
                        "channel": idx,
                        "raw_adc": val,
                        "current_ma": round((val / 4095.0) * 20.0, 3),
                    }
                    for idx, val in enumerate(regs)
                ]
                return {
                    "ok": True,
                    "error": None,
                    "host": host,
                    "port": int(port),
                    "slave_id": int(slave_id),
                    "channels": channels,
                }
            except asyncio.TimeoutError:
                return {
                    "ok": False,
                    "error": f"連線或讀取逾時（{timeout_sec} 秒）",
                    "channels": None,
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "error": str(exc),
                    "channels": None,
                }
            finally:
                try:
                    client.close()
                except Exception:
                    pass

    async def close(self) -> None:
        async with self._lock:
            self._close_unlocked()
