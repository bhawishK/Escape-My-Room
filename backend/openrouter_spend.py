"""A spending limit for the paid OpenRouter calls a hazard makes (#313).

Each call reserves its estimate before it is sent and is settled at the cost OpenRouter reports,
in a file that outlasts a restart. A call that would pass the limit
(ESCAPE_ROOM_OPENROUTER_BUDGET_USD, $1 unless set, as on the server's key) is refused (the "quota"
failure) instead of sent. It counts only these calls, and a call may cost more than its estimate:
the key's own credit limit on OpenRouter is the hard stop.
"""

import json
import logging
import os
import threading
from pathlib import Path
from typing import Any, cast

from backend.furniture_generation import GenerationError

DEFAULT_LIMIT = 1.0
LOG = logging.getLogger(__name__)
_SHARED: dict[Path, "Spending"] = {}
_SHARED_LOCK = threading.Lock()


class Spending:
    def __init__(self, path: Path | None = None, limit: float | None = None) -> None:
        self.path = path
        self.limit = limit
        self.lock = threading.Lock()
        self.entries: list[dict[str, Any]] = []
        if path is not None and path.is_file():
            # An unreadable record must not read as nothing spent.
            self.entries = cast(list[dict[str, Any]], json.loads(path.read_text(encoding="utf-8")))

    @classmethod
    def from_environment(cls) -> "Spending":
        """The server's one record: pictures and videos share it, or each would write over the
        other's calls (seen live: the sofa's video went missing)."""
        limit = os.environ.get("ESCAPE_ROOM_OPENROUTER_BUDGET_USD")
        repository = Path(__file__).resolve().parents[1]
        data = Path(os.environ.get("ESCAPE_ROOM_DATA_DIR") or repository / "data")
        path = (data / "openrouter-spend.json").resolve()
        with _SHARED_LOCK:
            if path not in _SHARED:
                _SHARED[path] = cls(path, float(limit) if limit else DEFAULT_LIMIT)
            return _SHARED[path]

    @property
    def spent(self) -> float:
        return sum(float(entry["usd"]) for entry in self.entries)

    def reserve(self, what: str, estimate: float) -> int:
        """Count the call's estimate before it is sent, or refuse it. Returns its number."""
        with self.lock:
            if self.limit is not None and self.spent + estimate > self.limit:
                raise GenerationError(
                    "quota",
                    f"The spending limit of ${self.limit:.2f} for making hazards is reached "
                    f"(${self.spent:.2f} spent).",
                )
            self.entries.append({"what": what, "usd": estimate})
            self._write()
            return len(self.entries) - 1

    def settle(self, number: int, cost: float | None) -> None:
        """What the call cost; the estimate stands if OpenRouter didn't say."""
        if cost is None:
            return
        with self.lock:
            self.entries[number]["usd"] = cost
            self._write()
        LOG.info("OpenRouter %s: $%.4f", self.entries[number]["what"], cost)

    def _write(self) -> None:
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        new = self.path.with_name(self.path.name + ".new")
        new.write_text(json.dumps(self.entries), encoding="utf-8")
        new.replace(self.path)
