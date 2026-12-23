#!/usr/bin/env python3
"""PreToolUse (Bash): keep parallel sessions from clobbering each other's work.

Several agent sessions share one checkout and one machine. A sweeping git
command stages, stashes or discards every session's changes, not just this
one's, so stage and restore explicit paths instead. A file list git made up
(`git add $(git status ...)`, `... | xargs git add`) is the same sweep; a pull
or rebase that autostashes a dirty tree is the same stash; and `pkill -f` stops
the other sessions' servers. Commit messages must follow Conventional Commits
(docs/conventions.md, A1/A2).

shell_words.py splits the command like a shell would, so quoted text, comments
and heredoc bodies never trigger, and git's global options (-C, -c), loops,
wrappers (nice, sudo) and `$(...)` can't hide a call. This is a guardrail
against mistakes, not a sandbox: `bash -c` or `eval` strings aren't inspected.
A command mentioning git that can't be parsed is blocked rather than waved
through.

Exit 2 blocks the tool call and feeds stderr back to the model.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from shell_words import Command, ParseError, Scanner, Word

_ASSIGNMENT = re.compile(r"^([A-Za-z_]\w*)(\+?)=")
# Global options before the subcommand; those listed in _GLOBAL_WITH_VALUE take one
_GLOBAL_WITH_VALUE = {
    *("-C", "-c", "--git-dir", "--work-tree", "--namespace"),
    *("--config-env", "--attr-source", "--super-prefix"),
}
_SWEEPING_PATHSPECS = {".", "./", ":/", ":(top)", "*", ":/*"}

_TYPES = "feat|fix|docs|style|refactor|test|chore|perf|build|ci|revert"
_CONVENTIONAL = re.compile(rf"^({_TYPES})(\([a-z0-9._/-]+\))?!?: \S")

_SIGNAL = re.compile(r"-(\d+|(?!P\d)(SIG)?[A-Z][A-Z0-9]+)$")
_AUTOSTASH_OPTION = re.compile(r"(rebase|merge)\.autostash(?:=(.*))?$", re.IGNORECASE)

_DECLARE = {"export", "declare", "local", "typeset", "readonly"}
_COMMIT_WITH_VALUE = {
    *("-m", "-F", "-C", "-c", "--message", "--file", "--author", "--date"),
    *(
        "--reuse-message",
        "--reedit-message",
        "--trailer",
        "--fixup",
        "--squash",
        "--template",
        "-t",
    ),
}

_KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"}
# Programs that run the command after them, with their options that take a value
_WRAPPERS = {
    "sudo": {"-u", "-g"},
    "nice": {"-n"},
    "env": {"-u", "-C"},
    "xargs": {"-n", "-I", "-P", "-L", "-J", "-R", "-s", "-E", "-d", "-a"},
    "timeout": {"-s", "-k"},
    "gtimeout": {"-s", "-k"},
    "caffeinate": {"-t", "-w"},
    "command": set(),
    "exec": set(),
    "nohup": set(),
    "setsid": set(),
}
# Substitutions that name one thing rather than listing files
_HARMLESS_SOURCES = {"date", "basename", "dirname", "pwd", "git rev-parse"}
# Programs that find processes by name or port
_PROCESS_FINDERS = {"pgrep", "lsof", "ps", "pidof", "fuser", "ss", "netstat"}

_SHARED = (
    "Several sessions share this checkout: stage, restore or discard explicit paths "
    "only (git add <paths>, git checkout <path>), see AGENTS.md 'Parallel sessions'."
)


class Guard:
    """Walks one tool call's commands, remembering variables and the directory."""

    def __init__(self, cwd: str) -> None:
        self.project = os.environ.get("CLAUDE_PROJECT_DIR") or cwd
        # By scope: a `cd` in a subshell or substitution ends with it
        self._directories: dict[tuple[int, ...], str] = {(): cwd}
        self._scope: tuple[int, ...] = ()
        self.variables: dict[str, set[str]] = {}

    @property
    def cwd(self) -> str:
        for end in range(len(self._scope), 0, -1):
            if self._scope[:end] in self._directories:
                return self._directories[self._scope[:end]]
        return self._directories[()]

    def sources(self, word: Word) -> set[str]:
        """The programs whose output a word holds, through variables too."""
        found = set(word.sources)
        for name in word.variables:
            found |= self.variables.get(name, set())
        return found

    def reason(self, command: Command) -> str | None:
        self._scope = command.scope
        words, fed = self._unwrap(command)
        if not words:
            return None
        name = words[0].text.rsplit("/", 1)[-1]
        if name == "cd" and len(words) > 1:
            target = os.path.join(self.cwd, os.path.expanduser(words[1].text))
            self._directories[self._scope] = target
        elif name == "find":
            return self._find_exec(words)
        elif name in {"pkill", "killall", "kill"}:
            return self._kill_reason(name, words[1:], fed)
        elif name == "git":
            return self._git_reason(words, fed, command.stdin)
        return None

    def _unwrap(self, command: Command) -> tuple[list[Word], set[str] | None]:
        """The words from the real program on, and what xargs feeds it (None: no xargs)."""
        words, fed = command.words, None
        while words:
            text = words[0].text
            name = text.rsplit("/", 1)[-1]
            assigned = _ASSIGNMENT.match(text)
            if assigned:
                name = assigned.group(1)
                before = self.variables.get(name, set()) if assigned.group(2) else set()
                self.variables[name] = before | self.sources(words[0])
                words = words[1:]
            elif text in _KEYWORDS:
                words = words[1:]
            elif text == "for" and len(words) > 2:
                listed: set[str] = set()
                for word in words[3:]:
                    listed |= self.sources(word)
                self.variables[words[1].text] = listed
                return [], fed
            elif text in _DECLARE:
                words = _after_options(words[1:], set())
            elif text in {"read", "mapfile", "readarray"}:
                for word in words[1:]:
                    self.variables[word.text] = set(command.upstream)
                return [], fed
            elif name in _WRAPPERS:
                fed = command.upstream if name == "xargs" else fed
                words = _after_options(words[1:], _WRAPPERS[name])
                words = words[1:] if name.endswith("timeout") else words
            else:
                break
        return words, fed

    def _find_exec(self, words: list[Word]) -> str | None:
        for i, word in enumerate(words):
            if word.text in {"-exec", "-execdir", "-ok"}:
                return self.reason(
                    Command([Word("xargs"), *words[i + 1 :]], {"find"}, scope=self._scope)
                )
        return None

    def _kill_reason(self, name: str, args: list[Word], fed: set[str] | None) -> str | None:
        # -STOP and -PIPE are signals, not the options -P and -F
        flags, _ = _flags([a.text for a in args if not _SIGNAL.match(a.text)])
        found = set(fed or ())
        for arg in args:
            found |= self.sources(arg)
        by_name = name == "killall" or (
            name == "pkill" and not flags & {"P", "F", "--parent", "--pidfile"}
        )
        if not by_name and not found & _PROCESS_FINDERS:
            return None
        return (
            f"`{name}` by name, pattern or port stops other sessions' processes too. Stop only "
            "what you started, by its PID (kill <pid>, a PID file such as "
            ".e2e-server-<port>.pid, or `pkill -P <parent pid>`)."
        )

    def _git_reason(self, words: list[Word], fed: set[str] | None, stdin: str | None) -> str | None:
        options, sub, args = _git_call(words[1:])
        if not sub:
            return None
        texts = [a.text for a in args]
        harm = (
            _sweep_reason(sub, texts)
            or self._derived_reason(sub, args, fed)
            or self._autostash_reason(options, sub, texts)
        )
        if harm:
            return f"`git {sub} {' '.join(texts)}`".strip() + f" {harm}. {_SHARED}"
        if sub == "commit" and "--no-edit" not in texts:
            subject = _commit_subject(texts, stdin)
            if subject is not None and not _CONVENTIONAL.match(subject):
                return (
                    f"Commit subject {subject!r} is not Conventional Commits: use "
                    f"`type(scope): description` with type one of {_TYPES.replace('|', ', ')}."
                )
        return None

    def _derived_reason(self, sub: str, args: list[Word], fed: set[str] | None) -> str | None:
        """Paths another program listed: they include every session's files."""
        problem = "takes its file list from another command, so it takes every session's changes"
        if fed is not None and sub in {"add", "stage", "commit", "checkout", "restore", "rm"}:
            return problem
        texts = [a.text for a in args]
        if any(t.startswith("--pathspec-from-file") for t in texts):
            return problem
        if sub == "commit":
            args = _commit_paths(args)
        elif sub in {"checkout", "restore"}:  # elsewhere `$(...)` is a message or a ref
            args = args[texts.index("--") :] if "--" in texts else []
        elif sub not in {"add", "stage"}:
            return None
        for arg in args:
            found = self.sources(arg)
            if found and not (arg.literal and found <= _HARMLESS_SOURCES):
                return problem
        return None

    def _autostash_reason(self, options: list[str], sub: str, args: list[str]) -> str | None:
        if sub not in {"pull", "rebase", "merge"} or "--no-autostash" in args:
            return None
        if {"--continue", "--abort", "--skip", "--quit"} & set(args):
            return None
        if "--autostash" not in args and not self._autostash_set(options, sub):
            return None
        if self._clean(options):
            return None
        return (
            "stashes and re-applies every session's uncommitted changes (--autostash, or the "
            "autoStash git setting). Work in a worktree, or add --no-autostash so git stops "
            "when the update would touch a changed file"
        )

    def _directory(self, options: list[str]) -> str | None:
        """Where git would run, if that is a checkout of this project.

        Another repository's own configuration can start programs, and this
        hook runs before the permission check: it is not opened.
        """
        if any(o.split("=")[0] in {"--git-dir", "--work-tree"} for o in options):
            return None
        where = self.cwd
        for i, option in enumerate(options):
            if option == "-C" and i + 1 < len(options):
                where = os.path.join(where, os.path.expanduser(options[i + 1]))
        return where if _common_dir(where) == _common_dir(self.project) != "" else None

    def _autostash_set(self, options: list[str], sub: str) -> bool:
        # A pull merges or rebases, and which one is also a setting: either counts
        kinds = {"merge": ["merge"], "rebase": ["rebase"]}.get(sub, ["rebase", "merge"])
        return any(self._setting(options, kind) for kind in kinds)

    def _setting(self, options: list[str], kind: str) -> bool:
        given = None
        for option in options:
            # --config-env names a variable, whose value isn't known here: it counts as on
            match = _AUTOSTASH_OPTION.match(option.replace("--config-env=", ""))
            if match and match.group(1).lower() == kind:
                given = match.group(2) or "true"  # git takes the last one
        if given is not None:
            return given.lower() not in {"false", "no", "off", "0"}
        if any(o.split("=")[0] in {"--git-dir", "--work-tree"} for o in options):
            return True  # not looked at, so assume the worst
        where = self._directory(options)
        if where is None:
            return False
        return _git(where, "config", "--bool", f"{kind}.autoStash") == "true"

    def _clean(self, options: list[str]) -> bool:
        """Whether nothing would be stashed; unknown counts as no."""
        where = self._directory(options)
        if where is None:
            return False
        return _git(where, "status", "--porcelain", "--untracked-files=no") == ""


