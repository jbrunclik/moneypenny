"""Consumed tool results stay whole while the turn's results fit a budget.

Dec 9 2026: aging cut every consumed result over 2,000 chars as soon as a
later round ran, whatever the turn's size. The daily briefing's calendar was
cut to three events after a memory round; a task list, a stored program, a
file compared with a second one were all cut the same way, and the model was
only told to "call the tool again". Results are now cut only once the turn's
tool results exceed AGENT_TOOL_RESULTS_BUDGET_CHARS, oldest first - research
loops (34k chars a call) are still trimmed.
"""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import patch

import pytest
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from src.agent.tool_result_aging import (
    AGED_MULTIMODAL_STUB,
    AGED_TRUNCATION_MARKER,
    age_consumed_tool_messages,
)

_BUDGET = 60_000


@pytest.fixture(autouse=True)
def budget() -> Iterator[None]:
    with (
        patch("src.agent.tool_result_aging.Config.AGENT_TOOL_RESULTS_BUDGET_CHARS", _BUDGET),
        patch("src.agent.tool_result_aging.Config.AGENT_AGED_TOOL_RESULT_MAX_CHARS", 2000),
    ):
        yield


def _round(call_id: str, name: str, content: str | list[dict[str, str]]) -> list[BaseMessage]:
    return [
        AIMessage(content="", tool_calls=[{"id": call_id, "name": name, "args": {}}]),
        ToolMessage(content=content, tool_call_id=call_id, name=name),
    ]


def test_a_briefing_sized_turn_keeps_every_result_whole() -> None:
    tasks = "task " * 2400  # ~12k
    garmin = "hrv " * 2000  # ~8k
    messages: list[BaseMessage] = [
        HumanMessage(content="Brief me"),
        *_round("c1", "todoist", tasks),
        *_round("c2", "garmin_connect", garmin),
        *_round("c3", "kv_store", "{}"),
    ]
    age_consumed_tool_messages(messages)
    assert messages[2].content == tasks
    assert messages[4].content == garmin


def test_over_the_budget_the_oldest_results_are_cut_first() -> None:
    pages = ["a" * 30_000, "b" * 30_000, "c" * 30_000]
    messages: list[BaseMessage] = [HumanMessage(content="Research this")]
    for i, page in enumerate(pages):
        messages += _round(f"r{i}", "research", page)
    messages += _round("w", "web_search", "fresh")
    age_consumed_tool_messages(messages)
    # 90k over a 60k budget: cutting the oldest alone brings it to ~62k, so the
    # second goes too; the newest consumed result stays whole
    assert str(messages[2].content).endswith(AGED_TRUNCATION_MARKER)
    assert str(messages[4].content).endswith(AGED_TRUNCATION_MARKER)
    assert messages[6].content == pages[2]
    assert messages[8].content == "fresh"


def test_two_files_compared_across_rounds_both_stay() -> None:
    file_a = [{"type": "image", "base64": "x" * 1000, "mime_type": "application/pdf"}]
    file_b = [{"type": "image", "base64": "y" * 1000, "mime_type": "application/pdf"}]
    messages: list[BaseMessage] = [
        HumanMessage(content="Compare A with B"),
        *_round("f1", "retrieve_file", file_a),
        *_round("f2", "retrieve_file", file_b),
    ]
    age_consumed_tool_messages(messages)
    assert messages[2].content == file_a


def test_each_file_or_image_in_one_result_counts_against_the_budget() -> None:
    """Four screenshots in one result cost four images, not one."""
    shots = [{"type": "image", "base64": "x" * 1000, "mime_type": "image/png"} for _ in range(4)]
    messages: list[BaseMessage] = [
        HumanMessage(content="Look at these pages"),
        *_round("b1", "browser", shots),
        *_round("w1", "web_search", "fresh"),
    ]
    age_consumed_tool_messages(messages)
    assert messages[2].content == AGED_MULTIMODAL_STUB


def test_a_consumed_file_is_stubbed_once_the_turn_is_over_budget() -> None:
    file_a = [{"type": "image", "base64": "x" * 1000, "mime_type": "application/pdf"}]
    messages: list[BaseMessage] = [
        HumanMessage(content="Read this, then research"),
        *_round("f1", "retrieve_file", file_a),
        *_round("r1", "research", "a" * 30_000),
        *_round("r2", "research", "b" * 30_000),
    ]
    age_consumed_tool_messages(messages)
    assert messages[2].content == AGED_MULTIMODAL_STUB


def test_a_result_first_cut_when_the_budget_is_crossed_is_logged() -> None:
    state: list[BaseMessage] = [
        HumanMessage(content="Research this"),
        *_round("r0", "research", "a" * 30_000),
        *_round("r1", "research", "b" * 30_000),
    ]
    later = _round("r2", "research", "c" * 30_000)
    with patch("src.agent.tool_result_aging.logger") as log:
        age_consumed_tool_messages(list(state))  # 60k: within the budget
        age_consumed_tool_messages([*state, *later])  # 90k: r0 and r1 cut now
    logged = [c.kwargs["extra"]["tool"] for c in log.info.call_args_list]
    assert logged == ["research", "research"]
    after = _round("r3", "web_search", "fresh")
    with patch("src.agent.tool_result_aging.logger") as log:
        age_consumed_tool_messages([*state, *later, *after])  # cut before: not re-logged
    logged = [c.kwargs["extra"]["tool"] for c in log.info.call_args_list]
    # r0 and r1 were cut and logged before; with them cut the turn fits, so r2 stays
    assert logged == []
