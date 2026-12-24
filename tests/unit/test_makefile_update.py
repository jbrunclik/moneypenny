"""`make update` backs up the databases before any new code reaches the checkout.

Timers run from the same checkout, so once the pull lands the new code is
live for them. The backup has to exist before that, and a failed backup must
stop the deploy before it changes anything.
"""

import re
import subprocess
from pathlib import Path

MAKEFILE = Path(__file__).parent.parent.parent / "Makefile"

# Recipe lines that put other code in the working tree
_CODE_CHANGING = re.compile(r"\bgit (pull|merge|checkout -q|rebase|reset)\b")


def _recipe(target: str) -> list[str]:
    lines = MAKEFILE.read_text().splitlines()
    start = lines.index(f"{target}:") + 1
    recipe = []
    for line in lines[start:]:
        if not line.startswith("\t"):
            break
        stripped = line.strip()
        if not stripped.startswith("#"):
            recipe.append(stripped)
    return recipe


def test_update_backs_up_before_changing_code() -> None:
    recipe = _recipe("_update")
    backup = next(i for i, line in enumerate(recipe) if "backup_databases.py" in line)
    first_change = next(i for i, line in enumerate(recipe) if _CODE_CHANGING.search(line))

    assert backup < first_change, recipe


def test_update_aborts_when_the_backup_fails() -> None:
    backup_line = next(line for line in _recipe("_update") if "backup_databases.py" in line)

    assert "exit 1" in backup_line


def test_update_rehearses_migrations_before_changing_code() -> None:
    recipe = _recipe("_update")
    rehearsal = next(i for i, line in enumerate(recipe) if "_rehearse" in line)
    first_change = next(i for i, line in enumerate(recipe) if _CODE_CHANGING.search(line))

    assert rehearsal < first_change, recipe
    assert "exit 1" in recipe[rehearsal]


def test_update_keeps_the_health_gate() -> None:
    assert any("_build_and_reload" in line for line in _recipe("_update"))
    assert any("deploy_health_gate.py" in line for line in _recipe("_build_and_reload"))


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def _commit(repo: Path, name: str) -> str:
    (repo / "f").write_text(name)
    _git(repo, "add", "f")
    _git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", name)
    return _git(repo, "rev-parse", "HEAD")


def _make(repo: Path, target: str) -> None:
    subprocess.run(["make", "-s", "-f", str(MAKEFILE), "-C", str(repo), target], check=True)


def _rollback_target(repo: Path) -> str:
    return (repo / ".deploy" / "previous-sha").read_text().strip()


def _deploy(repo: Path, name: str, *, healthy: bool) -> str:
    """What `make update` does: mark, bring in the new commit, gate."""
    _make(repo, "_mark_attempt")
    sha = _commit(repo, name)
    if healthy:
        _make(repo, "_mark_healthy")
    return sha


def test_a_failed_deploy_never_becomes_the_rollback_target(tmp_path: Path) -> None:
    """Healthy A; B fails its health gate; the next deploy (C) also fails:
    rollback must still go to A, not to B (codebase review, Dec 18 2026)."""
    _git(tmp_path, "init", "-q")
    a = _commit(tmp_path, "A")
    _make(tmp_path, "_mark_healthy")

    _deploy(tmp_path, "B", healthy=False)
    assert _rollback_target(tmp_path) == a
    _deploy(tmp_path, "C", healthy=False)
    assert _rollback_target(tmp_path) == a

    d = _deploy(tmp_path, "D", healthy=True)
    _deploy(tmp_path, "E", healthy=False)
    assert _rollback_target(tmp_path) == d


def test_the_first_deploy_records_the_running_commit(tmp_path: Path) -> None:
    _git(tmp_path, "init", "-q")
    a = _commit(tmp_path, "A")

    _make(tmp_path, "_mark_attempt")

    assert _rollback_target(tmp_path) == a


def test_deploy_and_rollback_mark_health_only_after_the_gate() -> None:
    recipe = _recipe("_build_and_reload")
    gate = next(i for i, line in enumerate(recipe) if "deploy_health_gate.py" in line)
    marked = next(i for i, line in enumerate(recipe) if "_mark_healthy" in line)
    assert gate < marked
    assert any("_mark_attempt" in line for line in _recipe("_update"))