def _common_dir(where: str) -> str:
    found = _git(where, "rev-parse", "--git-common-dir")
    return os.path.realpath(os.path.join(where, found)) if found else ""


def _git(where: str, *args: str) -> str | None:
    """git's output, None when it failed. Never with options of the checked command."""
    argv = ["git", "-C", where, "-c", "core.fsmonitor=false", *args]

    try:
        done = subprocess.run(  # noqa: S603 - fixed git commands
            argv, capture_output=True, text=True, check=False, timeout=5
        )
    except OSError:
        return None
    except subprocess.TimeoutExpired:  # apart: ruff's 3.14 `except A, B` breaks 3.9
        return None
    return done.stdout.strip() if done.returncode == 0 else None


def _after_options(words: list[Word], with_value: set[str]) -> list[Word]:
    while words and words[0].text.startswith("-"):
        words = words[2:] if words[0].text in with_value else words[1:]
    return words


def _git_call(words: list[Word]) -> tuple[list[str], str, list[Word]]:
    """git's global options, the subcommand and its arguments."""
    rest = words
    while rest and rest[0].text.startswith("-"):
        rest = rest[2:] if rest[0].text in _GLOBAL_WITH_VALUE else rest[1:]
    options = [w.text for w in words[: len(words) - len(rest)]]
    return (options, rest[0].text, rest[1:]) if rest else (options, "", [])


