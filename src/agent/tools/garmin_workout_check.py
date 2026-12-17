"""Compare a workout sent to Garmin with what Garmin stored.

A save that "worked" can still differ from the plan (a rest lost, a number kept
from before), and the user finds out mid-session. Both sides are the slim view,
compared by position: Garmin gives every step a new id on save. What the watch
then does with the stored workout is not something this can see.
"""

from itertools import zip_longest
from typing import Any

_STEP_FIELDS = ("exercise", "reps", "weight_kg", "rest_s")


def _step_name(step: dict[str, Any]) -> str:
    if step["kind"] == "rest":
        return f"rest {step['rest_s']} s"
    return str(step.get("exercise"))


def _block_name(block: dict[str, Any]) -> str:
    return ", ".join(_step_name(s) for s in block["steps"] if s["kind"] != "rest")


def _compare_steps(
    where: str, sent: dict[str, Any] | None, stored: dict[str, Any] | None
) -> list[str]:
    if sent is None or stored is None:
        step = sent or stored or {}
        return [f"{where}: {_step_name(step)} {'was added' if sent is None else 'is missing'}"]
    if sent["kind"] != stored["kind"]:
        return [f"{where}: sent {_step_name(sent)}, stored {_step_name(stored)}"]
    name = "rest" if sent["kind"] == "rest" else _step_name(sent)
    return [
        f"{where}, {name}: {field} sent {sent.get(field)}, stored {stored.get(field)}"
        for field in _STEP_FIELDS
        # Bodyweight is stored as 0 or as nothing
        if (sent.get(field) or None) != (stored.get(field) or None)
    ]


def _compare_blocks(
    number: int, sent: dict[str, Any] | None, stored: dict[str, Any] | None
) -> list[str]:
    where = f"block {number}"
    if sent is None or stored is None:
        block = sent or stored or {"steps": []}
        return [f"{where} ({_block_name(block)}) {'was added' if sent is None else 'is missing'}"]
    differences = []
    if sent["sets"] != stored["sets"]:
        differences.append(f"{where}: sets sent {sent['sets']}, stored {stored['sets']}")
    for a, b in zip_longest(sent["steps"], stored["steps"]):
        differences.extend(_compare_steps(where, a, b))
    return differences


def _without_rest(blocks: list[dict[str, Any]]) -> list[str]:
    """Where the stored workout goes straight on: a superset, or a forgotten rest."""
    gaps = []
    for number, block in enumerate(blocks, start=1):
        for step, following in zip_longest(block["steps"], block["steps"][1:]):
            if step["kind"] != "rest" and (following or {}).get("kind") != "rest":
                gaps.append(f"block {number}, {_step_name(step)}")
        if block.get("last_rest_skipped") and number < len(blocks):
            gaps.append(f"block {number}, the last set")
    return gaps


def check_stored(sent: dict[str, Any], stored: dict[str, Any]) -> dict[str, Any]:
    """What Garmin stored differently, and where the stored workout has no rest."""
    pairs = zip_longest(sent["blocks"], stored["blocks"])
    differences = [
        line
        for number, (a, b) in enumerate(pairs, start=1)
        for line in _compare_blocks(number, a, b)
    ]
    return {
        "stored_as_sent": not differences,
        "differences": differences,
        "no_rest_after": _without_rest(stored["blocks"]),
    }
