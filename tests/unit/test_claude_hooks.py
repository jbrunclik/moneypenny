"""The Claude Code hooks in .claude/hooks/ (agents are the main contributors).

guard-git.py protects parallel sessions sharing one checkout: a sweeping git
command (add -A, commit -a, stash, checkout .) takes or discards another
session's work. It also holds commits to Conventional Commits.
"""

import importlib.util
import json
import os
import subprocess
import sys
from datetime import date
from pathlib import Path
from types import ModuleType

import pytest

_HOOK = Path(__file__).parents[2] / ".claude" / "hooks" / "guard-git.py"


def _run(command: str) -> subprocess.CompletedProcess[str]:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    return subprocess.run(  # fixed interpreter and hook path
        [sys.executable, str(_HOOK)], input=payload, capture_output=True, text=True, check=False
    )


@pytest.mark.parametrize(
    "command",
    [
        "git add -A",
        "git add .",
        "git add --all && git commit -m 'fix: x'",
        "git add -u",
        "cd web && git add . ",
        "git commit -am 'fix: x'",
        "git commit -a -m 'fix: x'",
        "git stash",
        "git stash -q -- src/app.py",
        "git checkout -- .",
        "git checkout .",
        "git restore .",
        "git reset --hard",
        "git reset --hard origin/main",
        "git clean -fd",
        "git clean --force",
        "git -C web add -A",
        "git -c core.autocrlf=false commit -am 'fix: x'",
        "git --no-pager add --all",
        "git add -Av",
        "git add -- .",
        "git add ':/'",
        "git restore --staged -- .",
        "FOO=1 git stash",
    ],
)
def test_sweeping_commands_are_blocked(command: str) -> None:
    result = _run(command)
    assert result.returncode == 2, command
    assert "parallel" in result.stderr.lower() or "session" in result.stderr.lower()


@pytest.mark.parametrize(
    "command",
    [
        "git add src/app.py tests/unit/test_app.py",
        "git add web/src/utils/markdown.ts && git status --short",
        "git checkout src/db/models/planner.py",
        "git commit --amend --no-edit",
        "git stash list",
        "git status && git diff --stat",
        "ls -la .",
        "echo 'git add -A is blocked'",
    ],
)
def test_targeted_commands_pass(command: str) -> None:
    assert _run(command).returncode == 0, command


@pytest.mark.parametrize(
    "command",
    [
        "git commit -m 'fix(planner): one planner per user'",
        'git commit -q -m "docs: update index"',
        "git commit -q -F - <<'EOF'\nrefactor(evals): split _run_case\n\nBody mentions git add -A.\nEOF",
        "git commit -m 'feat!: drop the v1 API'",
    ],
)
def test_conventional_messages_pass(command: str) -> None:
    assert _run(command).returncode == 0, command


@pytest.mark.parametrize(
    "command",
    [
        "git commit -m 'Fixed the planner'",
        "git commit -m 'update stuff'",
        "git commit -F - <<'EOF'\nAdd a feature\n\nbody\nEOF",
        "git commit -m 'feature(ui): new thing'",
    ],
)
def test_non_conventional_messages_are_blocked(command: str) -> None:
    result = _run(command)
    assert result.returncode == 2, command
    assert "Conventional Commits" in result.stderr


def test_each_heredoc_belongs_to_its_own_command() -> None:
    """The commit message is the commit's heredoc, not an earlier one."""
    script = "python3 - <<'EOF'\nprint('x')\nEOF\n"
    good = script + "git commit -q -F - <<'EOF'\nfix(x): y\nEOF"
    bad = script + "git commit -q -F - <<'EOF'\nmade some changes\nEOF"
    assert _run(good).returncode == 0
    assert _run(bad).returncode == 2


def test_no_edit_elsewhere_does_not_skip_the_message_check() -> None:
    result = _run("git commit -m 'bad message' && echo --no-edit")
    assert result.returncode == 2


def test_an_unparsable_git_command_is_blocked() -> None:
    result = _run("git commit -m 'fix: unbalanced")
    assert result.returncode == 2
    assert "parse" in result.stderr


def test_non_bash_payloads_pass() -> None:
    payload = json.dumps({"tool_name": "Edit", "tool_input": {"file_path": "x"}})
    result = subprocess.run(  # fixed interpreter and hook path
        [sys.executable, str(_HOOK)], input=payload, capture_output=True, text=True, check=False
    )
    assert result.returncode == 0


# review-due.py: the session-start line saying the regular review is due
# (docs/superpowers/specs/2026-12-09-regular-review-prompt-design.md)

