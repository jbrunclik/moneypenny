"""Reruns of failed browser tests, and what counts as a usable run."""

import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

from scripts.shipping import checks, locks, store
from scripts.shipping.repo import StopRelease

# Plays one line of plan.txt per call: "<exit code> <report file or ->"
_NPX = """#!/bin/sh
echo "$@" >> "$PLAY/calls"
line=$(sed -n "$(wc -l < "$PLAY/calls" | tr -d ' ')p" "$PLAY/plan.txt")
report=${line#* }
[ "$report" = - ] || cp "$PLAY/$report" "$PLAYWRIGHT_JSON_OUTPUT_FILE"
[ ! -e "$PLAY/rebuild" ] || echo new > ../static/assets/app.js
exit ${line%% *}
"""


def _report(*tests: tuple[str, str], message: str = "timeout") -> str:
    specs = [
        {
            "title": title,
            "file": "e2e/chat.spec.ts",
            "line": 10 + i,
            "tests": [
                {
                    "projectName": "chromium",
                    "status": status,
                    "results": [{"errors": [{"message": message}]}],
                }
            ],
        }
        for i, (title, status) in enumerate(tests)
    ]
    return json.dumps({"errors": [], "suites": [{"specs": [], "suites": [{"specs": specs}]}]})


class Play:
    def __init__(self, root: Path) -> None:
        self.root, self.folder = root, root / "play"

    def plan(self, *lines: str) -> None:
        (self.folder / "plan.txt").write_text("\n".join(lines) + "\n")
        (self.folder / "calls").unlink(missing_ok=True)

    def report(self, name: str, text: str) -> None:
        (self.folder / name).write_text(text)

    def calls(self) -> list[str]:
        return (self.folder / "calls").read_text().splitlines()

    def runner(self, tree: str = "tree1", files: tuple[str, ...] = ()) -> checks.Runner:
        return checks.Runner(self.root, tree, list(files), lambda _: None)


