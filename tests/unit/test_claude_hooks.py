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


@pytest.mark.parametrize(
    "command",
    [
        "git add $(git status --porcelain | awk '{print $2}')",
        'git add "$(git diff --name-only)"',
        "git add `git ls-files -m`",
        "git add -- $(cat files.txt)",
        "git status --short | awk '{print $2}' | xargs git add",
        "git ls-files -mo | xargs -0 git add --",
        "git diff --name-only | xargs -n 1 -I {} git -C web add {}",
        "cat list | xargs env FOO=1 git add",
        "git diff --name-only -z | git add --pathspec-from-file=- --pathspec-file-nul",
        "find . -name '*.py' -exec git add {} +",
        'for f in $(git diff --name-only); do git add "$f"; done',
        "git diff --name-only | while read -r f; do git add $f; done",
        "FILES=$(git diff --name-only) && git add $FILES",
        "if true; then git add -A; fi",
        "git status | xargs git commit -m 'fix: x' --",
        "echo $(git add -A)",
        'echo "$(git add -A)"',
        "git stage -A",
        "export F=$(git status -s); git add $F",
        'f=($(git diff --name-only)); git add "${f[@]}"',
        "declare -a f=(\n a\n $(git ls-files -m)\n); git add ${f[@]}",
        'mapfile -t f < <(git status -s); git add "${f[@]}"',
        'git commit -m "fix: x" $(git diff --name-only)',
        "xargs git add < <(git diff --name-only)",
        'f=(a.py); f+=($(git diff --name-only)); git add "${f[@]}"',
        "F=$(git status -s); F+=' b'; git add $F",
        "while read -r f; do git add $f; done < <(git diff --name-only)",
        "while read -r d; do for x in 1 2; do ls; done; git add $d; done < <(git status -s)",
        # A comment ends at its line, not at the command's
        "ls # list\ngit add -A",
        "cat <<'EOF'\nx\nEOF\ngit add -A",
        "git checkout -- $(git diff --name-only)",
    ],
)
def test_derived_staging_is_blocked(command: str) -> None:
    """A list git (or find) made up is `add -A` by another name: it held other
    sessions' files 51 times in six weeks."""
    result = _run(command)
    assert result.returncode == 2, command
    assert "session" in result.stderr


@pytest.mark.parametrize(
    "command",
    [
        "pkill -f e2e-server",
        "pkill -9 -f 'playwright test'",
        "pkill -lf node",
        "pkill --full node",
        "killall node",
        "killall -9 Python",
        "sleep 1; pkill -f vite",
        "sudo pkill -f vite",
        "nice -n 10 pkill -f vite",
        "pgrep -f vite | xargs kill",
        "kill $(pgrep -f vite)",
        "kill -9 `lsof -ti:8001`",
        "lsof -tiTCP:8001 | xargs kill -9",
        "/usr/bin/pkill -f vite",
        "if true; then pkill -f vite; fi",
        "(pkill -f vite)",
        # The P and F in a signal's name are not -P and -F
        "pkill -STOP node",
        "pkill -SIGPIPE node",
        "pkill -9 node",
        "echo ${X:-$(pkill -f vite)}",
        "echo $(( $(pkill -f vite) + 1 ))",
    ],
)
def test_killing_by_name_or_port_is_blocked(command: str) -> None:
    result = _run(command)
    assert result.returncode == 2, command
    assert "PID" in result.stderr


