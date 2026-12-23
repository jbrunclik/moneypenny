"""Following CI and pruning failed runs, against a fake `gh`."""

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from scripts.shipping.ci import CI
from scripts.shipping.repo import Repo, StopRelease
from tests.unit.shipping.fake_host import World, build_world, commit, push


class FakeGh(CI):
    """`gh` over a list of runs; `script` changes them between polls."""

    def __init__(self, repo: Repo) -> None:
        self.said: list[str] = []
        super().__init__(repo, say=self.said.append, poll_s=0, appear_s=0.2)
        self.all: list[dict[str, Any]] = []
        self.script: list[list[dict[str, Any]]] = []
        self.deleted: list[str] = []
        self.log_works = True

    def gh(self, *args: str) -> subprocess.CompletedProcess[str]:
        code, out = 0, ""
        if args[:2] == ("run", "list"):
            if self.script:
                self.all = self.script.pop(0)
            sha = args[args.index("--commit") + 1] if "--commit" in args else ""
            assert len(sha) in {0, 40}, "gh finds nothing for a short SHA"
            out = json.dumps([r for r in self.all if not sha or r["headSha"] == sha])
        elif args[:2] == ("run", "view"):
            out = "failed step" if self.log_works else ""
            code = 0 if self.log_works else 1
        elif args[0] == "api":
            out = json.dumps({"artifacts": [{"name": "e2e-test-results-1"}, {"name": "coverage"}]})
        elif args[:2] == ("run", "download"):
            assert "e2e-test-results-1" in args
            assert "coverage" not in args
            folder = Path(args[args.index("--dir") + 1])
            folder.mkdir(parents=True)
            (folder / "trace.zip").touch()
        elif args[:2] == ("run", "delete"):
            self.deleted.append(args[2])
        return subprocess.CompletedProcess(args, code, out, "")


def _run(
    number: int, sha: str, conclusion: str = "", status: str = "completed", event: str = "push"
) -> dict[str, Any]:
    created = f"2026-12-23T10:{number:02d}:00Z"
    return {
        "databaseId": number,
        "headSha": sha,
        "conclusion": conclusion,
        "status": status,
        "createdAt": created,
        "event": event,
    }


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> World:
    monkeypatch.setenv("SHIP_STATE_DIR", str(tmp_path / "state"))
    return build_world(tmp_path)


@pytest.fixture
def shas(world: World) -> tuple[str, str]:
    first = commit(world.checkout, "fix: one", src__agent__title="1\n")
    second = commit(world.checkout, "fix: two", src__agent__title="2\n")
    push(world.checkout)
    return first, second


@pytest.fixture
def ci(world: World) -> FakeGh:
    return FakeGh(Repo(world.checkout))


def test_it_waits_for_the_run_and_reports_green(ci: FakeGh, shas: tuple[str, str]) -> None:
    sha = shas[1]
    ci.script = [[_run(1, sha, status="in_progress")], [_run(1, sha, "success")]]
    assert ci.watch(sha[:10]) == (True, "green (run 1)")


def test_a_cancelled_run_is_followed_by_the_newer_one(ci: FakeGh, shas: tuple[str, str]) -> None:
    ci.all = [_run(2, shas[1], "success"), _run(1, shas[0], "cancelled")]
    assert ci.watch(shas[0])[0]
    assert any("Following CI run 2 (of the newer" in line for line in ci.said)


def test_an_older_green_run_does_not_cover_a_newer_commit(
    ci: FakeGh, shas: tuple[str, str]
) -> None:
    ci.all = [_run(1, shas[0], "success")]
    green, line = ci.watch(shas[1])
    assert not green
    assert "no CI run" in line


def test_a_failure_keeps_its_logs_and_traces(
    ci: FakeGh, shas: tuple[str, str], tmp_path: Path
) -> None:
    ci.all = [_run(1, shas[1], "failure")]
    assert not ci.watch(shas[1])[0]
    evidence = tmp_path / "state" / "evidence" / "1"
    assert (evidence / "failed.log").read_text() == "failed step"
    assert (evidence / "traces" / "trace.zip").exists()


def test_pruning_needs_a_cause_and_a_newer_green_run(ci: FakeGh, shas: tuple[str, str]) -> None:
    failed = _run(2, shas[0], "failure")
    ci.all = [failed, _run(1, shas[0], "success")]
    assert "without a recorded cause" in ci.prune()[0]
    ci.set_cause("2", "flaky upload test, fixed")
    assert ci.prune() == []
    assert ci.deleted == []  # the only green run is older
    ci.all = [_run(3, shas[1], "success"), failed]
    ci.prune()
    assert ci.deleted == ["2"]


def test_a_newer_green_run_without_the_commit_settles_nothing(
    ci: FakeGh, shas: tuple[str, str]
) -> None:
    ci.all = [_run(3, shas[0], "success"), _run(2, shas[1], "failure")]
    ci.set_cause("2", "why")
    ci.prune()
    assert ci.deleted == []


def test_a_pull_requests_run_counts_for_nothing(ci: FakeGh, shas: tuple[str, str]) -> None:
    """A fork's branch can be called main too."""
    ci.all = [_run(3, shas[1], "success", event="pull_request"), _run(2, shas[0], "failure")]
    ci.set_cause("2", "why")
    assert ci.prune() == []
    assert ci.deleted == []
    assert "no CI run" in ci.watch(shas[1])[1]


def test_one_failed_call_does_not_end_the_watch(ci: FakeGh, shas: tuple[str, str]) -> None:
    ci.all = [_run(1, shas[1], "success")]
    real, failures = ci.gh, [1, 1]

    def flaky(*args: str) -> subprocess.CompletedProcess[str]:
        if failures:
            failures.pop()
            return subprocess.CompletedProcess(args, 1, "", "502")
        return real(*args)

    ci.gh = flaky  # type: ignore[method-assign]
    assert ci.watch(shas[1])[0]


def test_without_comparing_runs_an_unsettled_failure_is_pruned(
    ci: FakeGh, shas: tuple[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    ci.all = [_run(3, shas[0], "success"), _run(2, shas[1], "failure")]
    ci.set_cause("2", "why")
    monkeypatch.setattr(CI, "_settles", lambda *_: True)
    ci.prune()
    assert ci.deleted == ["2"]  # the newer green run does not contain that commit


def test_nothing_is_pruned_without_saved_evidence(ci: FakeGh, shas: tuple[str, str]) -> None:
    ci.log_works = False
    ci.all = [_run(3, shas[1], "success"), _run(2, shas[0], "failure")]
    ci.set_cause("2", "why")
    assert "could NOT be saved" in ci.prune()[0]
    assert ci.deleted == []


@pytest.mark.parametrize("conclusion", ["cancelled", "timed_out", "success"])
def test_only_failures_are_pruned(ci: FakeGh, shas: tuple[str, str], conclusion: str) -> None:
    ci.all = [_run(3, shas[1], "success"), _run(2, shas[0], conclusion)]
    with pytest.raises(StopRelease):
        ci.set_cause("2", "why")
    assert ci.prune() == []
    assert ci.deleted == []
