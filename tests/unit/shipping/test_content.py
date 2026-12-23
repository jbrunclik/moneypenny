"""Which files the release formats (scripts/shipping/content.py)."""

from pathlib import Path

from scripts.shipping.content import unformatted

ROOT = Path(__file__).parents[3]


def test_a_generated_snapshot_keeps_its_own_format() -> None:
    """test_prompt_snapshots compares it byte for byte; Prettier would break that."""
    assert unformatted(ROOT, ["tests/fixtures/prompt_snapshots/tools.json"]) == ""
