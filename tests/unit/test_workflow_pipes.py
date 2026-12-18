"""CI steps that pipe a command must fail when the command fails.

GitHub's default `bash -e` shell has no pipefail: `pytest ... | tee log`
passed with failing tests (codebase review, Dec 18 2026).
"""

from pathlib import Path

import yaml

_WORKFLOWS = Path(__file__).parents[2] / ".github" / "workflows"


def _run_blocks() -> list[tuple[str, str]]:
    blocks = []
    for path in sorted(_WORKFLOWS.glob("*.yml")):
        for job in yaml.safe_load(path.read_text())["jobs"].values():
            blocks += [
                (path.name, str(step["run"])) for step in job.get("steps", []) if "run" in step
            ]
    return blocks


def test_every_piped_step_sets_pipefail() -> None:
    piped = [(name, run) for name, run in _run_blocks() if "| " in run.replace("||", "")]
    unsafe = [
        f"{name}: {run.splitlines()[0]}" for name, run in piped if "set -o pipefail" not in run
    ]
    assert piped, "the check found no piped steps: the parser is broken"
    assert unsafe == []
