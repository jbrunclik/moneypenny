"""What a release may contain: formatted files, and nothing that names production (S9)."""

import importlib.util
import os
import re
import subprocess
from pathlib import Path

from scripts.shipping.repo import Repo, StopRelease

_PRETTIER = (".css", ".yml", ".yaml", ".json")
_GENERATED = (
    "openapi.json",
    "package-lock.json",
    "eslint-suppressions.json",
    "prompt_snapshots/tools.json",
)


def scan(repo: Repo, files: list[str], message: str, forbidden: list[str]) -> None:
    """Stop when a forbidden word would become public. Prints places, not the words."""
    words = [w.lower() for w in forbidden if w]

    def found(text: str) -> bool:
        return any(word in text.lower() for word in words)

    hits = []
    for name in files:
        path = repo.root / name
        if os.path.lexists(path) and found(name + (os.readlink(path) if path.is_symlink() else "")):
            hits.append("a file name or link target")
        if path.is_file() and not path.is_symlink():
            lines = path.read_text(errors="ignore").splitlines()
            hits += [f"{name}:{number}" for number, line in enumerate(lines, 1) if found(line)]
    if found(repo.git("log", "--format=%B", "origin/main..HEAD") + message):
        hits.append("a commit message")
    # A detail added in one unpushed commit and removed in a later one is still
    # published. Only added lines count: a commit that removes one may go out.
    commits = ("--format=", "--no-renames", "origin/main..HEAD")
    history = repo.git("log", "-p", "-U0", "--text", "--no-color", "--no-ext-diff", *commits)
    names = repo.git("log", "--name-only", "--diff-filter=d", *commits)
    added = [line for line in history.split("\n") if line.startswith("+")]
    if not hits and (found(names) or any(found(line) for line in added)):
        hits.append("an unpushed commit (its diff, though not the final files)")
    if hits:
        raise StopRelease("Production details would become public: " + ", ".join(hits))


def format_files(root: Path, files: list[str]) -> list[str]:
    """Format files however they were edited; returns the ones that changed."""
    existing = [f for f in files if (root / f).is_file()]
    before = {f: (root / f).read_bytes() for f in existing}
    python, styled, scripts = _by_formatter(existing)
    fix = ["check", "-q", "--fix", "--unfixable", "F401", "--exit-zero"]
    _run(root, ".", [".venv/bin/ruff", "format", "-q", "--"], python)
    _run(root, ".", [".venv/bin/ruff", *fix, "--"], python)
    _run(root, "web", ["npx", "prettier", "--log-level=warn", "--write"], styled)
    _run(root, "web", ["npx", "eslint", "--fix", "--no-warn-ignored"], scripts)
    return [f for f in existing if (root / f).read_bytes() != before[f]]


def unformatted(root: Path, files: list[str]) -> str:
    """What the formatters would change, in their words; writes nothing. ESLint's
    findings come from the lint check."""
    python, styled, _ = _by_formatter([f for f in files if (root / f).is_file()])
    found = _run(root, ".", [".venv/bin/ruff", "format", "--check", "--"], python, check=True)
    found += _run(root, "web", ["npx", "prettier", "--list-different"], styled, check=True)
    return "; ".join(found.split("\n")).strip("; ")


def _by_formatter(files: list[str]) -> tuple[list[str], list[str], list[str]]:
    """Python, Prettier and ESLint files, by the same rules as the edit hook."""
    python = [f for f in files if f.endswith(".py")]
    styled = [f"../{f}" for f in files if f.endswith(_PRETTIER) and not f.endswith(_GENERATED)]
    scripts = [f"../{f}" for f in files if f.endswith((".ts", ".tsx")) and f.startswith("web/")]
    return python, styled, [f for f in scripts if not f.endswith("generated-api.ts")]


def _run(root: Path, cwd: str, argv: list[str], files: list[str], *, check: bool = False) -> str:
    if not files:
        return ""
    done = subprocess.run(
        [*argv, *files], cwd=root / cwd, capture_output=True, text=True, check=False
    )
    if done.returncode == 0:
        return ""
    if check and done.returncode == 1:  # 2 is a broken file or tool
        return done.stdout
    raise StopRelease(f"Formatting failed: {(done.stderr or done.stdout)[-1500:]}")


def check_message(message: str) -> None:
    """The commit guard's own pattern (A2): one definition."""
    path = Path(__file__).parents[2] / ".claude/hooks/guard-git.py"
    spec = importlib.util.spec_from_file_location("guard_git", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    pattern: re.Pattern[str] = module._CONVENTIONAL
    subject = message.strip().splitlines()[0] if message.strip() else ""
    if not pattern.match(subject):
        raise StopRelease(f"Commit subject {subject!r} is not `type(scope): description` (A2).")
