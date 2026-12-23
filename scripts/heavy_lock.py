#!/usr/bin/env python3
"""Run a heavy test command alone on this machine (A1): the make test targets use it.

Several sessions running full suites at once pushed the load to 200 and failed
timing-sensitive tests that had nothing wrong. A second run waits and says who
it is waiting for. Exits with the command's own code.

    python scripts/heavy_lock.py "backend tests" -- pytest tests/
"""

import os
import signal
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from scripts.shipping.locks import LockBusyError, MachineLock


def main(argv: list[str]) -> int:
    if len(argv) < 3 or argv[1] != "--":
        print(__doc__, file=sys.stderr)
        return 2
    try:
        with MachineLock("heavy", what=argv[0], notify=_say) as lock:
            process = subprocess.Popen(argv[2:], env={**os.environ, **lock.environment()})
            # Ctrl+C reaches the child too (same terminal); a plain kill does not
            signal.signal(signal.SIGTERM, lambda *_: process.terminate())
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            code = process.wait()
    except LockBusyError as e:
        _say(str(e))
        return 75
    return code if code >= 0 else 128 - code


def _say(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