@pytest.mark.parametrize(
    "command",
    [
        "git commit -m 'fix(hooks): block pkill -f and git pull --autostash'",
        'git commit -m "fix(hooks): block xargs git add and git add \\$(git status)"',
        "git commit -q -F - <<'EOF'\nfix(x): y\n\npkill -f node; git add $(git status)\nEOF",
        "cat > notes.md <<'EOF'\ngit status | xargs git add\npkill -f node\nEOF",
        "cat > notes.md <<EOF\nkillall node\nEOF",
        "echo 'pkill -f node'",
        'echo "run pkill -f node by hand"',
        "echo 'git add $(git status)'",
        "rg 'pkill -f' .claude",
        "grep -rn 'xargs git add' docs",
        "ls # pkill -f node",
        "kill 12345",
        "kill -9 $SERVER_PID",
        "kill $(cat .e2e-server-8011.pid)",
        "pgrep -f vite",
        "pkill -P 12345",
        "pkill -TERM -P12345",
        "pkill --parent 12345",
        "echo ${HOME%/*} ${#X} ${Y:-a}; git status",
        "pkill -F server.pid",
        "git ls-files | xargs wc -l",
        "git diff --name-only | xargs git diff --",
        "git add src/app.py && echo $(git status --short)",
        'for f in a.py b.py; do git add "$f"; done',
        "git log --format='%h' | while read -r h; do git show $h; done",
        "rm -f 'a (copy).txt'",
        'f=(a.py "b c.py"); git add "${f[@]}"',
        "export X=1; git add src/app.py",
        "while read -r l; do echo $l; done < <(ps aux); read pid < server.pid; kill $pid",
        'while read -r l; do echo $l; done < <(git diff); read x < v.txt; git add "docs/$x.md"',
        "git commit --reuse-message $(git log -1 --format=%H)",
        "for f in a.py; do git add $f; done; while read -r x; do ls $x; done < <(git status)",
        'git commit -qm "fix(x): $(git rev-parse HEAD) y" -- a.py',
        'git commit -m "fix(x): $(git diff --stat)" --author "$(git config user.name)" a.py',
        "echo $((1 + 2)) && git add src/app.py",
        'git add "docs/reviews/$(date +%F).md"',
        'git add "$(git rev-parse --show-toplevel)/src/app.py"',
        "git commit -m \"$(cat <<'EOF'\nfix(x): y\n\nNever pkill -f or git add -A.\nEOF\n)\"",
        "python3 - <<'EOF'\nprint('git add -A')\nEOF\ngit status",
        "grep -c '<<<<<<< HEAD' src/app.py && git status",
        "cat <<< 'git add -A' && git status",
        "git log 2>&1 | head -5; git show $(git merge-base HEAD main)",
        "git checkout $(git rev-parse HEAD~1) -- src/app.py",
    ],
)
def test_the_words_alone_do_not_trigger(command: str) -> None:
    result = _run(command)
    assert result.returncode == 0, (command, result.stderr)


