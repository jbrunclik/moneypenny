"""Split a shell command into the simple commands it runs, for guard-git.py.

Only as much shell as the guard needs: quotes, escapes, comments, heredocs,
redirections, `$(...)`, backticks, pipes and separators. What it keeps is where
a word came from: the programs whose output it holds (`sources`), so
`git add $(git status ...)` differs from `git add src/app.py`, while the same
text inside quotes, a comment or a heredoc body is only text.

Runs on macOS's own Python 3.9 (Claude Code may start hooks with it).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field


class ParseError(Exception):
    pass


@dataclass
class Word:
    text: str = ""
    # Programs whose output is part of this word: {"git status", "awk"}
    sources: set[str] = field(default_factory=set)
    # Unquoted or double-quoted $NAME references
    variables: set[str] = field(default_factory=set)
    literal: bool = False  # has text of its own besides substitutions


@dataclass
class Command:
    words: list[Word]
    upstream: set[str]  # programs earlier in the same pipeline
    stdin: str | None = None  # the body of its heredoc
    fed_by: set[str] = field(default_factory=set)  # what `< <(...)` runs
    # The subshells and substitutions it runs in, outermost first: a `cd` ends with them
    scope: tuple[int, ...] = ()


_VARIABLE = re.compile(r"\$([A-Za-z_]\w*)")
_BRACED = re.compile(r"\$\{[#!]?([A-Za-z_]\w*)?")
_REDIRECT = re.compile(r"\d*(?:&>>?|>>|>\||>&|<&|<>|>|<(?!<))")
_HEREDOC = re.compile(r"\d*<<(-?)[ \t]*(?:'([^'\n]*)'|\"([^\"\n]*)\"|\\?([^\s;&|<>()'\"]+))")
_ARRAY = re.compile(r"\w+\+?=$")
_SEPARATORS = ";&|\n()"


def program(words: list[Word]) -> str:
    """The program a command runs; with its subcommand for git."""
    names = [w.text for w in words if "=" not in w.text.split("/")[0]]
    if not names:
        return ""
    name = names[0].rsplit("/", 1)[-1]
    if name == "git":
        return " ".join(["git", *[n for n in names[1:] if not n.startswith("-")][:1]])
    return name


def _feed_loop(found: list[Command], upstream: set[str]) -> None:
    """`while read f; do ...; done < <(git status)`: the end feeds the whole loop."""
    depth = 1
    for command in reversed(found):
        words = [w.text for w in command.words if w.text != "do"]
        depth += {"done": 1, "while": -1, "until": -1, "for": -1}.get("".join(words[:1]), 0)
        command.upstream |= upstream
        if depth == 0:
            return


class Scanner:
    def __init__(self, source: str) -> None:
        self.s = source
        self.i = 0
        self.commands: list[Command] = []
        self._heredocs: list[tuple[str, bool, Command]] = []
        self._scope: tuple[int, ...] = ()
        self._scopes = 0
        # What is open in the current substitution: "(" or "case", innermost last
        self._open: list[str] = []

    def _enter(self) -> None:
        self._scopes += 1
        self._scope = (*self._scope, self._scopes)

    def scan(self, end: str = "") -> list[Command]:
        """Commands up to the closing `end` character (or the end of input)."""
        found: list[Command] = []
        current = Command([], set(), scope=self._scope)
        while True:
            self._blanks()
            if self.i >= len(self.s):
                if end:
                    raise ParseError(f"no closing {end}")
                break
            char = self.s[self.i]
            if char == end and not self._open:
                self.i += 1
                break
            if char in _SEPARATORS:
                current = self._separator(char, current, found)
            elif not self._redirection(current):
                start = self.i
                current.words.append(self._word(end))
                if self.i == start:
                    raise ParseError(f"unexpected {char}")
        if self._heredocs and not end:
            raise ParseError("heredoc is never closed")
        self._finish(current, found)
        return found

    def _finish(self, command: Command, found: list[Command]) -> None:
        if command.words and command.words[0].text == "done":
            _feed_loop(found, command.fed_by)
        command.upstream |= command.fed_by
        if command.words:
            found.append(command)
            self.commands.append(command)

    def _separator(self, char: str, current: Command, found: list[Command]) -> Command:
        shared = set(current.upstream)  # not what only this command reads
        self._finish(current, found)
        self._track_case(current)
        double = self.s[self.i : self.i + 2]
        self.i += 2 if double in {"&&", "||", ";;", "|&"} else 1
        if char == "\n":
            self._read_heredocs()
        if char == "|" and double != "||":
            upstream = current.upstream | {program(current.words)}
            return Command([], upstream, scope=self._scope)
        if char == "(":
            self._enter()
            self._open.append(char)
        elif char == ")" and self._open[-1:] == ["("]:  # else it ends a `case` pattern
            self._scope = self._scope[:-1]
            self._open.pop()
        elif char == ")" and not self._open:
            raise ParseError("unexpected )")
        # Inside a loop or group fed by a pipe, every command sees that input
        return Command([], shared, scope=self._scope)

    def _track_case(self, command: Command) -> None:
        # `then case x in` and `a) case x in` start one too; `echo case` does not
        words = [w.text for w in command.words]
        while words and words[0] in {"then", "else", "do", "if", "while", "until", "!", "{"}:
            words = words[1:]
        if words[:1] == ["case"]:
            self._open.append("case")
            words = words[3:]  # `in esac` on one line, or the first pattern
        if words[:1] == ["esac"] and self._open[-1:] == ["case"]:
            self._open.pop()

    def _blanks(self) -> None:
        while self.i < len(self.s):
            if self.s[self.i] in " \t\r":
                self.i += 1
            elif self.s.startswith("\\\n", self.i):
                self.i += 2
            elif self.s[self.i] == "#":
                newline = self.s.find("\n", self.i)
                self.i = len(self.s) if newline < 0 else newline
            else:
                return

    def _redirection(self, command: Command) -> bool:
        heredoc = _HEREDOC.match(self.s, self.i)
        if heredoc and not self.s.startswith("<<<", self.i):
            self.i = heredoc.end()
            delimiter = next(g for g in heredoc.groups()[1:] if g is not None)
            self._heredocs.append((delimiter, heredoc.group(1) == "-", command))
            return True
        if self.s.startswith("<<<", self.i):
            self.i += 3
        elif self.s.startswith(("<(", ">("), self.i):
            return False
        else:
            match = _REDIRECT.match(self.s, self.i)
            if not match:
                return False
            self.i = match.end()
        self._blanks()
        if self.i < len(self.s) and self.s[self.i] not in _SEPARATORS:
            # `< <(git status)` feeds the command like a pipe does
            command.fed_by |= self._word("").sources
        return True

    def _read_heredocs(self) -> None:
        pending, self._heredocs = self._heredocs, []
        for delimiter, strip_tabs, command in pending:
            body = []
            while True:
                if self.i >= len(self.s):
                    raise ParseError(f"heredoc {delimiter} is never closed")
                stop = self.s.find("\n", self.i)
                stop = len(self.s) if stop < 0 else stop
                line = self.s[self.i : stop]
                line = line.lstrip("\t") if strip_tabs else line
                if line == delimiter:
                    self.i = stop  # its newline still ends the command
                    break
                body.append(line)
                self.i = stop + 1
            command.stdin = "\n".join(body)

    def _word(self, end: str) -> Word:
        word = Word()
        while self.i < len(self.s):
            char = self.s[self.i]
            if self.s.startswith(("<(", ">("), self.i):
                self.i += 2
                self._nested(word, ")")
            elif char == "(" and _ARRAY.match(word.text):
                self._array(word)
            elif char in " \t\r<>" or char in _SEPARATORS or (end and char == end):
                break
            elif char == "'" or self.s.startswith("$'", self.i):
                self._single_quoted(word, ansi=char == "$")
            elif char == '"':
                self._double_quoted(word)
            elif char == "\\":
                word.text += self.s[self.i + 1 : self.i + 2].replace("\n", "")
                word.literal = True
                self.i += 2
            elif not self._expansion(word):
                word.text += char
                word.literal = True
                self.i += 1
        return word

    def _array(self, word: Word) -> None:
        """`name=(a b $(c))`: one word with everything its items came from."""
        self.i += 1
        while True:
            self._blanks()
            if self.i >= len(self.s):
                raise ParseError("no closing )")
            if self.s[self.i] == ")":
                self.i += 1
                return
            start = self.i
            item = self._word(")")
            word.sources |= item.sources
            word.variables |= item.variables
            if self.i == start:
                if self.s[self.i] != "\n":
                    raise ParseError(f"unexpected {self.s[self.i]} in an array")
                self.i += 1

    def _single_quoted(self, word: Word, *, ansi: bool) -> None:
        start = self.i = self.i + (2 if ansi else 1)
        while self.i < len(self.s) and self.s[self.i] != "'":
            self.i += 2 if ansi and self.s[self.i] == "\\" else 1
        if self.i >= len(self.s):
            raise ParseError("no closing quotation")
        word.text += self.s[start : self.i]
        word.literal = True
        self.i += 1

    def _double_quoted(self, word: Word) -> None:
        self.i += 1
        while self.i < len(self.s):
            char = self.s[self.i]
            if char == '"':
                self.i += 1
                return
            if char == "\\":
                word.text += self.s[self.i + 1 : self.i + 2]
                self.i += 2
            elif not self._expansion(word):
                word.text += char
                word.literal = True
                self.i += 1
        raise ParseError("no closing quotation")

    def _expansion(self, word: Word) -> bool:
        """Consume `$(...)`, backticks, `$((...))` or `$NAME` at the cursor."""
        if self.s.startswith("$((", self.i):
            self.i += 3
            self._until("))", word)
            return True
        braced = _BRACED.match(self.s, self.i)
        if braced:
            if braced.group(1):
                word.variables.add(braced.group(1))
            word.text += braced.group(0)
            self.i = braced.end()
            self._until("}", word)
            return True
        if self.s.startswith("$(", self.i):
            self.i += 2
            self._nested(word, ")")
            return True
        if self.s[self.i] == "`":
            self.i += 1
            self._nested(word, "`")
            return True
        match = _VARIABLE.match(self.s, self.i)
        if match:
            word.variables.add(match.group(1))
            word.text += match.group(0)
            self.i = match.end()
            return True
        return False

    def _until(self, end: str, word: Word) -> None:
        """The inside of `$((...))` or `${...}`: text, and any substitution in it."""
        depth = 0
        while depth or not self.s.startswith(end, self.i):
            if self.i >= len(self.s):
                raise ParseError(f"no closing {end}")
            if end == "))":
                depth += {"(": 1, ")": -1}.get(self.s[self.i], 0)
            if self.s[self.i] == "\\":
                self.i += 2
            elif not self._expansion(word):
                word.text += self.s[self.i]
                self.i += 1
        self.i += len(end)
        word.text += end

    def _nested(self, word: Word, end: str) -> None:
        start, scope, opened = self.i, self._scope, self._open
        self._open = []
        outer, self._heredocs = self._heredocs, []
        self._enter()
        inner = self.scan(end)
        self._heredocs, self._scope, self._open = outer, scope, opened
        if len(inner) == 1 and program(inner[0].words) == "cat" and inner[0].stdin is not None:
            word.text += inner[0].stdin  # "$(cat <<'EOF' ... EOF)" is just that text
            word.literal = True
            return
        word.text += f"$({self.s[start : self.i - 1]})"
        for command in inner:
            word.sources |= command.upstream | {program(command.words)}
            for part in command.words:
                word.sources |= part.sources
                word.variables |= part.variables