def _commit_paths(args: list[Word]) -> list[Word]:
    """The files named in a commit, with or without `--`; not its message."""
    paths, i = [], 0
    while i < len(args):
        text = args[i].text
        if text == "--":
            return [*paths, *args[i + 1 :]]
        if re.match(r"-[a-zA-Z]*[mFCct]$", text) or text in _COMMIT_WITH_VALUE:
            i += 1
        elif not text.startswith("-"):
            paths.append(args[i])
        i += 1
    return paths


def _flags(args: list[str]) -> tuple[set[str], list[str]]:
    """Short flags (clusters expanded), long flags, and the positional arguments."""
    flags: set[str] = set()
    positional: list[str] = []
    after_double_dash = False
    for arg in args:
        if after_double_dash or not arg.startswith("-") or arg == "-":
            positional.append(arg)
        elif arg == "--":
            after_double_dash = True
        elif arg.startswith("--"):
            flags.add(arg.split("=", 1)[0])
        else:
            flags.update(arg[1:])
    return flags, positional


def _sweep_reason(sub: str, args: list[str]) -> str | None:
    flags, positional = _flags(args)
    pathspec_sweeps = bool(_SWEEPING_PATHSPECS & set(positional))
    if sub in {"add", "stage"} and (flags & {"A", "u", "--all", "--update"} or pathspec_sweeps):
        return "stages every session's changes"
    if sub == "commit" and flags & {"a", "--all"}:
        return "commits every session's changes"
    if sub == "stash" and (not positional or positional[0] not in {"list", "show"}):
        return "stashes (and hides) every session's changes"
    if sub in {"checkout", "restore"} and pathspec_sweeps:
        return "discards every session's changes"
    if sub == "reset" and "--hard" in flags:
        return "discards every session's changes"
    if sub == "clean" and flags & {"f", "--force"}:
        return "deletes every session's new files"
    return None


