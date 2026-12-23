#!/usr/bin/env python3
"""The one way to release: check, commit, push, deploy, verify (docs/releasing.md).

    scripts/ship.py -F message.txt src/a.py tests/unit/test_a.py    release these files
    scripts/ship.py --dry-run -m "fix(x): y" src/a.py               show the plan only
    scripts/ship.py                                                 release the branch's commits,
                                                                    or resume after a failure
    scripts/ship.py deploy <sha>                                    deploy a commit an earlier
                                                                    release checked and pushed
    scripts/ship.py ci <sha>                                        follow CI (run in background)
    scripts/ship.py cause <run> "<why>"                             a failed run's cause; prunes
                                                                    what is settled

Exit codes: 0 done, 1 stopped (the report says where), 3 done but something needs you.
"""

import argparse
import signal
import sys
from collections.abc import Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scripts.shipping.ci import CI  # noqa: E402 - needs the path above
from scripts.shipping.locks import LockBusyError  # noqa: E402
from scripts.shipping.release import Release, Request  # noqa: E402
from scripts.shipping.repo import STOP_SIGNALS, Repo, StopRelease  # noqa: E402


def say(text: str) -> None:
    print(text, flush=True)


def _release(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("files", nargs="*", help="every changed file to commit, one by one")
    parser.add_argument("-m", "--message", default="")
    parser.add_argument("-F", "--message-file", type=Path)
    parser.add_argument(
        "--commit", action="append", default=[], help="an unpushed commit that is yours"
    )
    parser.add_argument("--no-deploy", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    message = args.message_file.read_text() if args.message_file else args.message
    release = Release(
        ROOT, Request(args.files, message, args.commit, deploy=not args.no_deploy), say
    )
    if args.dry_run:
        say(release.preview())
        return 0
    return _finish(release, release.run)


def _on_signal(number: int, _: object) -> None:
    raise StopRelease(f"Stopped by {signal.Signals(number).name}.")


def _finish(release: Release, work: Callable[[], object]) -> int:
    """Do the work; whatever happens, end with the report."""
    stopped = ""
    for number in STOP_SIGNALS:  # stopping a background task sends TERM, closing a terminal HUP
        if signal.getsignal(number) is not signal.SIG_IGN:  # nohup ignores HUP
            signal.signal(number, _on_signal)
    try:
        work()
    except (StopRelease, LockBusyError) as e:
        stopped = str(e)
        release.report.needs.insert(0, f"The release stopped: {stopped.splitlines()[0]}")
    finally:  # an interrupt or a crash still says how far it got
        if stopped:
            say(f"\nSTOPPED: {stopped}")
        say(release.report.text())
    if stopped:
        return 1
    return 3 if release.report.needs else 0


def _ci(sha: str) -> int:
    ci = CI(Repo(ROOT), say=say)
    green, line = ci.watch(sha)
    say(f"CI: {line}")
    waiting = ci.prune()
    for item in waiting:
        say(f"Needs you: {item}")
    if not green:
        return 1
    return 3 if waiting else 0


def _cause(number: str, why: str) -> int:
    ci = CI(Repo(ROOT), say=say)
    ci.set_cause(number, why)
    for item in ci.prune():
        say(f"Needs you: {item}")
    return 0


def main(argv: list[str]) -> int:
    try:
        if argv[:1] == ["deploy"] and len(argv) == 2:
            release = Release(ROOT, Request([], ""), say)
            return _finish(release, lambda: release.deploy_only(argv[1]))
        if argv[:1] == ["ci"] and len(argv) == 2:
            return _ci(argv[1])
        if argv[:1] == ["cause"] and len(argv) == 3:
            return _cause(argv[1], argv[2])
        return _release(argv)
    except StopRelease as e:
        say(f"STOPPED: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
