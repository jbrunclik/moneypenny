"""Characterization of check_tool_results: every branch, both guidance modes.

Pins the exact state update (message type, guidance text, counters) so the
self-correction node keeps sending the model the same words.
"""

import contextvars
import json
from typing import Any
from unittest.mock import patch

import pytest
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from src.agent.graph_state import AgentState
from src.agent.tool_round_check import check_tool_results
from src.agent.tools.context import set_conversation_context
from src.agent.turn_budget import final_guidance
from src.config import Config

_INTERJECTION = (
    '[USER INTERJECTION] The user just sent this while you were working: "use 2025"\n'
    "Adjust course immediately: incorporate this guidance into the current task, "
    "drop work it makes irrelevant, and acknowledge the change in your final answer."
)
_RETRY = (
    "The tool call failed with the following error. If it looks temporary (a timeout, "
    "a rate limit or a server error), you may repeat the call once; otherwise try a "
    "different approach or different arguments - do not repeat a call that failed for "
    "the same reason.\n\nError: {errors}"
)
_FINISH = (
    "Do not call it again this turn. Finish whatever else the request needs with your "
    "other tools, then tell the user plainly what you could not get"
)
_GIVE_UP = f"The tool has failed after multiple retries. {_FINISH}, and offer alternatives."
# Dec 9 2026 review: a disconnected service got "failed after multiple retries" on
# the first failure, and a sequential model then answered without the rest
_UNAVAILABLE = (
    "This tool cannot work right now - retrying will not help.\n\nError: {errors}\n\n"
    f"{_FINISH}, and how to fix it if the error says."
)


@pytest.fixture(autouse=True)
def _limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "TURN_MAX_TOOL_ROUNDS", 6)
    monkeypatch.setattr(Config, "TURN_BATCHING_HINT_ROUND", 0)
    monkeypatch.setattr(Config, "AGENT_MAX_TOOL_RETRIES", 2)


def _state(results: list[ToolMessage], rounds: int = 0, retries: int = 0) -> AgentState:
    calls = [
        {"name": "web_search", "args": {"q": m.tool_call_id}, "id": m.tool_call_id} for m in results
    ]
    messages: list[BaseMessage] = [
        ToolMessage(content='{"error": "older round"}', tool_call_id="old"),
        AIMessage(content="", tool_calls=calls),
        *results,
    ]
    return {"messages": messages, "tool_retries": retries, "tool_rounds": rounds}


def _ok() -> ToolMessage:
    return ToolMessage(content='{"results": []}', tool_call_id="1")


def _error(text: str, retriable: bool = True, call_id: str = "1") -> ToolMessage:
    return ToolMessage(
        content=json.dumps({"error": text, "retriable": retriable}), tool_call_id=call_id
    )


def _guidance(text: str) -> BaseMessage:
    return HumanMessage(content=f"[SYSTEM GUIDANCE]\n{text}\n[/SYSTEM GUIDANCE]")


# The loop detector's bookkeeping rides on every result (tested in test_tool_loops)
_LOOP_KEYS = frozenset({"failed_calls", "recent_rounds"})


def _summary(result: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in result.items() if k not in _LOOP_KEYS}
    if "messages" in out:
        out["messages"] = [(type(m).__name__, m.content) for m in out["messages"]]
    return out


def _expected(text: str, retries: int, rounds: int) -> dict[str, Any]:
    message = _guidance(text)
    return {
        "tool_retries": retries,
        "tool_rounds": rounds,
        "messages": [(type(message).__name__, message.content)],
    }


def _interjected(state: AgentState) -> dict[str, Any]:
    def run() -> dict[str, Any]:
        set_conversation_context("conv-1", "user-1")
        return check_tool_results(state)

    with patch("src.agent.interjection.pop_interjection", return_value="use 2025") as pop:
        result = contextvars.copy_context().run(run)
    pop.assert_called_once_with("user-1", "conv-1")
    return result


class TestCheckToolResultsBranches:
    def test_clean_round_resets_retries(self) -> None:
        result = check_tool_results(_state([_ok()], retries=2))
        assert _summary(result) == {"tool_retries": 0, "tool_rounds": 1}

    def test_interjection_keeps_retries(self) -> None:
        result = _interjected(_state([_error("boom")], rounds=1, retries=1))
        assert _summary(result) == _expected(_INTERJECTION, retries=1, rounds=2)

    def test_interjection_rides_along_with_the_stop(self) -> None:
        result = _interjected(_state([_error("boom")], rounds=9, retries=1))
        assert result["final_answer"] == "rounds"
        assert [m.content for m in result["messages"]] == [
            _guidance(_INTERJECTION).content,
            _guidance(final_guidance(result["stop_facts"])).content,
        ]

    def test_round_backstop_stops(self) -> None:
        result = check_tool_results(_state([_error("boom")], rounds=5, retries=1))
        expected = _expected(final_guidance(result["stop_facts"]), retries=0, rounds=6)
        assert result["stop_facts"].startswith("the ")
        assert _summary(result) == {
            **expected,
            "final_answer": "rounds",
            "stop_facts": result["stop_facts"],
        }

    def test_retriable_error_asks_for_a_retry(self) -> None:
        errors = [_error("first", call_id="1"), _error("second", call_id="2")]
        result = check_tool_results(_state(errors, retries=1))
        retry = _RETRY.format(errors="second; first")
        assert _summary(result) == _expected(retry, retries=2, rounds=1)

    def test_error_summary_keeps_three(self) -> None:
        errors = [_error(f"e{i}", call_id=str(i)) for i in range(4)]
        result = check_tool_results(_state(errors))
        retry = _RETRY.format(errors="e3; e2; e1")
        assert _summary(result) == _expected(retry, retries=1, rounds=1)

    def test_status_error_counts_as_retriable(self) -> None:
        failed = ToolMessage(content="Error: x" * 50, tool_call_id="1", status="error")
        result = check_tool_results(_state([failed]))
        retry = _RETRY.format(errors=("Error: x" * 50)[:200])
        assert _summary(result) == _expected(retry, retries=1, rounds=1)

    def test_retries_exhausted_gives_up(self) -> None:
        result = check_tool_results(_state([_error("boom")], retries=2))
        assert _summary(result) == _expected(_GIVE_UP, retries=3, rounds=1)

    def test_permanent_error_gives_up_at_once(self) -> None:
        state = _state([_error("not configured", retriable=False)])
        result = check_tool_results(state)
        unavailable = _UNAVAILABLE.format(errors="not configured")
        # A permanent error spends no retry: a later flaky tool still gets its own
        assert _summary(result) == _expected(unavailable, retries=0, rounds=1)

    def test_one_retriable_error_keeps_retrying(self) -> None:
        errors = [_error("permanent", retriable=False, call_id="1"), _error("flaky", call_id="2")]
        result = check_tool_results(_state(errors))
        retry = _RETRY.format(errors="flaky; permanent")
        assert _summary(result) == _expected(retry, retries=1, rounds=1)


def test_a_zero_backstop_never_stops(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "TURN_MAX_TOOL_ROUNDS", 0)
    result = check_tool_results(_state([_ok()], rounds=40))
    assert (result["tool_retries"], result["tool_rounds"]) == (0, 41)
    assert "final_answer" not in result
