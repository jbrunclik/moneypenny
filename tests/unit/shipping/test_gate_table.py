"""The gate table: which checks a change needs (A3)."""

import re
import subprocess

import pytest

from scripts.shipping import gate_table
from tests.unit.shipping.fake_host import REPO_ROOT

_LINT_BACKEND = ["lint", "backend"]
_FULL = ["lint", "backend", "frontend-unit", "build", "e2e"]
_WEB = [*_FULL, "visual"]


@pytest.mark.parametrize(
    ("files", "checks", "deploy"),
    [
        (["TODO.md"], ["docs"], False),
        (["docs/features/agents.md", ".claude/commands/ship.md"], ["docs"], False),
        (["announcements/2026-12-23-x.md"], ["docs", "announcements"], True),
        (["tests/unit/test_x.py", "evals/cases/x.yaml"], _LINT_BACKEND, False),
        (["web/tests/unit/x.test.ts"], ["lint", "frontend-unit"], False),
        (["web/tests/e2e/x.spec.ts"], ["lint", "build", "e2e"], False),
        (["web/tests/visual/x-linux.png"], ["lint", "build", "visual"], False),
        ([".claude/hooks/guard-git.py", ".github/workflows/test.yml"], _LINT_BACKEND, False),
        (["Makefile"], _LINT_BACKEND, True),
        (["systemd/x.timer"], _LINT_BACKEND, True),
        (["src/agent/prompt_texts/base.md"], _LINT_BACKEND, True),
        (["src/api/routes/chat.py"], _FULL, True),
        (["migrations/0100_x.py"], _FULL, True),
        (["requirements.txt"], _FULL, True),
        (["web/src/core/messaging.ts"], _WEB, True),
        (["something/new"], _WEB, True),
        # Mixed: every matching row
        (["docs/a.md", "src/agent/prompt_texts/base.md"], _LINT_BACKEND, True),
        (["docs/a.md", "web/tests/e2e/x.spec.ts"], ["docs", "lint", "build", "e2e"], False),
    ],
)
def test_checks_per_change(files: list[str], checks: list[str], deploy: bool) -> None:
    gate = gate_table.plan(REPO_ROOT, files)
    assert (gate.checks, gate.deploy) == (checks, deploy)


def test_agent_files_the_e2e_fakes_touch_need_the_full_suite() -> None:
    """The exceptions come from the fakes themselves; every patch target must resolve."""
    touched = gate_table.agent_files_e2e_touches(REPO_ROOT)
    server = [REPO_ROOT / "tests/e2e-server.py", *(REPO_ROOT / "tests/e2e_server").glob("**/*.py")]
    source = "\n".join(path.read_text() for path in server)
    named = set(re.findall(r"\bsrc\.agent\.([\w.]+)", source))
    assert named
    for name in named:  # `from src.agent.tools import web` names a package: its module counts
        files = gate_table._module_files(REPO_ROOT, f"src.agent.{name}")
        assert files, name
        folders = {f.removesuffix("__init__.py") for f in files}
        assert any(t.startswith(folder) for folder in folders for t in touched), name
    assert gate_table.plan(REPO_ROOT, ["src/agent/agent.py"]).checks == _FULL


def test_every_tracked_file_lands_in_an_intended_row() -> None:
    """A new top-level folder should get a row, not the fallback by accident."""
    tracked = subprocess.run(
        ["git", "ls-files"], cwd=REPO_ROOT, capture_output=True, text=True, check=True
    ).stdout.splitlines()
    unknown = {
        p.split("/")[0] for p in tracked if gate_table.row_for(p, set()).name == "unknown path"
    }
    assert unknown <= {
        ".editorconfig", ".eslintrc.json", ".gitattributes", ".gitignore", ".nvmrc",
        ".prettierrc.json", ".python-version", "LICENSE", "assets",
    }  # fmt: skip


def test_the_documented_table_has_the_same_rows() -> None:
    text = (REPO_ROOT / "docs/conventions.md").read_text()
    rows = [*gate_table.ROWS, gate_table._AGENT_FAKED, gate_table._UNKNOWN]
    documented = dict(re.findall(r"^\| ([^|]+?) \|[^|]*\| ([^|]+?) \| (?:Yes|No) \|$", text, re.M))
    for row in rows:
        checks = ", ".join(c for c in gate_table.ORDER if c in row.checks)
        assert documented.get(row.name) == checks, row.name


@pytest.mark.parametrize(
    ("file", "says"),
    [("systemd/x.timer", "make deploy"), (".env.example", "restart"), ("docker/x", "sandbox")],
)
def test_what_a_deploy_does_not_do_is_named(file: str, says: str) -> None:
    assert says in " ".join(gate_table.plan(REPO_ROOT, [file]).manual_steps)
