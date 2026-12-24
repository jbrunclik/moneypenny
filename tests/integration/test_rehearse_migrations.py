"""A deploy tries its migrations on a copy of the database first.

Runs the real `_rehearse` step of `make update` in a scratch repository whose
newest commit brings one more migration.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

from src.db.models import Database

_ROOT = Path(__file__).parents[2]
_GOOD = '"CREATE TABLE rehearsed (n INTEGER)"'
_BAD = '"CREATE INDEX broken ON no_such_table(x)"'


def _git(repo: Path, *args: str) -> None:
    identity = ("-c", "user.name=t", "-c", "user.email=t@t")
    subprocess.run(["git", "-C", str(repo), *identity, *args], check=True, capture_output=True)


@pytest.fixture
def live(tmp_path: Path) -> Path:
    """The host's checkout: this code, committed, with a migrated database."""
    for folder in ("src", "migrations", "scripts"):
        shutil.copytree(
            _ROOT / folder, tmp_path / folder, ignore=shutil.ignore_patterns("__pycache__")
        )
    (tmp_path / ".gitignore").write_text("*.db*\n.deploy/\n")
    _git(tmp_path, "init", "-qb", "main")
    _git(tmp_path, "add", "src", "migrations", "scripts", ".gitignore")
    _git(tmp_path, "commit", "-qm", "live")
    Database(db_path=tmp_path / "chatbot.db").close()
    return tmp_path


def _new_commit(repo: Path, step: str) -> None:
    """Commit a migration on `next`, leaving the checkout on the live commit."""
    newest = max(p.stem for p in (repo / "migrations").glob("[0-9]*.py"))
    _git(repo, "checkout", "-qb", "next")
    (repo / "migrations" / "9999_rehearsal.py").write_text(
        f"from yoyo import step\n\n__depends__ = {{{newest!r}}}\nsteps = [step({step})]\n"
    )
    _git(repo, "add", "migrations/9999_rehearsal.py")
    _git(repo, "commit", "-qm", "next")
    _git(repo, "checkout", "-q", "main")


def _rehearse(repo: Path) -> subprocess.CompletedProcess[str]:
    command = ["make", "-s", "-f", str(_ROOT / "Makefile"), "-C", str(repo), "_rehearse"]
    # The suite's own database settings would point it elsewhere
    env = {k: v for k, v in os.environ.items() if k not in ("DATABASE_PATH", "BLOB_STORAGE_PATH")}
    return subprocess.run(
        [*command, "SHA=next", f"PYTHON={sys.executable}"], capture_output=True, text=True, env=env
    )


def _fingerprint(repo: Path) -> str:
    conn = sqlite3.connect(repo / "chatbot.db")
    try:
        return hashlib.sha256("\n".join(conn.iterdump()).encode()).hexdigest()
    finally:
        conn.close()


@pytest.mark.parametrize(("step", "passes"), [(_GOOD, True), (_BAD, False)])
def test_the_new_migration_runs_on_a_copy_only(live: Path, step: str, passes: bool) -> None:
    _new_commit(live, step)
    before = _fingerprint(live)

    result = _rehearse(live)

    assert (result.returncode == 0) is passes, result.stdout + result.stderr
    if passes:
        assert "Rehearsed 1 migrations" in result.stdout
    else:
        assert "no_such_table" in result.stderr
    assert _fingerprint(live) == before
    assert not (live / "migrations" / "9999_rehearsal.py").exists()
    left = [p.name for p in live.iterdir() if p.name.startswith(".rehearsal")]
    assert left == []
    assert not (live / ".deploy" / "rehearsal").exists()
    assert not (live / "files.db").exists()
