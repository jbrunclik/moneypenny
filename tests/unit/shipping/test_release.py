"""The release script against a throwaway repo and a fake production host.

A safeguard whose absence would ship the wrong thing or lose work is tested
twice: the scenario passes with it, and the same scenario fails once the
safeguard is taken out (`fails_without`, T12).
"""

import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from scripts.shipping import checks, locks, production, store
from scripts.shipping.release import Release, Report, Request
from scripts.shipping.repo import Repo, StopRelease
from tests.unit.shipping.fake_host import World, build_world, commit, git, push

Scenario = Callable[["Bench"], None]
_FILE = "src/agent/title"


class Bench:
    """One world plus shortcuts for what the scenarios do and look at."""

    def __init__(self, world: World, tmp_path: Path) -> None:
        self.world, self.tmp_path = world, tmp_path
        self.said: list[str] = []
        self.report = Report()

    def edit(self, text: str = "two\n", name: str = _FILE) -> None:
        path = self.world.checkout / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def make(self, *files: str, message: str = "fix(agent): title", **more: object) -> Release:
        request = Request(list(files) or [_FILE], message, **more)  # type: ignore[arg-type]
        made = Release(self.world.checkout, request, self.said.append)
        self.report = made.report
        return made

    def ship(self, *files: str, **more: object) -> Report:
        return self.make(*files, **more).run()

    def ship_stopped(self, *files: str, **more: object) -> str:
        with pytest.raises(StopRelease) as stopped:
            self.ship(*files, **more)
        return str(stopped.value)

    def fail(self, check: str) -> None:
        (self.tmp_path / "fails" / check).touch()

    def repair(self, check: str) -> None:
        (self.tmp_path / "fails" / check).unlink()

    def checks_run(self) -> list[str]:
        log = self.tmp_path / "checks.log"
        return log.read_text().split() if log.exists() else []

    def remote_main(self) -> str:
        return git(self.world.origin, "rev-parse", "main")

    def head(self) -> str:
        return git(self.world.checkout, "rev-parse", "HEAD")


