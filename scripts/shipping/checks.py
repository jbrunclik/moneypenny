"""Run the checks a tree needs, once per tree, with real exit codes.

Every check's output goes to a log and its exit code decides; nothing is piped.
A result belongs to the git tree it ran on: a resumed release skips what
already passed on the same tree and nothing else.
"""

import contextlib
import hashlib
import json
import os
import shutil
import signal
import socket
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NoReturn

from scripts.shipping import store
from scripts.shipping.locks import MachineLock
from scripts.shipping.repo import StopRelease

MAX_RERUNS = 3
_STOP_SECONDS = 20
_RERUN_LOG = "reruns.jsonl"
_FIRST_PORT, _LAST_PORT = 8031, 8060
_VISUAL_WORKERS = "4"  # 6 made 8 of 202 screenshots pass only on a retry (Dec 23 2026)

_PYTEST = [".venv/bin/python", "-m", "pytest", "-q", "-n0"]
_COMMANDS: dict[str, list[str]] = {
    "docs": [*_PYTEST, "tests/unit/test_docs_links.py", "tests/unit/test_readme.py"],
    "announcements": [*_PYTEST, "tests/unit/test_announcements.py"],
    "lint": ["make", "lint"],
    "backend": ["make", "test"],
    "frontend-unit": ["npm", "--prefix", "web", "test"],
    "build": ["make", "build"],
    "visual": ["scripts/visual_linux.sh", f"--workers={_VISUAL_WORKERS}"],
}
_HEAVY = {"backend", "e2e", "visual"}
_NEEDS_BUILD = {"e2e", "visual"}


@dataclass(frozen=True)
class FailedTest:
    file: str  # as Playwright reports it, relative to web/tests
    line: int
    title: str
    project: str
    screenshot: bool

    @property
    def name(self) -> str:
        return f"{self.file} > {self.title} [{self.project}]"


@dataclass
class Outcome:
    results: dict[str, str] = field(default_factory=dict)  # check -> what happened
    needs: list[str] = field(default_factory=list)


def polite(argv: list[str]) -> list[str]:
    """Low priority, and the Mac stays awake: a sleep mid-suite fails dozens of tests."""
    prefix = ["nice", "-n", "10"]
    if shutil.which("caffeinate"):
        prefix += ["caffeinate", "-i"]
    return [*prefix, *argv]


def _groups(root: int) -> set[int]:
    """The process groups of a process and all its descendants: Playwright gives
    its web server one of its own."""
    listed = subprocess.run(
        ["ps", "-axo", "pid=,ppid=,pgid="], capture_output=True, text=True, check=False
    ).stdout
    rows = [tuple(map(int, line.split())) for line in listed.splitlines()]
    family, grew = {root}, True
    while grew:
        children = {pid for pid, parent, _ in rows if parent in family}
        grew = not children <= family
        family |= children
    return {root, *(group for pid, _, group in rows if pid in family)} - {os.getpgrp()}


def _alive(group: int) -> bool:
    try:
        os.killpg(group, 0)
    except ProcessLookupError, PermissionError:  # gone, or only a zombie is left (macOS)
        return False
    return True


def _stop_group(process: subprocess.Popen[bytes]) -> None:
    """Stop a check with everything it started, whatever ignores the polite request."""
    groups = _groups(process.pid)
    for sent in (signal.SIGTERM, signal.SIGKILL):
        for group in groups:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(group, sent)
        deadline = time.monotonic() + _STOP_SECONDS
        while time.monotonic() < deadline:
            process.poll()  # reaps the leader
            if not any(_alive(group) for group in groups):
                return
            time.sleep(0.1)


def free_port() -> int:
    for port in range(_FIRST_PORT, _LAST_PORT + 1):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) != 0:
                return port
    raise StopRelease(f"No free port for a test server in {_FIRST_PORT}-{_LAST_PORT}.")


