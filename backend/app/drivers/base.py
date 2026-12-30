from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Optional


class BaseDriver(ABC):
    @abstractmethod
    async def read_slaves(self, slave_ids: list[int]) -> dict[int, Optional[list[int]]]:
        """Read 4 input registers (AI0-AI3, 0-4095) per slave ID.

        Returns mapping slave_id -> list of 4 ints, or None if the slave failed/timed out.
        """

    @abstractmethod
    async def close(self) -> None:
        """Cleanly close any underlying connection resources."""