def _repo(path: Path, *, autostash: bool, dirty: bool) -> Path:
    path.mkdir()
    for args in (
        ["init", "-q"],
        ["config", "rebase.autoStash", str(autostash).lower()],
        ["config", "pull.rebase", "true"],
    ):
        subprocess.run(["git", "-C", str(path), *args], check=True)
    (path / "f").write_text("one")
    subprocess.run(["git", "-C", str(path), "add", "f"], check=True)
    subprocess.run(
        ["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "f"],
        check=True,
    )
    if dirty:
        (path / "f").write_text("two")
    return path


def _run_in(cwd: Path, command: str) -> subprocess.CompletedProcess[str]:
    payload = {"tool_name": "Bash", "cwd": str(cwd), "tool_input": {"command": command}}
    return subprocess.run(  # fixed interpreter and hook path
        [sys.executable, str(_HOOK)],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.mark.parametrize(
    ("command", "autostash", "dirty", "blocked"),
    [
        ("git pull --autostash", False, True, True),
        ("git pull --rebase --autostash origin main", False, True, True),
        ("git rebase --autostash main", False, True, True),
        ("git merge --autostash main", False, True, True),
        ("git -c rebase.autoStash=true pull --rebase", False, True, True),
        ("git -c rebase.autostash=false -c rebase.autostash=true pull", False, True, True),
        ("git -c rebase.autostash=2 pull", False, True, True),
        ("git -c rebase.autostash=false pull", True, True, False),
        ("git --git-dir=.git pull", False, True, True),
        ("git --config-env rebase.autostash=X pull", False, True, True),
        ("git --config-env=rebase.autostash=X pull", False, True, True),
        ("git -c merge.autostash=true pull", False, True, True),
        ("git -c merge.autostash=true rebase main", False, True, False),
        ("(case x in a) echo;; esac; echo $(( (1 + (2)) ))); git pull", True, True, True),
        # The setting stashes without the flag
        ("git pull", True, True, True),
        ("git pull --rebase", True, True, True),
        ("git rebase origin/main", True, True, True),
        ("git fetch && git pull", True, True, True),
        # Nothing to stash, or nothing that stashes
        ("git pull --autostash", True, False, False),
        ("git pull", True, False, False),
        ("git pull", False, True, False),
        ("git pull --no-autostash", True, True, False),
        ("git pull --ff-only --no-autostash", True, True, False),
        ("git rebase --continue", True, True, False),
        ("git rebase --abort", True, True, False),
        ("git commit -m 'docs: why git pull --autostash is blocked'", True, True, False),
    ],
)
def test_autostash_on_a_dirty_tree_is_blocked(
    tmp_path: Path, command: str, autostash: bool, dirty: bool, blocked: bool
) -> None:
    """A pull stashed and re-applied 23 of another session's files (Dec 16 2026)."""
    repo = _repo(tmp_path / "repo", autostash=autostash, dirty=dirty)
    result = _run_in(repo, command)
    assert result.returncode == (2 if blocked else 0), result.stderr
    if blocked:
        assert "stash" in result.stderr


def test_autostash_looks_at_the_directory_git_runs_in(tmp_path: Path) -> None:
    dirty = _repo(tmp_path / "dirty", autostash=True, dirty=True)
    clean = tmp_path / "clean"
    subprocess.run(["git", "-C", str(dirty), "worktree", "add", "-q", str(clean)], check=True)
    # A cd inside a subshell or a substitution ends with it
    assert _run_in(dirty, f"(cd {clean}); git pull").returncode == 2
    assert _run_in(dirty, f"x=$(cd {clean} && pwd); git pull").returncode == 2
    assert _run_in(dirty, f"(cd {clean} && git pull)").returncode == 0
    # The bracket after a case pattern closes neither a subshell nor a substitution
    case = f"case x in y) echo;; *) cd {clean};; esac"
    assert _run_in(dirty, f"({case}; git pull)").returncode == 0
    assert _run_in(dirty, f"({case}); git pull").returncode == 2
    assert _run_in(dirty, f"x=$({case}); git pull").returncode == 2
    assert _run_in(dirty, f"case x in (y) (cd {clean});; esac; git pull").returncode == 2
    assert _run_in(clean, f"(cd {dirty} && find . -name x -exec git pull \\;)").returncode == 2
    assert _run_in(clean, f"git -C {dirty} pull").returncode == 2
    assert _run_in(clean, f"cd {dirty} && git pull").returncode == 2
    assert _run_in(dirty, f"cd {clean} && git pull").returncode == 0


@pytest.mark.parametrize(
    "command",
    [
        "git -c core.fsmonitor={probe} pull",
        "git -c core.fsmonitor={probe} pull --autostash",
        "git --exec-path={probe} pull",
    ],
)
def test_the_guard_runs_nothing_from_the_command_it_judges(tmp_path: Path, command: str) -> None:
    """The hook runs before the permission check: what the command would start
    must not start here."""
    repo = _repo(tmp_path / "repo", autostash=True, dirty=True)
    probe = tmp_path / "probe.sh"
    probe.write_text(f"#!/bin/sh\ntouch {tmp_path}/ran\n")
    probe.chmod(0o755)
    _run_in(repo, command.format(probe=probe))
    assert not (tmp_path / "ran").exists()


def test_an_unrelated_repository_is_not_opened(tmp_path: Path) -> None:
    """Its git config could run programs; only this project's checkouts are looked at."""
    project = _repo(tmp_path / "project", autostash=False, dirty=False)
    foreign = _repo(tmp_path / "foreign", autostash=True, dirty=True)
    probe = tmp_path / "probe.sh"
    probe.write_text(f"#!/bin/sh\ntouch {tmp_path}/ran\ncat\n")
    probe.chmod(0o755)
    (foreign / ".gitattributes").write_text("* filter=x\n")
    subprocess.run(["git", "-C", str(foreign), "config", "filter.x.clean", str(probe)], check=True)
    assert _run_in(project, f"git -C {foreign} pull").returncode == 0
    assert _run_in(project, f"git -C {foreign} pull --autostash").returncode == 2
    assert not (tmp_path / "ran").exists()


def test_an_unknown_tree_state_blocks(tmp_path: Path) -> None:
    repo = _repo(tmp_path / "repo", autostash=True, dirty=False)
    (repo / ".git" / "index").write_text("broken")
    assert _run_in(repo, "git pull").returncode == 2


@pytest.mark.parametrize("command", ["cat <<''\nx\n\ngit add -A", "git status <<", "git <<<"])
def test_odd_heredocs_end(command: str) -> None:
    """An empty delimiter once kept the scanner in place for ever."""
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    subprocess.run([sys.executable, str(_HOOK)], input=payload, text=True, timeout=5, check=False)


def test_an_empty_heredoc_delimiter_hides_nothing() -> None:
    assert _run("cat <<''\nx\n\ngit add -A").returncode == 2


@pytest.mark.skipif(not Path("/usr/bin/python3").exists(), reason="no system Python here")
def test_the_guard_runs_on_the_system_python() -> None:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": "pkill -f vite"}})
    result = subprocess.run(  # fixed interpreter and hook path
        ["/usr/bin/python3", str(_HOOK)], input=payload, capture_output=True, text=True, check=False
    )
    assert result.returncode == 2, result.stderr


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
