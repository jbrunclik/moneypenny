"""Locks shared by every session and worktree on this machine.

The kernel holds the lock (flock) and drops it when the process ends, however
it ends, so a killed session never leaves one behind. The file's content only
says who has it.
"""

import fcntl
import json
import os
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from types import TracebackType
from typing import IO, Self

DEFAULT_WAIT_SECONDS = 90 * 60
POLL_SECONDS = 1.0
# Set for the holder's children, so a `make test` inside a release does not
# wait for the release that started it
HELD_ENV = "MONEYPENNY_LOCK_HELD"


class LockBusyError(Exception):
    pass


def state_dir() -> Path:
    """Where releases keep locks, results and evidence: outside every checkout."""
    configured = os.environ.get("SHIP_STATE_DIR")
    return Path(configured) if configured else Path.home() / ".local/state/moneypenny"


class MachineLock:
    def __init__(
        self,
        name: str,
        *,
        what: str,
        wait_s: float = DEFAULT_WAIT_SECONDS,
        notify: Callable[[str], None] = print,
    ) -> None:
        self.name, self.what, self.wait_s, self.notify = name, what, wait_s, notify
        self.path = state_dir() / "locks" / f"{name}.lock"
        self._file: IO[str] | None = None

    def holder(self) -> str:
        try:
            info = json.loads(self.path.read_text())
            return f"{info['what']} (PID {info['pid']}, {info['cwd']}, since {info['since']})"
        except OSError, ValueError, KeyError:
            return "another process"

    def environment(self) -> dict[str, str]:
        """For child processes: this lock is theirs too."""
        held = [name for name in os.environ.get(HELD_ENV, "").split(",") if name]
        return {HELD_ENV: ",".join([*held, f"{self.name}:{os.getpid()}"])}

    def _inherited(self) -> bool:
        """An ancestor holds it: named in the environment and still in the file."""
        for entry in os.environ.get(HELD_ENV, "").split(","):
            name, _, pid = entry.partition(":")
            if name == self.name and f"(PID {pid}," in self.holder():
                return True
        return False

    def __enter__(self) -> Self:
        if self._inherited():
            return self
        self.path.parent.mkdir(parents=True, exist_ok=True)
        file = self.path.open("a+")
        deadline = time.monotonic() + self.wait_s
        told = False
        while True:
            try:
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if not told:
                    self.notify(f"Waiting for the {self.name} lock: {self.holder()}")
                    told = True
                if time.monotonic() >= deadline:
                    file.close()
                    raise LockBusyError(
                        f"The {self.name} lock is still held by {self.holder()}"
                    ) from None
                time.sleep(min(POLL_SECONDS, max(self.wait_s, 0.01)))
        self._describe(file)
        self._file = file
        return self

    def _describe(self, file: IO[str]) -> None:
        file.truncate(0)
        since = datetime.now().astimezone().strftime("%H:%M:%S")
        json.dump({"what": self.what, "pid": os.getpid(), "cwd": os.getcwd(), "since": since}, file)
        file.flush()

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        if self._file is not None:
            self._file.close()  # closing drops the lock
            self._file = None
