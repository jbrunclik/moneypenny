"""One deploy and one heavy test run at a time on this machine (A1)."""

import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from scripts.shipping import locks
from tests.unit.shipping.fake_host import REPO_ROOT

_HOLD = """
import sys, time
from scripts.shipping.locks import MachineLock
with MachineLock("deploy", what="a deploy"):
    print("held", flush=True)
    time.sleep(60)
"""


@pytest.fixture(autouse=True)
def state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("SHIP_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.delenv(locks.HELD_ENV, raising=False)
    return tmp_path / "state"


def _holder() -> subprocess.Popen[str]:
    process = subprocess.Popen(
        [sys.executable, "-c", _HOLD], cwd=REPO_ROOT, stdout=subprocess.PIPE, text=True
    )
    assert process.stdout is not None
    assert process.stdout.readline() == "held\n"
    return process


def test_a_second_run_waits_and_says_who_holds_it() -> None:
    process = _holder()
    waits: list[str] = []
    try:
        with (
            pytest.raises(locks.LockBusyError, match=str(process.pid)),
            locks.MachineLock("deploy", what="mine", wait_s=0.2, notify=waits.append),
        ):
            pass
    finally:
        process.kill()
        process.wait()
    assert len(waits) == 1  # said once, not on every try
    assert "a deploy" in waits[0]
    assert str(process.pid) in waits[0]


def test_a_lock_left_by_a_dead_process_does_not_block() -> None:
    process = _holder()
    process.send_signal(signal.SIGKILL)  # no cleanup runs
    process.wait()
    started = time.monotonic()
    with locks.MachineLock("deploy", what="mine", wait_s=5):
        assert time.monotonic() - started < 1


def test_a_plain_lock_file_would_stay_stale(state: Path) -> None:
    """Why the lock is the kernel's: the killed holder's file is still there."""
    process = _holder()
    process.kill()
    process.wait()
    assert (state / "locks" / "deploy.lock").read_text() != ""


def test_locks_with_different_names_do_not_meet() -> None:
    with locks.MachineLock("deploy", what="a"), locks.MachineLock("heavy", what="b", wait_s=0):
        pass


def test_a_child_of_the_holder_does_not_wait_for_itself() -> None:
    with locks.MachineLock("heavy", what="ship") as held:
        environment = {**os.environ, **held.environment()}
        done = subprocess.run(
            [sys.executable, "scripts/heavy_lock.py", "tests", "--", "true"],
            cwd=REPO_ROOT,
            env=environment,
            timeout=20,
        )
    assert done.returncode == 0


def test_heavy_lock_passes_on_the_exit_code() -> None:
    done = subprocess.run(
        [sys.executable, "scripts/heavy_lock.py", "tests", "--", "sh", "-c", "exit 7"],
        cwd=REPO_ROOT,
    )
    assert done.returncode == 7


def test_two_threads_never_hold_it_together() -> None:
    inside: list[int] = []
    most: list[int] = []

    def work() -> None:
        with locks.MachineLock("heavy", what="x", wait_s=10, notify=lambda _: None):
            inside.append(1)
            most.append(len(inside))
            time.sleep(0.05)  # hold it long enough to overlap
            inside.pop()

    threads = [threading.Thread(target=work) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == [1, 1, 1, 1]
