"""One release from changed files to a healthy production, and its report."""

import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from scripts.shipping import config as settings
from scripts.shipping import content, gate_table, production, store
from scripts.shipping.checks import Runner
from scripts.shipping.locks import MachineLock
from scripts.shipping.repo import Commit, PushRejectedError, Repo, StopRelease, signals_wait

MAX_MOVES = 2  # main moved during the checks: update and check again, at most this often


@dataclass
class Report:
    committed: str = "no"
    pushed: str = "no"
    checks: dict[str, str] = field(default_factory=dict)
    ci: str = "not started"
    production: str = "not touched"
    needs: list[str] = field(default_factory=list)

    def text(self) -> str:
        checks = "; ".join(f"{name} {what}" for name, what in self.checks.items()) or "none run"
        needs = "\n".join(f"  - {n}" for n in self.needs) if self.needs else "  nothing"
        return (
            f"\nCommitted:    {self.committed}\nPushed:       {self.pushed}\n"
            f"Local checks: {checks}\nCI:           {self.ci}\n"
            f"Production:   {self.production}\nNeeds you:\n{needs}"
        )


@dataclass
class Request:
    files: list[str]
    message: str
    named_commits: list[str] = field(default_factory=list)
    deploy: bool = True


class Release:
    def __init__(self, root: Path, request: Request, say: Callable[[str], None] = print) -> None:
        self.repo, self.request, self.say = Repo(root), request, say
        self.root = root
        self.config = settings.load()
        self.report = Report()
        self.tested: str | None = None
        self.own: set[str] = set()  # commits this release made or rebased

    # -- before anything runs --------------------------------------------------

    def inspect(self) -> list[Commit]:
        """Stop unless everything here is this release's own. Returns the unpushed commits.

        Repeated after every wait: another session may have worked here meanwhile.
        """
        if self.repo.rebasing():
            raise StopRelease(
                "A rebase is unfinished here, so commits may be missing from HEAD: finish it, or "
                "git rebase --abort, then ship again."
            )
        changed = self.repo.changed()
        foreign = sorted(changed - set(self.request.files))
        if foreign:
            raise StopRelease(
                "These changes are not in the file list. Another session's? Ship from a worktree. "
                "Yours? Add them:\n  " + "\n  ".join(foreign)
            )
        commits = self.repo.unpushed()
        released = set(self.repo.released_files([]))
        unknown = [f for f in self.request.files if f not in changed and f not in released]
        if unknown:
            raise StopRelease(
                "Nothing changed in: "
                + ", ".join(unknown)
                + ". Released before? Then: ship.py deploy <sha>"
            )
        if self.pending_files():
            content.check_message(self.request.message)
        if self.repo.is_shared_checkout():
            self._check_named(commits)
        return commits

    def _check_named(self, commits: list[Commit]) -> None:
        named = {self.repo.git("rev-parse", name).strip() for name in self.request.named_commits}
        unnamed = [c for c in commits if c.sha not in named | self.own and not self._made(c)]
        if unnamed:
            listed = "\n  ".join(f"{c.sha[:10]} {c.subject}" for c in unnamed)
            raise StopRelease(
                f"Unpushed commits in the shared checkout; name each with --commit:\n  {listed}"
            )

    def _made(self, commit: Commit) -> bool:
        """An earlier attempt of this same release made it (then the push failed)."""
        message = _tidy(self.repo.git("log", "-1", "--format=%B", commit.sha))
        files = self.repo.git("show", "--format=", "--name-only", "-z", "--no-renames", commit.sha)
        same_files = {f for f in files.split("\0") if f} <= set(self.request.files)
        return bool(message) and message == _tidy(self.request.message) and same_files

    def pending_files(self) -> list[str]:
        return sorted(self.repo.changed() & set(self.request.files))

    # -- the release -----------------------------------------------------------

    def run(self) -> Report:
        self.repo.fetch()
        with MachineLock("release", what="a release", notify=self.say):
            sha = self._resumed()
            if sha is None:
                sha = self._land()
            else:
                self._report_earlier(sha)
        self._deploy(sha)
        return self.report

    def _resumed(self) -> str | None:
        """HEAD, when this same release already brought it to main: only the deploy is left.

        Any session's HEAD can be a released commit, so it must be this checkout's
        release and this request's, with nothing else changed here.
        """
        sha = self.repo.head()
        if self.repo.changed() or self.repo.rebasing() or not self._released(sha):
            return None
        record = store.Record("releases", sha).data
        if record.get("checkout") != str(self.root) or not self._requested(sha, record):
            return None
        for key, what in (("held", "released with --no-deploy"), ("live", "seen live")):
            if record.get(key):
                raise StopRelease(
                    f"Nothing to ship: {sha[:12]} was {what} ({record[key]}). "
                    f"To deploy it: ship.py deploy {sha}"
                )
        return sha

    def _requested(self, sha: str, record: dict[str, Any]) -> bool:
        """No arguments means the branch; otherwise the same files and message as then."""
        message = _tidy(self.request.message)
        same_files = set(self.request.files) <= set(record.get("files", []))
        same_message = message in ("", _tidy(self.repo.git("log", "-1", "--format=%B", sha)))
        return same_files and same_message

    def _released(self, sha: str) -> bool:
        recorded = "deploy" in store.Record("releases", sha).data
        return recorded and self.repo.is_ancestor(sha, "origin/main")

    def _report_earlier(self, sha: str) -> None:
        self.report.committed = self.report.pushed = f"earlier, {sha}"
        self.report.checks = {"all": "passed before the push"}
        self.report.ci = f"follow it with: ship.py ci {sha}"
        self.report.needs += store.Record("releases", sha).data.get("manual_steps", [])

    def _land(self) -> str:
        """Checks, commit and push."""
        self.repo.fetch()  # the wait for the lock may have been long
        if self.repo.behind():
            raise StopRelease(
                f"{self.repo.behind()} commits behind main. Update first: "
                "git rebase --no-autostash origin/main"
            )
        for _ in range(MAX_MOVES + 1):
            self.inspect()
            if self.repo.behind():
                self.say("main moved on: updating, then checking the new tree")
                self._commit()
                self._rebase()
            files = self.repo.released_files(self.pending_files())
            if not files:
                raise StopRelease("Nothing to ship: no changed files and no unpushed commits.")
            gate = self._checked(files)
            self._commit()
            sha = self.repo.head()
            self.require_tested(sha)
            # The tree is the tested one; the commits that lead to it must be ours too
            if self.repo.is_shared_checkout():
                self._check_named(self.repo.unpushed())
            content.scan(self.repo, [], "", self.config.forbidden)
            self.repo.fetch()
            if not self.repo.behind() and self._push(sha, gate):
                self.report.needs += gate.manual_steps
                return sha
        raise StopRelease(f"main moved on more than {MAX_MOVES} times during the checks.")

    def _rebase(self) -> None:
        """Onto the new main. The rebased commits are this release's; one that
        another session adds at that moment is not."""
        before = self.repo.unpushed()
        if self.repo.is_shared_checkout():
            self._check_named(before)
        with signals_wait():
            self.repo.rebase()
            self.report.committed = f"yes, {self.repo.head()}"
        after = self.repo.unpushed()
        extra = Counter(c.subject for c in after) - Counter(c.subject for c in before)
        if extra:
            raise StopRelease("Commits appeared during the rebase: " + ", ".join(extra))
        self.own = {c.sha for c in after}

    def _push(self, sha: str, gate: gate_table.Gate) -> bool:
        """False when main moved on. Recorded first: a push that lands although this
        process or the connection dies can then still be deployed."""
        record = store.Record("releases", sha)
        record.set("manual_steps", gate.manual_steps)
        record.set("checkout", str(self.root))
        record.set("files", [f for files in gate.rows.values() for f in files])
        held = gate.deploy and not self.request.deploy
        record.set("held", store.now() if held else "")
        record.set("deploy", gate.deploy)
        self.report.pushed = f"UNKNOWN: check whether main on the remote has {sha}"
        try:
            if not self.repo.push(sha):
                self.report.pushed = "no"
                return False
            self.repo.confirm_pushed(sha)
        except PushRejectedError:
            self.report.pushed = "no"
            raise
        self.report.pushed = f"yes, the remote's main has {sha}"
        self.report.ci = f"running; follow it with: ship.py ci {sha}"
        return True

    def _checked(self, files: list[str]) -> gate_table.Gate:
        mine = self.pending_files()
        formatted = content.format_files(self.root, mine)
        if formatted:
            self.say("Formatted: " + ", ".join(formatted))
        committed_only = [f for f in files if f not in mine]
        unformatted = content.unformatted(self.root, committed_only)
        if unformatted:
            raise StopRelease(f"Committed but not formatted: {unformatted}")
        content.scan(self.repo, files, self.request.message, self.config.forbidden)
        gate = gate_table.plan(self.root, files)
        tree = self.repo.candidate_tree(mine)
        self.say(f"Tree {tree[:12]}; checks: {', '.join(gate.checks)}")
        runner = Runner(self.root, tree, files, self.say, verify=lambda: self._unchanged(tree))
        try:
            runner.run(gate.checks)
        finally:
            self.report.checks = runner.outcome.results
            self.report.needs += runner.outcome.needs
        self._unchanged(tree)
        self.tested = tree
        return gate

    def _unchanged(self, tree: str) -> None:
        foreign = sorted(self.repo.changed() - set(self.request.files))
        if foreign:
            raise StopRelease("Changed during the checks, not in the list: " + ", ".join(foreign))
        if self.repo.candidate_tree(self.pending_files()) != tree:
            raise StopRelease("The files changed while the checks ran. Ship again to test them.")

    def _commit(self) -> None:
        files = self.pending_files()
        if files:
            content.format_files(self.root, files)
            self.say("Committing:\n  " + "\n  ".join(files))
            with signals_wait():  # a stop right after the commit still reports it
                self.own.add(self.repo.commit(files, self.request.message))
                self.report.committed = f"yes, {self.repo.head()}"
        self.report.committed = f"yes, {self.repo.head()}"

    def require_tested(self, sha: str) -> None:
        """The commit's tree is the one the checks passed on, byte for byte."""
        tree = self.repo.git("rev-parse", f"{sha}^{{tree}}").strip()
        if tree != self.tested:
            raise StopRelease(
                f"{sha[:12]} holds tree {tree[:12]}, but the checks ran on "
                f"{(self.tested or 'nothing')[:12]}. Not pushed."
            )

    def deploy_only(self, name: str) -> Report:
        """Deploy a commit an earlier release already checked and pushed."""
        self.repo.fetch()
        sha = self.repo.git("rev-parse", "--verify", f"{name}^{{commit}}").strip()
        record = store.Record("releases", sha)
        if not self._released(sha):
            raise StopRelease(
                f"{sha[:12]} was not checked and pushed by a release on this machine."
            )
        record.set("deploy", True)
        self._report_earlier(sha)
        self._deploy(sha)
        return self.report

    def _deploy(self, sha: str) -> None:
        record = store.Record("releases", sha)
        if not record.data["deploy"] or not self.request.deploy:
            why = "not asked for" if record.data["deploy"] else "this kind of change isn't deployed"
            self.report.production = f"not deployed: {why}"
            return
        attempt = int(record.data.get("attempt", 0)) + 1
        self.report.production = "not deployed: another deploy held the lock"
        again = f"Look at production; once it is clear why: ship.py deploy {sha}"
        self.report.needs.append(again)
        with MachineLock("deploy", what=f"the deploy of {sha[:8]}", notify=self.say):
            record.set("attempt", attempt)
            self.report.production = "UNKNOWN: the deploy started and was not confirmed"
            self.say(f"Deploying {sha[:12]}")
            running = production.deploy(self.config, sha, f"{sha[:12]}-{attempt}", self.say)
            self.report.production = f"deployed {running}, but NOT confirmed healthy"
            live = production.look(self.config, running)
        record.set("live", store.now())
        self.report.needs.remove(again)
        newer = "" if running == sha else f" (newer than and containing {sha[:12]})"
        self.report.production = f"runs {running}{newer}, healthy twice, {live.errors} error lines"
        if live.errors:
            listed = "; ".join(live.samples)
            self.report.needs.append(f"Read the {live.errors} error lines in the log: {listed}")

    # -- dry run ---------------------------------------------------------------

    def preview(self) -> str:
        """What a release would do. Changes nothing but the fetched refs."""
        self.repo.fetch()
        resumed = self._resumed()
        if resumed:
            return f"Would only deploy {resumed}: checked and pushed earlier."
        lines = []
        behind = self.repo.behind()
        if behind:
            lines.append(f"WOULD STOP: {behind} commits behind main")
        commits = self.inspect()
        mine = self.pending_files()
        files = self.repo.released_files(mine)
        if not files:
            return "\n".join([*lines, "Nothing to ship."])
        content.scan(self.repo, files, self.request.message, self.config.forbidden)
        gate = gate_table.plan(self.root, files)
        runner = Runner(self.root, self.repo.candidate_tree(mine), files, self.say)
        todo = runner.pending(gate.checks)
        lines += ["Would commit:", *(f"  {f}" for f in mine)] if mine else ["Nothing to commit"]
        lines += ["Unpushed commits:", *(f"  {c.sha[:10]} {c.subject}" for c in commits)]
        lines += ["Rows of the gate table:"]
        lines += [f"  {name}: {', '.join(paths[:6])}" for name, paths in gate.rows.items()]
        lines += [f"Formatting needed: {content.unformatted(self.root, files) or 'none'}"]
        lines += [f"Checks to run: {', '.join(todo) or 'none, all passed on this tree'}"]
        deploys = gate.deploy and self.request.deploy
        lines += [f"Would push to main; would {'deploy' if deploys else 'not deploy'}"]
        return "\n".join([*lines, *(f"Afterwards: {s}" for s in gate.manual_steps)])


def _tidy(message: str) -> str:
    """As git stores it: no trailing spaces, no double blank lines."""
    lines = "\n".join(line.rstrip() for line in message.strip().splitlines())
    return re.sub(r"\n{3,}", "\n\n", lines)