@pytest.fixture
def bench(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Bench:
    world = build_world(tmp_path)
    (tmp_path / "fails").mkdir()
    monkeypatch.setenv("CHECK_LOG", str(tmp_path / "checks.log"))
    monkeypatch.setenv("CHECK_FAILS", str(tmp_path / "fails"))
    monkeypatch.setenv("SHIP_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("SHIP_CONFIG", str(world.write_config(tmp_path / "ship.toml", "hush-host")))
    monkeypatch.delenv(locks.HELD_ENV, raising=False)
    return Bench(world, tmp_path)


def fails_without(scenario: Scenario, bench: Bench) -> None:
    """The scenario's own assertions must catch the missing safeguard."""
    with pytest.raises((AssertionError, pytest.fail.Exception)):
        scenario(bench)


# -- the whole path ------------------------------------------------------------


def test_a_change_reaches_production(bench: Bench) -> None:
    bench.edit()
    report = bench.ship()
    sha = bench.head()
    assert bench.remote_main() == sha == bench.world.deployed()
    assert bench.checks_run() == ["lint", "test"]
    assert f"yes, {sha}" in report.committed
    assert sha in report.pushed
    assert f"runs {sha}, healthy twice, 0 error lines" in report.production
    assert report.needs == []
    assert git(bench.world.checkout, "log", "-1", "--format=%s") == "fix(agent): title"


def test_a_docs_change_is_pushed_and_not_deployed(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(checks._COMMANDS, "docs", ["true"])
    before = bench.world.deployed()
    bench.edit(name="docs/guide.md")
    report = bench.ship("docs/guide.md", message="docs: guide")
    assert bench.checks_run() == []
    assert bench.remote_main() == bench.head()
    assert bench.world.deployed() == before
    assert "not deployed" in report.production


# -- a rejected push -------------------------------------------------------------


def _reject_pushes(world: World) -> None:
    hook = world.origin / "hooks" / "pre-receive"
    hook.write_text("#!/bin/sh\necho no; exit 1\n")
    hook.chmod(0o755)


def rejected_push(bench: Bench) -> None:
    """Dec 18 2026: the push was rejected, the deploy went ahead with others' commits."""
    commit(bench.world.other, "fix: theirs", docs__guide="theirs\n")
    before = bench.world.deployed()
    bench.edit()
    made = bench.make()
    push(bench.world.other)
    git(bench.world.checkout, "pull", "-q", "--rebase", "--autostash")
    _reject_pushes(bench.world)
    try:
        made.run()
        stopped = ""
    except StopRelease as e:
        stopped = str(e)
    assert bench.world.deployed() == before, "deployed although the push was rejected"
    assert "push failed" in stopped
    assert made.report.pushed == "no"


def test_a_rejected_push_stops_before_the_deploy(bench: Bench) -> None:
    rejected_push(bench)


def test_without_checking_the_push(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    def careless(self: Repo, sha: str) -> bool:
        self.try_git("push", "origin", f"{sha}:refs/heads/main")
        return True

    def newest(config: object, sha: str, *_: object) -> str:
        assert bench.world.update().returncode == 0
        return sha

    monkeypatch.setattr(Repo, "push", careless)
    monkeypatch.setattr(Repo, "confirm_pushed", lambda *_: None)
    monkeypatch.setattr(production, "deploy", newest)
    fails_without(rejected_push, bench)


def push_that_did_nothing(bench: Bench) -> None:
    bench.edit()
    try:
        bench.ship(deploy=False)
    except StopRelease as e:
        assert "remote's main is" in str(e)
    assert bench.report.pushed == "no"


def test_a_push_the_remote_does_not_show_stops(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Repo, "push", lambda *_: True)  # claims success, did nothing
    push_that_did_nothing(bench)


def test_without_asking_the_remote(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Repo, "push", lambda *_: True)
    monkeypatch.setattr(Repo, "confirm_pushed", lambda *_: None)
    fails_without(push_that_did_nothing, bench)


def test_a_push_that_landed_but_was_not_confirmed_can_go_on(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_answer(*_: object) -> None:
        raise StopRelease("`git ls-remote` failed")

    bench.edit()
    with monkeypatch.context() as patch:
        patch.setattr(Repo, "confirm_pushed", no_answer)
        bench.ship_stopped()
    assert bench.report.pushed.startswith("UNKNOWN")
    assert "healthy twice" in bench.ship().production
    assert bench.checks_run() == ["lint", "test"]


def test_a_push_that_fails_here_but_landed_there_counts(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Repo.try_git

    def broken(self: Repo, *args: str, env: dict[str, str] | None = None) -> Any:
        done = real(self, *args, env=env)
        if args[0] == "push":
            done.returncode = 1  # the connection died after the server accepted it
        return done

    monkeypatch.setattr(Repo, "try_git", broken)
    bench.edit()
    assert "healthy twice" in bench.ship().production


def test_a_rejected_push_is_retried_with_the_same_command(bench: Bench) -> None:
    """In the shared checkout too: the commit is this release's own."""
    _reject_pushes(bench.world)
    bench.edit()
    bench.ship_stopped()
    assert bench.report.pushed == "no"
    (bench.world.origin / "hooks" / "pre-receive").unlink()
    assert "healthy twice" in bench.ship().production


# -- a failing check -------------------------------------------------------------


def failing_check(bench: Bench) -> None:
    start = bench.head()
    bench.fail("test")
    bench.edit()
    stopped = bench.ship_stopped()
    assert "backend failed (exit 2)" in stopped
    assert bench.head() == start
    assert bench.remote_main() == start
    assert "FAILED" in bench.report.checks["backend"]


def test_a_failing_check_stops_before_the_commit(bench: Bench) -> None:
    failing_check(bench)


def test_without_the_exit_code(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    real = checks.Runner.execute

    def piped(self: checks.Runner, argv: list[str], log: Path, env: dict[str, str]) -> int:
        real(self, argv, log, env)
        return 0  # what `make test | tail` reports

    monkeypatch.setattr(checks.Runner, "execute", piped)
    fails_without(failing_check, bench)


def test_a_cheap_failure_skips_the_expensive_checks(bench: Bench) -> None:
    bench.fail("lint")
    bench.edit()
    bench.ship_stopped()
    assert bench.checks_run() == ["lint"]


def test_a_failed_commit_stops(bench: Bench) -> None:
    git(bench.world.checkout, "config", "core.hooksPath", str(bench.tmp_path / "hooks"))
    (bench.tmp_path / "hooks").mkdir()
    hook = bench.tmp_path / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\necho secret found; exit 1\n")
    hook.chmod(0o755)
    start = bench.head()
    bench.edit()
    assert "secret found" in bench.ship_stopped()
    assert bench.remote_main() == start


# -- the tested tree ---------------------------------------------------------------


def _edit_during_checks(bench: Bench, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    real = checks.Runner.run

    def run(self: checks.Runner, names: list[str]) -> checks.Outcome:
        outcome = real(self, names)
        bench.edit("changed after the tests\n", name)
        return outcome

    monkeypatch.setattr(checks.Runner, "run", run)


def changed_tree(bench: Bench) -> None:
    start = bench.remote_main()
    bench.edit()
    try:
        bench.ship()
        stopped = ""
    except StopRelease as e:
        stopped = str(e)
    assert bench.remote_main() == start, "an untested tree reached main"
    assert "changed while the checks ran" in stopped


def test_a_tree_changed_after_the_tests_is_not_shipped(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    _edit_during_checks(bench, monkeypatch, _FILE)
    changed_tree(bench)


def test_without_comparing_the_tree(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    _edit_during_checks(bench, monkeypatch, _FILE)
    monkeypatch.setattr(Release, "_unchanged", lambda *_: None)
    monkeypatch.setattr(Release, "require_tested", lambda *_: None)
    fails_without(changed_tree, bench)


def changed_during_one_check(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    """Good files during the suite, bad ones before and after: the bad tree never passed."""
    real = checks.Runner.execute
    swapped: list[int] = []

    def execute(self: checks.Runner, argv: list[str], *args: Any, **kwargs: Any) -> int:
        if argv == ["make", "test"] and not swapped:
            swapped.append(1)
            bench.edit("good\n")
        return real(self, argv, *args, **kwargs)

    monkeypatch.setattr(checks.Runner, "execute", execute)
    bench.edit("bad\n")
    bench.ship_stopped()
    bench.edit("bad\n")
    bench.ship()
    assert bench.checks_run().count("test") == 2, "an untested tree counted as passed"


def test_a_result_counts_only_for_the_files_it_ran_on(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    changed_during_one_check(bench, monkeypatch)


def test_without_verifying_each_result(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    real = checks.Runner.__init__

    def init(self: checks.Runner, *args: Any, **_: Any) -> None:
        real(self, *args)

    monkeypatch.setattr(checks.Runner, "__init__", init)
    fails_without(lambda b: changed_during_one_check(b, monkeypatch), bench)


def test_the_commit_itself_is_compared_too(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    """The second barrier: a commit hook, say, that changes what is committed."""
    _edit_during_checks(bench, monkeypatch, _FILE)
    monkeypatch.setattr(Release, "_unchanged", lambda *_: None)
    start = bench.remote_main()
    bench.edit()
    assert "Not pushed" in bench.ship_stopped()
    assert bench.remote_main() == start


def test_a_strangers_file_appearing_during_the_checks_stops(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    _edit_during_checks(bench, monkeypatch, "src/other")
    bench.edit()
    assert "src/other" in bench.ship_stopped()


# -- two deploys at once --------------------------------------------------------------


def two_deploys(bench: Bench) -> None:
    (bench.world.state / "build-seconds").write_text("0.3")
    first = commit(bench.world.checkout, "fix: one", src__agent__title="1\n")
    second = commit(bench.world.checkout, "fix: two", src__agent__title="2\n")
    push(bench.world.checkout)
    for sha in (first, second):
        store.Record("releases", sha).set("deploy", True)
    failures: list[BaseException] = []

    def deploy(sha: str) -> None:
        try:
            Release(bench.world.checkout, Request([], ""), bench.said.append)._deploy(sha)
        except BaseException as e:  # noqa: BLE001 - a thread's own exception would be lost
            failures.append(e)

    threads = [threading.Thread(target=deploy, args=(sha,)) for sha in (first, second)]
    for thread in threads:
        thread.start()
        thread.join(0.4)  # the first is inside its build when the second starts
    for thread in threads:
        thread.join()
    kinds = [
        line.split()[0] for line in (bench.world.state / "builds.log").read_text().splitlines()
    ]
    assert "start start" not in " ".join(kinds), "two deploys built at the same time"
    assert failures == []
    assert bench.world.deployed() == second


def test_two_deploys_at_once_run_one_after_the_other(bench: Bench) -> None:
    two_deploys(bench)
    assert any("Waiting for the deploy lock" in line for line in bench.said)


def test_without_the_deploy_lock(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(locks.MachineLock, "__enter__", lambda self: self)
    fails_without(two_deploys, bench)


# -- production is what was meant ------------------------------------------------------


def _roll_back(bench: Bench, sha: str) -> None:
    """What `make rollback` leaves on the host."""
    git(bench.world.host, "checkout", "-q", "--detach", sha)
    (bench.world.host / ".deploy" / "healthy-sha").write_text(sha + "\n")


def test_after_a_rollback_the_real_state_decides(bench: Bench) -> None:
    start = bench.world.deployed()
    bench.edit()
    bench.ship()
    _roll_back(bench, start)
    report = bench.make().deploy_only(bench.head())
    assert bench.world.deployed() == bench.head()
    assert bench.head() in report.production


def wrong_commit_live(bench: Bench) -> None:
    """The deploy says it worked, and production runs something else."""
    bench.edit()
    try:
        report = bench.ship().production
    except StopRelease:
        report = bench.report.production
    assert "healthy twice" not in report


def test_a_deploy_that_claims_success_is_looked_at(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(production, "deploy", lambda _, sha, *__: sha)
    wrong_commit_live(bench)
    assert any("ship.py deploy" in need for need in bench.report.needs)


def test_without_the_look_at_production(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(production, "deploy", lambda _, sha, *__: sha)
    monkeypatch.setattr(production, "look", lambda _, sha: production.Live(sha, 0, []))
    fails_without(wrong_commit_live, bench)


def test_production_not_answering_is_not_a_crash(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    def silent(*_: object) -> None:
        raise subprocess.TimeoutExpired("ssh", 1)

    monkeypatch.setattr(production, "deploy", lambda _, sha, *__: sha)
    monkeypatch.setattr(production, "_remote", silent)
    bench.edit()
    assert "did not answer" in bench.ship_stopped()
    assert "NOT confirmed" in bench.report.production


def test_someone_elses_later_push_is_not_deployed_along(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = Repo.confirm_pushed

    def confirm(self: Repo, sha: str) -> None:
        real(self, sha)
        git(bench.world.other, "pull", "-q")
        commit(bench.world.other, "fix: theirs", docs__guide="theirs\n")
        push(bench.world.other)

    monkeypatch.setattr(Repo, "confirm_pushed", confirm)
    bench.edit()
    bench.ship()
    assert bench.world.deployed() == bench.head() != bench.remote_main()


@pytest.mark.parametrize("problem", ["unhealthy", "down"])
def test_an_unhealthy_production_is_reported_as_such(bench: Bench, problem: str) -> None:
    (bench.world.state / problem).touch()
    bench.edit()
    bench.ship_stopped()
    assert "healthy twice" not in bench.report.production
    assert bench.report.pushed != "no"


def test_error_lines_after_the_deploy_need_a_look(bench: Bench) -> None:
    (bench.world.state / "journal").write_text("INFO fine\nERROR boom\nERROR boom\n")
    bench.edit()
    report = bench.ship()
    assert "2 error lines" in report.production
    assert any("boom" in need for need in report.needs)


def test_resuming_after_a_failed_deploy_repeats_nothing_else(bench: Bench) -> None:
    (bench.world.state / "unhealthy").touch()
    bench.edit()
    bench.ship_stopped()
    (bench.world.state / "unhealthy").unlink()
    report = bench.ship()
    assert bench.checks_run() == ["lint", "test"]
    assert "healthy twice" in report.production


def test_a_finished_release_is_not_a_success_for_something_else(bench: Bench) -> None:
    """HEAD is a released commit after every release, so it proves nothing by itself."""
    bench.edit()
    bench.ship()
    builds = (bench.world.state / "builds.log").read_text()
    assert "seen live" in bench.ship_stopped()  # the same command once more
    assert "Nothing changed in: src/agent/other" in bench.ship_stopped("src/agent/other")
    with pytest.raises(StopRelease, match="Nothing to ship"):
        Release(bench.world.checkout, Request([], "feat(agent): new"), print).run()
    bench.edit("three\n")
    with pytest.raises(StopRelease, match=_FILE):  # changed, but forgotten in the list
        Release(bench.world.checkout, Request([], ""), print).run()
    assert (bench.world.state / "builds.log").read_text() == builds


def test_another_checkout_does_not_deploy_what_was_held_back(bench: Bench) -> None:
    before = bench.world.deployed()
    bench.edit()
    bench.ship(deploy=False)
    assert "--no-deploy" in bench.ship_stopped()  # not even here, without saying so
    git(bench.world.checkout, "fetch", "-q")
    tree = bench.tmp_path / "worktree"
    git(bench.world.checkout, "worktree", "add", "-q", "-b", "new", str(tree), "origin/main")
    for files in ([], ["src/agent/mine"]):
        with pytest.raises(StopRelease):
            Release(tree, Request(files, ""), print).run()
        (tree / "src/agent/mine").write_text("mine\n")
    assert bench.world.deployed() == before


def test_an_unchanged_file_in_the_list_stops_every_release(bench: Bench) -> None:
    bench.edit()
    bench.ship()
    bench.edit("three\n")
    assert "src/agent/typo" in bench.ship_stopped(_FILE, "src/agent/typo")


def test_an_unfinished_rebase_stops(bench: Bench) -> None:
    commit(bench.world.other, "fix: theirs", src__agent__title="theirs\n")
    push(bench.world.other)
    mine = commit(bench.world.checkout, "fix: mine", src__agent__title="mine\n")
    git(bench.world.checkout, "fetch", "-q")
    assert Repo(bench.world.checkout).try_git("rebase", "origin/main").returncode != 0
    git(bench.world.checkout, "checkout", "-q", "HEAD", "--", _FILE)  # clean, at the new main
    assert "rebase is unfinished" in bench.ship_stopped(named_commits=[mine])


def test_a_stop_request_waits_for_the_rebase(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    def stop(*_: object) -> None:
        raise StopRelease("stopped")

    commit(bench.world.other, "fix: theirs", docs__guide="theirs\n")
    push(bench.world.other)
    for number in range(3):
        commit(bench.world.checkout, f"fix: {number}", src__agent__title=f"{number}\n")
    git(bench.world.checkout, "fetch", "-q")
    repo, real = Repo(bench.world.checkout), Repo.try_git

    def interrupted(self: Repo, *args: str, **more: Any) -> Any:
        if args[0] == "rebase":
            os.kill(os.getpid(), signal.SIGTERM)
        return real(self, *args, **more)

    monkeypatch.setattr(Repo, "try_git", interrupted)
    before = signal.signal(signal.SIGTERM, stop)
    try:
        with pytest.raises(StopRelease, match="stopped"):
            repo.rebase()
    finally:
        signal.signal(signal.SIGTERM, before)
    assert not repo.rebasing()
    assert len(repo.unpushed()) == 3


def test_a_commit_made_during_the_rebase_is_not_adopted(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    _move_main_during_checks(bench, monkeypatch, 1)
    real = Repo.rebase

    def rebase(self: Repo) -> None:
        commit(bench.world.checkout, "fix: theirs, unfinished", src__agent__other="x\n")
        real(self)

    monkeypatch.setattr(Repo, "rebase", rebase)
    start = bench.world.deployed()
    bench.edit()
    assert "theirs, unfinished" in bench.ship_stopped()
    assert bench.world.deployed() == start


@pytest.mark.parametrize("command", ["commit", "rebase"])
def test_a_stop_during_the_commit_or_rebase_reports_the_commit(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, command: str
) -> None:
    def stop(*_: object) -> None:
        raise StopRelease("stopped")

    real = Repo.try_git

    def interrupted(self: Repo, *args: str, **more: Any) -> Any:
        if args[0] == command:
            os.kill(os.getpid(), signal.SIGTERM)
        return real(self, *args, **more)

    _move_main_during_checks(bench, monkeypatch, 1 if command == "rebase" else 0)
    monkeypatch.setattr(Repo, "try_git", interrupted)
    before = signal.signal(signal.SIGTERM, stop)
    bench.edit()
    try:
        assert bench.ship_stopped() == "stopped"
    finally:
        signal.signal(signal.SIGTERM, before)
    assert bench.report.committed == f"yes, {bench.head()}"


def test_the_same_command_resumes_although_git_tidied_the_message(bench: Bench) -> None:
    message = "fix(agent): title  \n\n\n\nWhy.  \n"
    _reject_pushes(bench.world)
    bench.edit()
    bench.ship_stopped(message=message)
    (bench.world.origin / "hooks" / "pre-receive").unlink()
    (bench.world.state / "unhealthy").touch()
    bench.ship_stopped(message=message)
    (bench.world.state / "unhealthy").unlink()
    assert "healthy twice" in bench.ship(message=message).production


def test_a_release_is_held_back_only_as_last_asked(bench: Bench) -> None:
    _reject_pushes(bench.world)
    bench.edit()
    bench.ship_stopped(deploy=False)
    (bench.world.origin / "hooks" / "pre-receive").unlink()
    (bench.world.state / "unhealthy").touch()
    bench.ship_stopped()
    (bench.world.state / "unhealthy").unlink()
    assert "healthy twice" in bench.ship().production


def test_a_busy_deploy_lock_is_not_called_a_started_deploy(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    def busy(self: locks.MachineLock) -> locks.MachineLock:
        if self.name == "deploy":
            raise locks.LockBusyError("busy")
        return self

    monkeypatch.setattr(locks.MachineLock, "__enter__", busy)
    bench.edit()
    made = bench.make()
    with pytest.raises(locks.LockBusyError):
        made.run()
    assert "not deployed" in made.report.production


def test_resuming_the_deploy_after_main_moved_on(bench: Bench) -> None:
    (bench.world.state / "unhealthy").touch()
    bench.edit()
    bench.ship_stopped()
    (bench.world.state / "unhealthy").unlink()
    git(bench.world.other, "pull", "-q")
    commit(bench.world.other, "fix: theirs", docs__guide="theirs\n")
    push(bench.world.other)
    assert "healthy twice" in bench.ship().production
    assert bench.world.deployed() == bench.head() != bench.remote_main()


def test_a_resumed_release_still_names_the_manual_steps(bench: Bench) -> None:
    (bench.world.state / "unhealthy").touch()
    bench.edit(name="systemd/app.timer")
    bench.ship_stopped("systemd/app.timer")
    (bench.world.state / "unhealthy").unlink()
    assert "systemd" in " ".join(bench.ship("systemd/app.timer").needs)


def test_deploying_an_earlier_release_by_its_sha(bench: Bench) -> None:
    bench.edit()
    bench.ship(deploy=False)
    sha = bench.head()
    assert bench.world.deployed() != sha
    assert "healthy twice" in bench.make().deploy_only(sha[:10]).production
    assert bench.world.deployed() == sha


def test_a_commit_no_release_checked_is_not_deployed(bench: Bench) -> None:
    sha = commit(bench.world.checkout, "fix: by hand", src__agent__title="2\n")
    push(bench.world.checkout)
    with pytest.raises(StopRelease, match="not checked"):
        bench.make().deploy_only(sha)


# -- resume and main moving ------------------------------------------------------------


def test_a_resumed_release_repeats_only_what_did_not_pass(bench: Bench) -> None:
    bench.fail("test")
    bench.edit()
    bench.ship_stopped()
    bench.repair("test")
    report = bench.ship()
    assert bench.checks_run() == ["lint", "test", "test"]
    assert report.checks["lint"] == "passed earlier on this tree"


def test_another_tree_is_checked_again(bench: Bench) -> None:
    bench.fail("test")
    bench.edit()
    bench.ship_stopped()
    bench.repair("test")
    bench.edit("three\n")
    bench.ship()
    assert bench.checks_run() == ["lint", "test", "lint", "test"]


def _move_main_during_checks(bench: Bench, monkeypatch: pytest.MonkeyPatch, times: int) -> None:
    real = checks.Runner.run
    moves: list[int] = []

    def run(self: checks.Runner, names: list[str]) -> checks.Outcome:
        outcome = real(self, names)
        if len(moves) < times:
            moves.append(1)
            git(bench.world.other, "pull", "-q", "--rebase")
            commit(bench.world.other, "fix: theirs", docs__guide=f"{len(moves)}\n")
            push(bench.world.other)
        return outcome

    monkeypatch.setattr(checks.Runner, "run", run)


def test_main_moving_means_checking_the_new_tree(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    _move_main_during_checks(bench, monkeypatch, 1)
    bench.edit()
    bench.ship()
    assert bench.checks_run() == ["lint", "test", "lint", "test"]
    assert bench.remote_main() == bench.head() == bench.world.deployed()
    assert (bench.world.checkout / "docs/guide").read_text() == "1\n"


def test_main_moving_again_and_again_stops(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    _move_main_during_checks(bench, monkeypatch, 9)
    bench.edit()
    assert "more than 2 times" in bench.ship_stopped()
    assert bench.head() != bench.remote_main()


# -- what may be in a release ------------------------------------------------------------


def test_a_branch_behind_main_stops(bench: Bench) -> None:
    commit(bench.world.other, "fix: theirs", docs__guide="theirs\n")
    push(bench.world.other)
    bench.edit()
    assert "1 commits behind main" in bench.ship_stopped()
    assert bench.checks_run() == []


def foreign_change(bench: Bench) -> None:
    bench.edit()
    bench.edit(name="src/theirs")
    assert "src/theirs" in bench.ship_stopped()
    assert bench.checks_run() == []


def test_someone_elses_change_in_the_checkout_stops(bench: Bench) -> None:
    foreign_change(bench)


def test_without_looking_for_foreign_changes(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    real = Repo.changed
    monkeypatch.setattr(Repo, "changed", lambda self: real(self) - {"src/theirs"})
    fails_without(foreign_change, bench)


def commit_during_the_checks(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    """Another session commits in the shared checkout while this release waits or tests."""
    _move_main_during_checks(bench, monkeypatch, 1)
    real = checks.Runner.run
    done: list[int] = []

    def run(self: checks.Runner, names: list[str]) -> checks.Outcome:
        outcome = real(self, names)
        if not done:
            done.append(1)
            commit(bench.world.checkout, "fix: theirs, unnamed", src__agent__other="x\n")
        return outcome

    monkeypatch.setattr(checks.Runner, "run", run)
    monkeypatch.setattr(Release, "_unchanged", lambda *_: None)
    monkeypatch.setattr(Release, "require_tested", lambda *_: None)
    bench.edit()
    assert "theirs, unnamed" in bench.ship_stopped()


def test_a_commit_that_appears_meanwhile_must_be_named(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit_during_the_checks(bench, monkeypatch)


def test_without_naming_commits(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Release, "_check_named", lambda *_: None)
    fails_without(lambda b: commit_during_the_checks(b, monkeypatch), bench)


def test_a_commit_made_during_the_wait_for_the_lock_must_be_named(bench: Bench) -> None:
    bench.edit()
    made = bench.make()
    waiting = threading.Event()
    stops: list[str] = []

    def say(line: str) -> None:
        if "Waiting for the release lock" in line:
            waiting.set()

    made.say = say

    def ship() -> None:
        try:
            made.run()
        except StopRelease as e:
            stops.append(str(e))

    with locks.MachineLock("release", what="another release"):
        thread = threading.Thread(target=ship)
        thread.start()
        assert waiting.wait(20)
        commit(bench.world.checkout, "fix: theirs, unnamed", src__agent__other="x\n")
    thread.join()
    assert "theirs, unnamed" in stops[0]


def test_a_directory_is_not_a_file_list(bench: Bench) -> None:
    bench.edit()
    assert "src/agent/title" in bench.ship_stopped("src")


def test_deleted_and_renamed_files_ship(bench: Bench) -> None:
    git(bench.world.checkout, "mv", _FILE, "src/agent/name")
    bench.ship(_FILE, "src/agent/name")
    assert (
        git(bench.world.origin, "ls-tree", "--name-only", "-r", "main", "src") == "src/agent/name"
    )


def test_unpushed_commits_in_the_shared_checkout_must_be_named(bench: Bench) -> None:
    sha = commit(bench.world.checkout, "fix: whose", src__agent__other="x\n")
    bench.edit()
    assert "fix: whose" in bench.ship_stopped()
    bench.ship(named_commits=[sha])
    assert bench.remote_main() == bench.head()


def test_a_worktrees_commits_are_its_own(bench: Bench) -> None:
    tree = bench.tmp_path / "worktree"
    git(bench.world.checkout, "worktree", "add", "-q", "-b", "mine", str(tree))
    sha = commit(tree, "fix: on the branch", src__agent__title="2\n")
    Release(tree, Request([], ""), bench.said.append).run()
    assert bench.remote_main() == sha == bench.world.deployed()


@pytest.mark.parametrize("message", ["", "Fixed it", "fix the title"])
def test_a_bad_commit_message_stops_before_the_checks(bench: Bench, message: str) -> None:
    bench.edit()
    assert "A2" in bench.ship_stopped(message=message)
    assert bench.checks_run() == []


def test_production_details_never_leave(bench: Bench) -> None:
    bench.edit("line\nssh Hush-Host\n")
    stopped = bench.ship_stopped()
    assert f"{_FILE}:2" in stopped
    assert "hush" not in stopped.lower()  # the message itself may end up in a log
    bench.edit("fine\n")
    assert "commit message" in bench.ship_stopped(message="fix(ops): restart hush-host")


def test_production_details_in_a_file_name_or_link(bench: Bench) -> None:
    bench.edit(name="src/hush-host")
    assert "file name" in bench.ship_stopped("src/hush-host")
    (bench.world.checkout / "src/hush-host").unlink()
    (bench.world.checkout / "src/link").symlink_to("/srv/hush-host")
    assert "link target" in bench.ship_stopped("src/link")


def test_production_details_in_an_earlier_commit_of_the_branch(bench: Bench) -> None:
    first = commit(bench.world.checkout, "fix: a", src__agent__title="hush-host\n")
    second = commit(bench.world.checkout, "fix: b", src__agent__title="gone\n")
    assert "unpushed commit" in bench.ship_stopped(_FILE, named_commits=[first, second])


@pytest.mark.parametrize("name", ["src/hush-host", "src/x"])
def test_a_passing_name_or_odd_line_break_is_scanned_too(bench: Bench, name: str) -> None:
    """Names of files that are empty or gone again, and text after a form feed."""
    first = commit(
        bench.world.checkout, "fix: a", **{name: "" if "hush" in name else "a\fhush-host\n"}
    )
    git(bench.world.checkout, "mv", name, "src/gone")
    (bench.world.checkout / "src/gone").write_text("fine\n")
    git(bench.world.checkout, "commit", "-qam", "fix: b")
    assert "unpushed commit" in bench.ship_stopped("src/gone", named_commits=[first, bench.head()])


def test_a_commit_with_the_same_tree_must_still_be_named(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another session's empty commit changes no file, but it would be published."""
    real = Release._unchanged

    def unchanged(self: Release, tree: str) -> None:
        real(self, tree)
        if len(bench.checks_run()) == 2:
            git(bench.world.checkout, "commit", "-q", "--allow-empty", "-m", "fix: theirs")

    monkeypatch.setattr(Release, "_unchanged", unchanged)
    start = bench.remote_main()
    bench.edit()
    assert "fix: theirs" in bench.ship_stopped()
    assert bench.remote_main() == start


def test_removing_a_public_production_detail_is_allowed(bench: Bench) -> None:
    commit(bench.world.checkout, "fix: a", src__agent__title="hush-host\n")
    push(bench.world.checkout)
    sha = commit(bench.world.checkout, "fix: b", src__agent__title="gone\n")
    bench.ship(_FILE, named_commits=[sha])
    assert bench.remote_main() == sha


def test_any_bytes_in_a_commit_can_be_scanned(bench: Bench) -> None:
    (bench.world.checkout / _FILE).write_bytes(b"caf\xe9\n")
    git(bench.world.checkout, "commit", "-qam", "fix: latin")
    bench.ship(_FILE, named_commits=[bench.head()])
    assert bench.remote_main() == bench.head()


def _give_ruff(bench: Bench) -> None:
    """The ruff of the running Python: CI installs it without a .venv."""
    ruff = Path(sys.executable).parent / "ruff"
    assert ruff.exists()
    folder = bench.world.checkout / ".venv" / "bin"
    folder.mkdir(parents=True)
    (folder / "ruff").symlink_to(ruff)


def test_badly_formatted_files_are_formatted_however_they_were_edited(bench: Bench) -> None:
    _give_ruff(bench)
    bench.edit("x = {  'a':1 }\n", "src/agent/new.py")
    bench.ship("src/agent/new.py")
    shipped = git(bench.world.origin, "show", "main:src/agent/new.py")
    assert shipped == 'x = {"a": 1}'


# -- dry run ----------------------------------------------------------------------------


def test_a_dry_run_changes_nothing(bench: Bench) -> None:
    start, live = bench.head(), bench.world.deployed()
    bench.edit()
    text = bench.make().preview()
    assert bench.checks_run() == []
    assert (bench.head(), bench.remote_main(), bench.world.deployed()) == (start, start, live)
    assert git(bench.world.checkout, "diff", "--cached", "--name-only") == ""
    assert f"  {_FILE}" in text
    assert "Checks to run: lint, backend" in text
    assert "would deploy" in text


def test_a_dry_run_writes_no_files_even_when_one_is_broken(bench: Bench) -> None:
    _give_ruff(bench)
    bench.edit("x = {  'a':1 }\n", "src/agent/ugly.py")
    assert "ugly.py" in bench.make("src/agent/ugly.py").preview()
    bench.edit("def (\n", "src/agent/broken.py")
    with pytest.raises(StopRelease, match="Formatting failed"):
        bench.make("src/agent/ugly.py", "src/agent/broken.py").preview()
    assert (bench.world.checkout / "src/agent/ugly.py").read_text() == "x = {  'a':1 }\n"


# -- being stopped ------------------------------------------------------------------------

_SHIP = """
import sys
from pathlib import Path
import scripts.ship as ship
ship.ROOT = Path(sys.argv[1])
sys.exit(ship.main(["-m", "fix(agent): title", "src/agent/title"]))
"""


def test_a_stopped_release_reports_and_takes_its_suite_along(bench: Bench) -> None:
    makefile = bench.world.checkout / "Makefile"
    makefile.write_text(makefile.read_text() + "\nlint:\n\t@echo $$PPID > $(CHECK_LOG); sleep 60\n")
    git(bench.world.checkout, "commit", "-qam", "chore: a slow check")
    push(bench.world.checkout)
    bench.edit()
    process = subprocess.Popen(
        [sys.executable, "-c", _SHIP, str(bench.world.checkout)],
        cwd=Path(__file__).parents[3],
        stdout=subprocess.PIPE,
        text=True,
    )
    log = bench.tmp_path / "checks.log"
    deadline = time.monotonic() + 30
    while not (log.exists() and log.read_text().strip()):
        assert time.monotonic() < deadline
        time.sleep(0.05)  # until the check has started
    process.send_signal(signal.SIGTERM)
    output, _ = process.communicate(timeout=30)
    assert process.returncode == 1
    assert "Stopped by SIGTERM" in output
    assert "Committed:    no" in output
    with pytest.raises(ProcessLookupError):
        os.kill(int(log.read_text()), 0)