def read_report(path: Path) -> tuple[list[FailedTest], list[FailedTest]] | None:
    """(failed, passed only on a retry) from Playwright's JSON report; None if unusable."""
    try:
        report = json.loads(path.read_text())
    except OSError, ValueError:
        return None
    if report.get("errors"):  # the run itself broke: a server, a config, a crash
        return None
    failed: list[FailedTest] = []
    flaky: list[FailedTest] = []
    _collect(report.get("suites", []), failed, flaky)
    return failed, flaky


def _collect(
    suites: list[dict[str, Any]], failed: list[FailedTest], flaky: list[FailedTest]
) -> None:
    for suite in suites:
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                if test["status"] in {"unexpected", "flaky"}:
                    messages = json.dumps(test.get("results", []))
                    entry = FailedTest(
                        file=spec["file"],
                        line=spec["line"],
                        title=spec["title"],
                        project=test["projectName"],
                        screenshot="toHaveScreenshot" in messages,
                    )
                    (failed if test["status"] == "unexpected" else flaky).append(entry)
        _collect(suite.get("suites", []), failed, flaky)


class Runner:
    def __init__(
        self,
        root: Path,
        tree: str,
        files: list[str],
        say: Callable[[str], None] = print,
        verify: Callable[[], None] = lambda: None,
    ) -> None:
        """`verify` stops the release when the files are no longer the tree's."""
        self.verify = verify
        self.root, self.tree, self.files, self.say = root, tree, files, say
        self.record = store.Record("results", tree)
        self.logs = store.folder("logs", f"{tree[:16]}/{datetime.now(UTC):%Y%m%dT%H%M%S}")
        self.outcome = Outcome()

    def passed(self, name: str) -> bool:
        return bool(self.record.data.get(name, {}).get("passed"))

    def pending(self, names: list[str]) -> list[str]:
        todo = [n for n in names if not self.passed(n)]
        # static/assets isn't part of the tree: a browser suite needs a fresh build
        if _NEEDS_BUILD & set(todo) and "build" in names and "build" not in todo:
            todo.insert(0, "build")
        return todo

    def run(self, names: list[str]) -> Outcome:
        """Every named check, stopping at the first that fails."""
        todo = self.pending(names)
        for name in names:
            if name not in todo:
                self.outcome.results[name] = "passed earlier on this tree"
        for name in todo:
            self.say(f"  {name} ...")
            started = time.monotonic()
            if name in _HEAVY:
                with MachineLock("heavy", what=f"{name} checks of a release", notify=self.say) as m:
                    note = self._check(name, m.environment())
            else:
                note = self._check(name, {})
            self.verify()  # a result counts only for the files it ran on
            took = f"{time.monotonic() - started:.0f} s"
            self.outcome.results[name] = f"passed in {took}{note}"
            self.record.set(name, {"passed": True, "at": store.now(), "note": note})
            self.say(f"  {name} passed in {took}{note}")
        return self.outcome

    def _check(self, name: str, env: dict[str, str]) -> str:
        if name in _NEEDS_BUILD:
            bundle = self._bundle()
            note = self._e2e(env) if name == "e2e" else self._visual(env)
            if self._bundle() != bundle:
                self._stop(name, 1, "Something rebuilt static/assets during the run.")
            return note
        code = self.execute(_COMMANDS[name], self.logs / f"{name}.log", env)
        if code != 0:
            self._stop(name, code)
        return ""

    def execute(self, argv: list[str], log: Path, env: dict[str, str], cwd: str = ".") -> int:
        with log.open("w") as output:
            process = subprocess.Popen(
                polite(argv),
                cwd=self.root / cwd,
                env={**os.environ, **env},
                stdout=output,
                stderr=subprocess.STDOUT,
                start_new_session=True,  # its own group, to stop all of it at once
            )
            try:
                return process.wait()
            except BaseException:  # stopped: no suite may go on without its lock
                _stop_group(process)
                raise

    def _stop(self, name: str, code: int, why: str = "") -> NoReturn:
        log = self.logs / f"{name}.log"
        tail = "\n".join(log.read_text(errors="replace").splitlines()[-25:])
        self.outcome.results[name] = f"FAILED (exit {code})"
        raise StopRelease(f"{name} failed (exit {code}). {why}\nLog: {log}\n{tail}")

    def _bundle(self) -> str:
        """The built frontend: another `make build` in this checkout would swap it mid-run."""
        digest = hashlib.sha256()
        assets = self.root / "static" / "assets"
        for path in sorted(p for p in assets.rglob("*") if p.is_file()):
            stat = path.stat()
            digest.update(f"{path}:{stat.st_size}:{stat.st_mtime_ns}".encode())
        return digest.hexdigest()

    def _playwright(self, name: str, extra: list[str], env: dict[str, str]) -> tuple[int, Path]:
        report = self.logs / f"{name}.json"
        report.unlink(missing_ok=True)
        argv = ["npx", "playwright", "test", *extra, "--reporter=list,json"]
        argv += ["--trace=retain-on-failure", f"--output={self.logs / f'{name}-traces'}"]
        env = {**env, "E2E_PORT": str(free_port()), "PLAYWRIGHT_JSON_OUTPUT_FILE": str(report)}
        return self.execute(argv, self.logs / f"{name}.log", env, cwd="web"), report

    def _e2e(self, env: dict[str, str]) -> str:
        code, path = self._playwright("e2e", ["tests/e2e"], env)
        if code == 0:
            return ""
        report = read_report(path)
        if report is None or not report[0]:
            self._stop("e2e", code, "The run broke; no usable report.")
        failed = report[0]
        refusal = self.rerun_refusal(failed)
        if refusal:
            self._stop("e2e", code, refusal)
        self.say(f"  {len(failed)} E2E failures, traces saved in {self.logs}; rerunning them once")
        for i, test in enumerate(failed):
            where = f"tests/{test.file}:{test.line}"
            again, _ = self._playwright(
                f"e2e-rerun-{i + 1}", [where, f"--project={test.project}"], env
            )
            if again != 0:
                self._stop("e2e", code, f"Failed twice: {test.name}")
        self.note_reruns(failed)
        return "; passed only when rerun: " + ", ".join(t.name for t in failed)

    def rerun_refusal(self, failed: list[FailedTest]) -> str:
        """Why these failures don't get a second try, or ''."""
        touched = [t.name for t in failed if f"web/tests/{t.file}" in self.files]
        if touched:
            return f"This change edits the failing test, so no rerun: {', '.join(touched)}"
        if len(failed) > MAX_RERUNS:
            return f"{len(failed)} tests failed; more than {MAX_RERUNS} is not a flake."
        return ""

    def note_reruns(self, tests: list[FailedTest]) -> None:
        earlier = store.entries(_RERUN_LOG)
        for test in tests:
            before = {
                e["at"][:10] for e in earlier if e["test"] == test.name and e["tree"] != self.tree
            }
            if before:
                self.outcome.needs.append(
                    f"Flaky again (also {', '.join(sorted(before))}): add a TODO or quarantine "
                    f"entry for {test.name}"
                )
            store.append(_RERUN_LOG, {"test": test.name, "tree": self.tree, "at": store.now()})

    def _visual(self, env: dict[str, str]) -> str:
        report = self.root / "web" / "e2e-results.json"
        report.unlink(missing_ok=True)
        env = {**env, "E2E_PORT": str(free_port())}
        code = self.execute(_COMMANDS["visual"], self.logs / "visual.log", env)
        parsed = read_report(report)
        if code != 0 or parsed is None:
            self._stop("visual", code or 1, _why_visual_failed(parsed))
        self.note_reruns(parsed[1])
        return f"; {len(parsed[1])} passed only on a retry" if parsed[1] else ""


def _why_visual_failed(parsed: tuple[list[FailedTest], list[FailedTest]] | None) -> str:
    differing = [t.name for t in parsed[0] if t.screenshot] if parsed else []
    if not differing:
        return "Is Docker running?"
    return (
        f"Screenshots differ from the Linux baselines: {', '.join(differing)}. A bug? Fix it. "
        "Intended? /regen-baselines, look at the changed pictures, add them to the file list "
        "and ship again."
    )