@pytest.fixture
def play(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Play:
    for folder in ("play", "bin", "web", "static/assets", "scripts"):
        (tmp_path / folder).mkdir(parents=True)
    (tmp_path / "static/assets/app.js").write_text("old")
    stub = tmp_path / "bin" / "npx"
    stub.write_text(_NPX)
    stub.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin")
    monkeypatch.setenv("PLAY", str(tmp_path / "play"))
    monkeypatch.setenv("SHIP_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.delenv(locks.HELD_ENV, raising=False)
    return Play(tmp_path)


def test_a_failure_that_passes_alone_goes_on_and_is_named(play: Play) -> None:
    play.report("one", _report(("sends", "unexpected"), ("opens", "expected")))
    play.plan("1 one", "0 -")
    outcome = play.runner().run(["e2e"])
    assert "passed only when rerun: e2e/chat.spec.ts > sends [chromium]" in outcome.results["e2e"]
    assert len(play.calls()) == 2
    assert "tests/e2e/chat.spec.ts:10 --project=chromium" in play.calls()[1]
    assert "--trace=retain-on-failure" in play.calls()[0]
    assert outcome.needs == []


def test_a_test_that_fails_twice_stops(play: Play) -> None:
    play.report("one", _report(("sends", "unexpected")))
    play.plan("1 one", "1 one")
    with pytest.raises(StopRelease, match="Failed twice"):
        play.runner().run(["e2e"])
    assert not play.runner().passed("e2e")


def test_more_than_three_failures_are_not_rerun(play: Play) -> None:
    play.report("many", _report(*((f"t{i}", "unexpected") for i in range(4))))
    play.plan("1 many")
    with pytest.raises(StopRelease, match="not a flake"):
        play.runner().run(["e2e"])
    assert len(play.calls()) == 1


def test_without_the_rerun_limits_both_would_pass(
    play: Play, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(checks.Runner, "rerun_refusal", lambda *_: "")
    play.report("many", _report(*((f"t{i}", "unexpected") for i in range(4))))
    play.plan("1 many", *["0 -"] * 4)
    play.runner(files=("web/tests/e2e/chat.spec.ts",)).run(["e2e"])
    assert play.runner().passed("e2e")


def test_a_failing_test_the_change_edits_is_not_rerun(play: Play) -> None:
    play.report("one", _report(("sends", "unexpected")))
    play.plan("1 one")
    with pytest.raises(StopRelease, match="edits the failing test"):
        play.runner(files=("web/tests/e2e/chat.spec.ts",)).run(["e2e"])
    assert len(play.calls()) == 1


@pytest.mark.parametrize("report", ["-", "broken", "empty"])
def test_a_run_without_a_usable_report_stops(play: Play, report: str) -> None:
    play.report("broken", '{"errors": [{"message": "server did not start"}], "suites": []}')
    play.report("empty", '{"errors": [], "suites": []}')
    play.plan(f"1 {report}")
    with pytest.raises(StopRelease, match="no usable report"):
        play.runner().run(["e2e"])


def test_the_same_flake_in_a_second_release_needs_a_todo(play: Play) -> None:
    play.report("one", _report(("sends", "unexpected")))
    play.plan("1 one", "0 -")
    play.runner("tree1").run(["e2e"])
    play.plan("1 one", "0 -")
    outcome = play.runner("tree2").run(["e2e"])
    assert "quarantine" in outcome.needs[0]
    assert len(store.entries("reruns.jsonl")) == 2


def test_a_rebuild_during_the_run_spoils_it(play: Play) -> None:
    (play.folder / "rebuild").touch()
    play.plan("0 -")
    with pytest.raises(StopRelease, match="rebuilt"):
        play.runner().run(["e2e"])


def _visual(play: Play, code: int, report: str) -> None:
    play.report("visual.json", report)
    script = play.root / "scripts" / "visual_linux.sh"
    script.write_text(f'#!/bin/sh\ncp "$PLAY/visual.json" web/e2e-results.json\nexit {code}\n')
    script.chmod(0o755)


_STUBBORN = """
import os, signal, subprocess, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
if len(sys.argv) == 2:  # like Playwright's web server: a group of its own
    subprocess.Popen([sys.executable, sys.argv[0], sys.argv[1], "x"], start_new_session=True)
open(sys.argv[1], "a").write(f"{os.getpid()}\\n")
time.sleep(60)  # until it is killed
"""


def test_stopping_a_check_leaves_nothing_running(
    play: Play, monkeypatch: pytest.MonkeyPatch
) -> None:
    script, pids = play.root / "stubborn.py", play.root / "pids"
    script.write_text(_STUBBORN)
    process = subprocess.Popen(
        ["sh", "-c", f"{sys.executable} {script} {pids} & wait"], start_new_session=True
    )
    deadline = time.monotonic() + 20
    while not (pids.exists() and len(pids.read_text().split()) == 2):
        assert time.monotonic() < deadline
        time.sleep(0.05)  # until both have started
    monkeypatch.setattr(checks, "_STOP_SECONDS", 1)
    checks._stop_group(process)
    for pid in pids.read_text().split():
        state = subprocess.run(["ps", "-o", "stat=", "-p", pid], capture_output=True, text=True)
        assert state.stdout.strip() in {"", "Z"}, "still running"


def test_differing_screenshots_stop_without_a_rerun(play: Play) -> None:
    _visual(play, 1, _report(("home", "unexpected"), message="toHaveScreenshot failed"))
    with pytest.raises(StopRelease, match=r"home \[chromium\].*regen-baselines"):
        play.runner().run(["visual"])


def test_a_screenshot_passing_on_a_retry_is_counted(play: Play) -> None:
    _visual(play, 0, _report(("home", "flaky")))
    assert "1 passed only on a retry" in play.runner().run(["visual"]).results["visual"]


def test_a_resumed_browser_suite_builds_again(play: Play) -> None:
    """The built assets are not in the tree, so an earlier build may be another tree's."""
    store.Record("results", "tree1").set("build", {"passed": True})
    assert play.runner().pending(["build", "e2e"]) == ["build", "e2e"]
    store.Record("results", "tree1").set("e2e", {"passed": True})
    assert play.runner().pending(["build", "e2e"]) == []