_REVIEW_HOOK = Path(__file__).parents[2] / ".claude" / "hooks" / "review-due.py"
TODAY = date(2026, 12, 9)


def _review_hook() -> ModuleType:
    spec = importlib.util.spec_from_file_location("review_due", _REVIEW_HOOK)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _due(folder: Path, *names: str) -> str | None:
    folder.mkdir(exist_ok=True)
    for name in names:
        (folder / name).touch()
    message: str | None = _review_hook().due_message(folder, TODAY)
    return message


def test_silent_without_the_folder(tmp_path: Path) -> None:
    assert _review_hook().due_message(tmp_path / "missing", TODAY) is None


def test_no_report_yet(tmp_path: Path) -> None:
    message = _due(tmp_path / "r")
    assert message is not None
    assert "no regular review recorded yet" in message
    assert "/product-review" in message


def test_nothing_due(tmp_path: Path) -> None:
    assert _due(tmp_path / "r", "2026-12-05-weekly.md", "2026-11-20-monthly.md") is None


def test_weekly_due_after_seven_days(tmp_path: Path) -> None:
    message = _due(tmp_path / "r", "2026-12-02-weekly.md", "2026-11-20-monthly.md")
    assert message is not None
    assert "weekly" in message and "Dec 2" in message and "7 days ago" in message
    assert "monthly is due" not in message


def test_a_monthly_counts_as_a_weekly(tmp_path: Path) -> None:
    assert _due(tmp_path / "r", "2026-12-05-monthly.md") is None


def test_monthly_due_after_thirty_days(tmp_path: Path) -> None:
    message = _due(tmp_path / "r", "2026-12-06-weekly.md", "2026-11-09-monthly.md")
    assert message is not None
    assert "monthly" in message and "/product-review monthly" in message


def test_partial_reports_do_not_count(tmp_path: Path) -> None:
    message = _due(
        tmp_path / "r",
        "2026-12-08-weekly-partial.md",
        "2026-12-01-weekly.md",
        "2026-11-20-monthly.md",
    )
    assert message is not None
    assert "weekly" in message and "Dec 1" in message and "Dec 8" in message


def test_only_partial_reports(tmp_path: Path) -> None:
    message = _due(tmp_path / "r", "2026-12-08-weekly-partial.md")
    assert message is not None
    assert "no full regular review recorded yet" in message


def test_stray_and_future_files_are_ignored(tmp_path: Path) -> None:
    clean = _due(tmp_path / "a", "2026-12-02-weekly.md", "2026-11-20-monthly.md")
    noisy = _due(
        tmp_path / "b",
        "notes.md",
        ".DS_Store",
        "2026-13-01-weekly.md",
        "2027-01-01-weekly.md",
        "2026-12-02-weekly.md",
        "2026-11-20-monthly.md",
    )
    assert noisy is not None and noisy == clean


def test_main_never_fails(tmp_path: Path) -> None:
    not_a_folder = tmp_path / "file"
    not_a_folder.write_text("x")
    result = subprocess.run(  # fixed interpreter and hook path
        [sys.executable, str(_REVIEW_HOOK)],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "MONEYPENNY_REVIEWS_DIR": str(not_a_folder)},
    )
    assert (result.returncode, result.stdout) == (0, "")


@pytest.mark.skipif(not Path("/usr/bin/python3").exists(), reason="no system Python here")
def test_runs_on_the_system_python(tmp_path: Path) -> None:
    """Claude Code may start the hook with macOS's own python3 (3.9), not Homebrew's."""
    result = subprocess.run(  # fixed interpreter and hook path
        ["/usr/bin/python3", str(_REVIEW_HOOK)],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "MONEYPENNY_REVIEWS_DIR": str(tmp_path)},
    )
    assert result.returncode == 0, result.stderr
    assert "no regular review recorded yet" in result.stdout


def test_main_survives_an_unreadable_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    hook = _review_hook()

    def refuse(_self: Path) -> None:
        raise PermissionError("denied")

    monkeypatch.setenv("MONEYPENNY_REVIEWS_DIR", str(tmp_path))
    monkeypatch.setattr(Path, "iterdir", refuse)
    with pytest.raises(SystemExit) as stopped:
        hook.main()
    assert (stopped.value.code, capsys.readouterr().out) == (0, "")


def test_the_review_line_comes_only_at_startup() -> None:
    """Not again on resume or after a compaction - it is mentioned once a session."""
    settings = json.loads((_REVIEW_HOOK.parents[1] / "settings.json").read_text())
    [entry] = settings["hooks"]["SessionStart"]
    assert entry["matcher"] == "startup"
