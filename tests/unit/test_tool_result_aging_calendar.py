"""A calendar listing stays whole for the rest of the turn.

Dec 9 2026: the daily briefing listed the day's 9 events (14k chars), read
memory in a second round, and by the answer the listing was aged to 2,000
chars - three events and a truncation marker. The OpenAI model reported the
calendar as "only partially loaded"; Gemini had paid a second listing the day
before. The events are what the answer is written from.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from unittest.mock import patch

import pytest
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from src.agent.tool_result_aging import AGED_TRUNCATION_MARKER, age_consumed_tool_messages


@pytest.fixture(autouse=True)
def _no_budget() -> Iterator[None]:
    """Every consumed result is aged (the budget is pinned in test_tool_result_budget)."""
    with patch("src.agent.tool_result_aging.Config.AGENT_TOOL_RESULTS_BUDGET_CHARS", 0):
        yield


_EVENTS = [{"id": f"e{i}", "summary": f"Meeting {i}", "description": "x" * 1500} for i in range(9)]


def _aged(first_action: str) -> str:
    messages: list[BaseMessage] = [
        HumanMessage(content="Brief me on today"),
        AIMessage(
            content="",
            tool_calls=[{"id": "c1", "name": "google_calendar", "args": {"action": first_action}}],
        ),
        ToolMessage(
            content=json.dumps({"action": first_action, "events": _EVENTS}),
            tool_call_id="c1",
            name="google_calendar",
        ),
        AIMessage(
            content="",
            tool_calls=[{"id": "c2", "name": "kv_store", "args": {"action": "get"}}],
        ),
        ToolMessage(content="{}", tool_call_id="c2", name="kv_store"),
    ]
    age_consumed_tool_messages(messages)
    return str(messages[2].content)


def test_the_days_events_stay_whole_after_a_later_round() -> None:
    content = _aged("list_events")
    assert AGED_TRUNCATION_MARKER not in content
    assert "Meeting 8" in content


def test_a_calendar_list_is_still_aged() -> None:
    assert AGED_TRUNCATION_MARKER in _aged("list_calendars")
