"""One release from changed files to a healthy production, and its report."""

import importlib.util
import os
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from scripts.shipping import config as settings
from scripts.shipping import gate_table, production, store
from scripts.shipping.checks import Runner
from scripts.shipping.locks import MachineLock
from scripts.shipping.repo import Commit, Repo, StopRelease

MAX_MOVES = 2  # main moved during the checks: update and check again, at most this often

_PRETTIER = (".css", ".yml", ".yaml", ".json")
_GENERATED = ("openapi.json", "package-lock.json", "eslint-suppressions.json")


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

    # -- before anything runs --------------------------------------------------

    def inspect(self) -> list[Commit]:
        """Stop unless everything here is this release's own. Returns the unpushed commits."""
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
        released_before = "deploy" in store.Record("releases", self.repo.head()).data
        if unknown and not released_before:  # else: the same command again, to resume
            raise StopRelease("Nothing changed in: " + ", ".join(unknown))
        if self.pending_files():
            self._check_message(self.request.message)
        if self.repo.is_shared_checkout():
            self._check_named(commits)
        return commits

    def _check_named(self, commits: list[Commit]) -> None:
        named = {self.repo.git("rev-parse", name).strip() for name in self.request.named_commits}
        unnamed = [c for c in commits if c.sha not in named]
        if unnamed:
            listed = "\n  ".join(f"{c.sha[:10]} {c.subject}" for c in unnamed)
            raise StopRelease(
                f"Unpushed commits in the shared checkout; name each with --commit:\n  {listed}"
            )

    def _check_message(self, message: str) -> None:
        subject = message.strip().splitlines()[0] if message.strip() else ""
        if not _conventional(self.root).match(subject):
            raise StopRelease(f"Commit subject {subject!r} is not `type(scope): description` (A2).")

    def pending_files(self) -> list[str]:
        return sorted(self.repo.changed() & set(self.request.files))

    def scan(self, files: list[str]) -> None:
        """No production details in what becomes public (S9). Prints places, not the words."""
        words = [w.lower() for w in self.config.forbidden if w]
        hits = []
        for name in files:
            path = self.root / name
            place = name + (os.readlink(path) if path.is_symlink() else "")
            if any(word in place.lower() for word in words):
                hits.append("a file name or link target")
            if path.is_file() and not path.is_symlink():
                for number, line in enumerate(path.read_text(errors="ignore").splitlines(), 1):
                    if any(word in line.lower() for word in words):
                        hits.append(f"{name}:{number}")
        messages = self.repo.git("log", "--format=%B", "origin/main..HEAD") + self.request.message
        if any(word in messages.lower() for word in words):
            hits.append("a commit message")
        # A detail added in one unpushed commit and removed in a later one is still published
        history = self.repo.git("log", "-p", "--format=", "origin/main..HEAD").lower()
        if not hits and any(word in history for word in words):
            hits.append("an unpushed commit (its diff, though not the final files)")
        if hits:
            raise StopRelease("Production details would become public: " + ", ".join(hits))

    def format(self, files: list[str], *, check: bool = False) -> list[str]:
        """Format changed files however they were edited; returns the ones that needed it."""
        existing = [f for f in files if (self.root / f).is_file()]
        before = {f: (self.root / f).read_bytes() for f in existing}
        for argv, cwd in _formatters(existing):
            done = subprocess.run(
                argv, cwd=self.root / cwd, capture_output=True, text=True, check=False
            )
            if done.returncode != 0:
                raise StopRelease(f"Formatting failed: {(done.stderr or done.stdout)[-1500:]}")
        changed = [f for f in existing if (self.root / f).read_bytes() != before[f]]
        if check:
            for name in changed:
                (self.root / name).write_bytes(before[name])
        return changed

    # -- the release -----------------------------------------------------------

    def run(self) -> Report:
        self.repo.fetch()
        if self.repo.behind():
            raise StopRelease(
                f"{self.repo.behind()} commits behind main. Update first: "
                "git rebase --no-autostash origin/main"
            )
        self.inspect()
        with MachineLock("release", what="a release", notify=self.say):
            sha = self._land()
        if sha is not None:
            self._deploy(sha)
        return self.report

    def _land(self) -> str | None:
        """Checks, commit and push. None: nothing left to do."""
        for _ in range(MAX_MOVES + 1):
            self.repo.fetch()
            if self.repo.behind():
                self.say("main moved on: updating, then checking the new tree")
                self._commit()
                self.repo.rebase()
            files = self.repo.released_files(self.pending_files())
            if not files:
                return self._already_pushed()
            gate = self._checked(files)
            self._commit()
            sha = self.repo.head()
            self.require_tested(sha)
            self.repo.fetch()
            if self.repo.behind() or not self.repo.push(sha):
                continue
            self.repo.confirm_pushed(sha)
            self.report.pushed = f"yes, the remote's main has {sha}"
            self.report.ci = f"running; follow it with: ship.py ci {sha}"
            self.report.needs += gate.manual_steps
            store.Record("releases", sha).set("deploy", gate.deploy)
            return sha
        raise StopRelease(f"main moved on more than {MAX_MOVES} times during the checks.")

    def _already_pushed(self) -> str:
        """Resuming after a failed deploy: the commit is on main already."""
        sha = self.repo.head()
        if "deploy" not in store.Record("releases", sha).data:
            raise StopRelease("Nothing to ship: no changed files and no unpushed commits.")
        self.report.committed = self.report.pushed = f"earlier, {sha}"
        self.report.checks = {"all": "passed before the push"}
        self.report.ci = f"follow it with: ship.py ci {sha}"
        return sha

    def _checked(self, files: list[str]) -> gate_table.Gate:
        mine = self.pending_files()
        formatted = self.format(mine)
        if formatted:
            self.say("Formatted: " + ", ".join(formatted))
        committed_only = [f for f in files if f not in mine]
        unformatted = self.format(committed_only, check=True)
        if unformatted:
            raise StopRelease("Committed but not formatted: " + ", ".join(unformatted))
        self.scan(files)
        gate = gate_table.plan(self.root, files)
        tree = self.repo.candidate_tree(mine)
        self.say(f"Tree {tree[:12]}; checks: {', '.join(gate.checks)}")
        runner = Runner(self.root, tree, files, self.say)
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
            self.format(files)
            self.say("Committing:\n  " + "\n  ".join(files))
            self.repo.commit(files, self.request.message)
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
        if "deploy" not in record.data or not self.repo.is_ancestor(sha, "origin/main"):
            raise StopRelease(
                f"{sha[:12]} was not checked and pushed by a release on this machine."
            )
        record.set("deploy", True)
        self.report.committed = self.report.pushed = f"earlier, {sha}"
        self.report.checks = {"all": "passed before the push"}
        self.report.ci = f"follow it with: ship.py ci {sha}"
        self._deploy(sha)
        return self.report

    def _deploy(self, sha: str) -> None:
        record = store.Record("releases", sha)
        if record.data.get("live"):
            self.report.production = f"already runs {sha} (deployed {record.data['live']})"
            return
        if not record.data["deploy"] or not self.request.deploy:
            why = "not asked for" if record.data["deploy"] else "this kind of change isn't deployed"
            self.report.production = f"not deployed: {why}"
            return
        attempt = int(record.data.get("attempt", 0)) + 1
        record.set("attempt", attempt)
        self.report.production = "UNKNOWN: the deploy started and was not confirmed"
        with MachineLock("deploy", what=f"the deploy of {sha[:8]}", notify=self.say):
            self.say(f"Deploying {sha[:12]}")
            running = production.deploy(self.config, sha, f"{sha[:12]}-{attempt}", self.say)
            self.report.production = f"deployed {running}, but NOT confirmed healthy"
            live = production.look(self.config, running)
        record.set("live", store.now())
        newer = "" if running == sha else f" (newer than and containing {sha[:12]})"
        self.report.production = f"runs {running}{newer}, healthy twice, {live.errors} error lines"
        if live.errors:
            listed = "; ".join(live.samples)
            self.report.needs.append(f"Read the {live.errors} error lines in the log: {listed}")

    # -- dry run ---------------------------------------------------------------

    def preview(self) -> str:
        """What a release would do. Changes nothing but the fetched refs."""
        self.repo.fetch()
        lines = []
        behind = self.repo.behind()
        if behind:
            lines.append(f"WOULD STOP: {behind} commits behind main")
        commits = self.inspect()
        mine = self.pending_files()
        files = self.repo.released_files(mine)
        if not files:
            return "\n".join([*lines, "Nothing to ship."])
        self.scan(files)
        gate = gate_table.plan(self.root, files)
        runner = Runner(self.root, self.repo.candidate_tree(mine), files, self.say)
        todo = runner.pending(gate.checks)
        lines += ["Would commit:", *(f"  {f}" for f in mine)] if mine else ["Nothing to commit"]
        lines += ["Unpushed commits:", *(f"  {c.sha[:10]} {c.subject}" for c in commits)]
        lines += ["Rows of the gate table:"]
        lines += [f"  {name}: {', '.join(paths[:6])}" for name, paths in gate.rows.items()]
        unformatted = self.format(files, check=True)
        lines += [f"Formatting needed: {', '.join(unformatted) or 'none'}"]
        lines += [f"Checks to run: {', '.join(todo) or 'none, all passed on this tree'}"]
        deploys = gate.deploy and self.request.deploy
        lines += [f"Would push to main; would {'deploy' if deploys else 'not deploy'}"]
        return "\n".join([*lines, *(f"Afterwards: {s}" for s in gate.manual_steps)])


