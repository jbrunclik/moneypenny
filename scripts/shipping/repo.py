"""The git side of a release: what is in it, the tree that was tested, the push."""

import contextlib
import os
import signal
import subprocess
import tempfile
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

STOP_SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


class StopRelease(Exception):  # noqa: N818 - a decision to stop, not only an error
    """The release must not go on; the message says why and what to do."""


class PushRejectedError(StopRelease):
    """The remote answered, and it does not have the commit."""


@dataclass(frozen=True)
class Commit:
    sha: str
    subject: str


class Repo:
    def __init__(self, root: Path) -> None:
        self.root = root

    def try_git(
        self, *args: str, env: dict[str, str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", *args],
            cwd=self.root,
            capture_output=True,
            text=True,
            errors="replace",  # a diff may hold any bytes
            check=False,
            env={**os.environ, **(env or {})},
        )

    def git(self, *args: str, env: dict[str, str] | None = None) -> str:
        """git's output; any failure stops the release."""
        done = self.try_git(*args, env=env)
        if done.returncode != 0:
            detail = (done.stderr or done.stdout).strip()
            raise StopRelease(f"`git {args[0]}` failed (exit {done.returncode}): {detail}")
        return done.stdout

    def head(self) -> str:
        return self.git("rev-parse", "HEAD").strip()

    def fetch(self) -> None:
        self.git("fetch", "-q", "origin", "main")

    def is_ancestor(self, older: str, newer: str) -> bool:
        return self.try_git("merge-base", "--is-ancestor", older, newer).returncode == 0

    def behind(self) -> int:
        return int(self.git("rev-list", "--count", "HEAD..origin/main"))

    def unpushed(self) -> list[Commit]:
        lines = self.git("log", "--reverse", "--format=%H %s", "origin/main..HEAD").splitlines()
        return [Commit(*line.split(" ", 1)) for line in lines]

    def is_shared_checkout(self) -> bool:
        """The main checkout, where several sessions work; a linked worktree is one session's."""
        git_dir, common = self.git("rev-parse", "--git-dir", "--git-common-dir").splitlines()
        return (self.root / git_dir).resolve() == (self.root / common).resolve()

    def changed(self) -> set[str]:
        """Every path that differs from HEAD, staged or not, untracked included."""
        entries = self.git("status", "--porcelain", "-z", "--untracked-files=all").split("\0")
        paths: set[str] = set()
        i = 0
        while i < len(entries):
            entry = entries[i]
            if entry:
                paths.add(entry[3:])
                if entry[0] in "RC":  # a rename lists its old path next
                    i += 1
                    paths.add(entries[i])
            i += 1
        return paths

    def released_files(self, files: list[str]) -> list[str]:
        """Everything the release changes on main: its commits and the listed files."""
        committed = self.git("diff", "--name-only", "-z", "--no-renames", "origin/main...HEAD")
        return sorted({*filter(None, committed.split("\0")), *files})

    def candidate_tree(self, files: list[str]) -> str:
        """The git tree HEAD plus the listed files would commit, without touching the index."""
        with tempfile.TemporaryDirectory() as folder:
            env = {"GIT_INDEX_FILE": str(Path(folder) / "index")}
            self.git("read-tree", "HEAD", env=env)
            if files:
                self.git("add", "-A", "--", *_literal(files), env=env)
            return self.git("write-tree", env=env).strip()

    def commit(self, files: list[str], message: str) -> str:
        """Commit exactly the listed files, whatever else is staged."""
        listed = self.git("ls-files", "-z", "--", *_literal(files)).split("\0")
        # A deletion that is staged already is in neither place, and `add` would reject it
        present = [f for f in files if f in listed or os.path.lexists(self.root / f)]
        with signals_wait():
            if present:
                self.git("add", "-A", "--", *_literal(present))
            self.git("commit", "-q", "-m", message, "--", *_literal(files))
        return self.head()

    def rebase(self) -> None:
        with signals_wait():
            self._rebase()

    def _rebase(self) -> None:
        if self.rebasing():
            raise StopRelease("A rebase is already under way in this checkout.")
        done = self.try_git("rebase", "--no-autostash", "origin/main")
        if done.returncode != 0:
            if self.rebasing():
                self.try_git("rebase", "--abort")
            raise StopRelease(
                "main moved on and the rebase onto it failed. Do it by hand (git rebase "
                f"--no-autostash origin/main), then ship again. {done.stderr.strip()[-500:]}"
            )

    def rebasing(self) -> bool:
        names = self.git("rev-parse", "--git-path", "rebase-merge", "--git-path", "rebase-apply")
        return any((self.root / name).exists() for name in names.splitlines())

    def push(self, sha: str) -> bool:
        """Push to main. False when main moved on; any other failure stops the release.

        A push can fail here and still have landed there, so the remote decides.
        """
        done = self.try_git("push", "origin", f"{sha}:refs/heads/main")
        if done.returncode == 0:
            return True
        self.fetch()
        if self.is_ancestor(sha, "origin/main"):
            return True
        if self.behind():
            return False
        raise PushRejectedError(f"The push failed: {done.stderr.strip()}")

    def confirm_pushed(self, sha: str) -> None:
        """Ask the remote itself, not the push's exit code."""
        remote = self.git("ls-remote", "origin", "refs/heads/main").split("\t")[0]
        if remote == sha:
            return
        self.fetch()
        if not self.is_ancestor(sha, "origin/main"):
            raise PushRejectedError(
                f"The remote's main is {remote[:12] or 'missing'}, not {sha[:12]}."
            )


@contextlib.contextmanager
def signals_wait() -> Iterator[None]:
    """Hold back a request to stop until git is done: killed halfway, a rebase
    leaves HEAD with only some of the branch's commits."""
    if threading.current_thread() is not threading.main_thread():
        yield  # Python handles signals in the main thread only
        return
    came: list[int] = []
    handlers = {n: signal.signal(n, lambda number, _: came.append(number)) for n in STOP_SIGNALS}
    # git inherits the mask, so Ctrl+C in a terminal doesn't end it either
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)
        for number, handler in handlers.items():
            signal.signal(number, handler)
        if came:
            signal.raise_signal(came[0])


def _literal(files: list[str]) -> list[str]:
    """Pathspecs that match only themselves, even with * or [ in the name."""
    return [f":(literal){name}" for name in files]