def _commit_subject(args: list[str], stdin: str | None) -> str | None:
    """The commit's subject line; None when git would take it from elsewhere."""
    for i, arg in enumerate(args):
        if arg in {"-m", "--message", "-F", "--file"} and i + 1 < len(args):
            value = args[i + 1]
        elif arg.startswith("--message=") or arg.startswith("--file="):
            value = arg.split("=", 1)[1]
        elif arg.startswith("-m") and len(arg) > 2 and not arg.startswith("--"):
            value = arg[2:]
        else:
            continue
        if arg.startswith(("-F", "--file")):
            if value != "-":
                return None  # a message file: can't see it
            value = stdin or ""
        lines = [line.strip() for line in value.splitlines() if line.strip()]
        return lines[0] if lines else ""
    return None


def check(command: str, cwd: str = ".") -> str | None:
    """Why the command must not run, or None when it may."""
    if not re.search(r"\bgit\b|kill", command):
        return None
    scanner = Scanner(command)
    try:
        scanner.scan()
    except ParseError as e:
        return f"Couldn't parse this command to check its git calls ({e}); simplify it."
    guard = Guard(cwd)
    for found in scanner.commands:
        reason = guard.reason(found)
        if reason:
            return reason
    return None


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    command = (payload.get("tool_input") or {}).get("command")
    if payload.get("tool_name") != "Bash" or not isinstance(command, str):
        return 0
    try:
        reason = check(command, payload.get("cwd") or os.getcwd())
    except Exception as e:  # noqa: BLE001 - exit 1 would let the command through
        reason = f"The guard failed on this git or kill command ({e!r}); simplify it."
    if reason:
        print(reason, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