def _formatters(files: list[str]) -> list[tuple[list[str], str]]:
    """The same tools as the edit hook (auto-format.sh)."""
    python = [f for f in files if f.endswith(".py")]
    scripts = [f"../{f}" for f in files if f.endswith((".ts", ".tsx")) and f.startswith("web/")]
    styled = [f"../{f}" for f in files if f.endswith(_PRETTIER) and not f.endswith(_GENERATED)]
    scripts = [f for f in scripts if not f.endswith("generated-api.ts")]
    commands: list[tuple[list[str], str]] = []
    if python:
        commands.append(([".venv/bin/ruff", "format", "-q", "--", *python], "."))
        fix = [".venv/bin/ruff", "check", "-q", "--fix", "--unfixable", "F401", "--exit-zero"]
        commands.append(([*fix, "--", *python], "."))
    if styled:
        commands.append((["npx", "prettier", "--log-level=warn", "--write", *styled], "web"))
    if scripts:
        commands.append((["npx", "eslint", "--fix", "--no-warn-ignored", *scripts], "web"))
    return commands


def _conventional(root: Path) -> re.Pattern[str]:
    """The guard's own pattern (A2): one definition."""
    spec = importlib.util.spec_from_file_location(
        "guard_git", Path(__file__).parents[2] / ".claude/hooks/guard-git.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    pattern: re.Pattern[str] = module._CONVENTIONAL
    return pattern
