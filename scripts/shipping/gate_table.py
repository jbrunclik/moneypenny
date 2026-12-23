"""Which checks a change needs before it reaches main, and whether it deploys.

The code form of the gate table in docs/conventions.md (A3); change both
together. A change that spans rows gets every row's checks. A path no row
knows gets the full suite and a deploy.
"""

import ast
import re
from dataclasses import dataclass, field
from pathlib import Path

# In the order they run: cheap first
ORDER = ("docs", "announcements", "lint", "backend", "frontend-unit", "build", "e2e", "visual")
FULL = frozenset({"lint", "backend", "frontend-unit", "build", "e2e"})
_WEB = FULL | {"visual"}
_BACKEND = frozenset({"lint", "backend"})


@dataclass(frozen=True)
class Row:
    name: str
    pattern: str
    checks: frozenset[str]
    deploy: bool


# First match wins
ROWS = (
    Row("announcement", r"announcements/", frozenset({"docs", "announcements"}), True),
    Row("agent internals", r"src/agent/", _BACKEND, True),
    Row("backend", r"(src|migrations)/|requirements|\.env\.example$|yoyo\.ini$", FULL, True),
    Row("E2E server", r"tests/(e2e_server/|e2e-server\.py|fake_clock\.py)", FULL, False),
    Row("backend tests", r"(tests|evals)/", _BACKEND, False),
    Row(
        "frontend unit tests",
        r"web/tests/(unit|component)/",
        frozenset({"lint", "frontend-unit"}),
        False,
    ),
    Row("visual tests", r"web/tests/visual/", frozenset({"lint", "build", "visual"}), False),
    Row("E2E tests", r"web/tests/e2e/", frozenset({"lint", "build", "e2e"}), False),
    Row("docs", r"(docs/|\.claude/).*\.md$|[^/]+\.md$", frozenset({"docs"}), False),
    Row("frontend", r"(web|static)/", _WEB, True),
    Row("hooks and CI", r"\.claude/|\.github/", _BACKEND, False),
    Row(
        "lint and test settings",
        r"(pyproject|deptry)\.toml$|vulture_whitelist\.py$",
        _BACKEND,
        False,
    ),
    Row("operations", r"Makefile$|(scripts|systemd|docker)/", _BACKEND, True),
)
_UNKNOWN = Row("unknown path", "", _WEB, True)
_AGENT_FAKED = Row("agent code the E2E fakes touch", "", FULL, True)

# What `make update` does not do by itself (docs/deployment.md)
_MANUAL_STEPS = (
    (
        r"systemd/",
        "systemd units changed: install them on the production host (`make deploy` there)",
    ),
    (
        r"\.env\.example$",
        "`.env.example` changed: add new settings to both `.env` files; production needs a full "
        "restart to read them, a reload doesn't",
    ),
    (r"docker/", "the sandbox image changed: run `make sandbox-image` on the production host"),
)


@dataclass
class Gate:
    checks: list[str] = field(default_factory=list)
    deploy: bool = False
    rows: dict[str, list[str]] = field(default_factory=dict)  # row name -> its files
    manual_steps: list[str] = field(default_factory=list)


def _module_files(root: Path, dotted: str) -> set[str]:
    """The file of the longest prefix of `src.agent.x.Name` that is a module."""
    parts = dotted.split(".")
    for end in range(len(parts), 2, -1):
        base = "/".join(parts[:end])
        for candidate in (f"{base}.py", f"{base}/__init__.py"):
            if (root / candidate).exists():
                return {candidate}
    return set()


def agent_files_e2e_touches(root: Path) -> set[str]:
    """Agent files the E2E server imports or patches: its fakes copy their
    signatures, so a change there can break every streamed E2E turn (Nov 1 2026)."""
    found: set[str] = set()
    server = [root / "tests/e2e-server.py", *(root / "tests/e2e_server").glob("**/*.py")]
    for path in server:
        if not path.exists():
            continue
        for node in ast.walk(ast.parse(path.read_text())):
            names: list[str] = []
            if isinstance(node, ast.ImportFrom) and node.module:
                names = [f"{node.module}.{alias.name}" for alias in node.names]
            elif isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                names = re.findall(r"^src\.agent\.[\w.]+$", node.value)
            for name in names:
                if name.startswith("src.agent."):
                    found |= _module_files(root, name)
    return found


def row_for(path: str, faked: set[str]) -> Row:
    if path in faked:
        return _AGENT_FAKED
    return next((row for row in ROWS if re.match(row.pattern, path)), _UNKNOWN)


def plan(root: Path, files: list[str]) -> Gate:
    faked = agent_files_e2e_touches(root)
    gate, needed = Gate(), set[str]()
    for path in files:
        row = row_for(path, faked)
        gate.rows.setdefault(row.name, []).append(path)
        needed |= row.checks
        gate.deploy = gate.deploy or row.deploy
    if "backend" in needed:
        needed -= {"docs", "announcements"}  # part of the backend suite
    gate.checks = [name for name in ORDER if name in needed]
    gate.manual_steps = [
        text for pattern, text in _MANUAL_STEPS if any(re.match(pattern, f) for f in files)
    ]
    return gate
