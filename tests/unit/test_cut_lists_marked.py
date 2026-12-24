"""Rule B13: a tool that keeps only part of a list or text says so.

A result cut at a limit reads as everything there is: "how many runs this
month?" answered 10 of 25, a 41-page PDF was reported checked. 23 of the fixes
of Oct 25 - Dec 24 2026 were data missing without a word. This scan finds
every cut at a named limit (`[:LIMIT]`, `[: limit or 10]`) in the agent's
tools; each carries `# cut: <where the result says so, or why it need not>`
on its line or in the comment right above it. A cut at a plain number (log
excerpts, ids) is not looked at.
"""

import ast
from pathlib import Path

_TOOLS = Path(__file__).parents[2] / "src" / "agent" / "tools"
_MARKER = "# cut: "


def _is_limit(bound: ast.expr) -> bool:
    """A name for how much to keep, not a number or a computed position."""
    for node in ast.walk(bound):
        name = getattr(node, "id", None) or getattr(node, "attr", None)
        if isinstance(name, str) and (name.isupper() or {"limit", "max"} & set(name.split("_"))):
            return True
    return False


def _marked(lines: list[str], first: int, last: int) -> bool:
    if any(_MARKER in line for line in lines[first - 1 : last]):
        return True
    above = first - 2
    while above >= 0 and lines[above].strip().startswith("#"):
        if _MARKER in lines[above]:
            return True
        above -= 1
    return False


def _unmarked_cuts(source: str) -> list[str]:
    lines = source.splitlines()
    return [
        f"{node.lineno}: {ast.unparse(node)}"
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Subscript)
        and isinstance(node.slice, ast.Slice)
        and node.slice.lower is None
        and node.slice.upper is not None
        and _is_limit(node.slice.upper)
        and not _marked(lines, node.lineno, node.end_lineno or node.lineno)
    ]


def test_every_cut_in_a_tool_says_where_it_is_told() -> None:
    unmarked = [
        f"{path.relative_to(_TOOLS)}:{cut}"
        for path in sorted(_TOOLS.rglob("*.py"))
        for cut in _unmarked_cuts(path.read_text())
    ]
    assert not unmarked, "Say it in the tool's result, then mark the line `# cut: ...`:\n" + (
        "\n".join(unmarked)
    )


def test_the_scan_sees_each_form() -> None:
    for cut in ("rows[:MAX]", "rows[: Config.MAX_ROWS]", "rows[: limit or 10]", "rows[:max_chars]"):
        assert _unmarked_cuts(f"shown = {cut}\n"), cut
        assert not _unmarked_cuts(f"shown = {cut}  # cut: the count gives the total\n"), cut
        assert not _unmarked_cuts(f"# cut: the count\n# gives the total\nshown = {cut}\n"), cut
    for other in ("rows[:10]", "rows[START:]", "rows[:end]"):
        assert not _unmarked_cuts(f"shown = {other}\n"), other
