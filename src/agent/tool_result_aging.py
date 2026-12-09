"""Shrink tool results the model already consumed earlier in the turn."""

from collections.abc import Callable
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage, ToolMessage

from src.agent.tools.metadata import EXTRACT_ONLY_TOOL_NAMES
from src.config import Config
from src.utils.logging import get_logger

logger = get_logger(__name__)

AGED_MULTIMODAL_STUB = (
    "[The binary content returned by this tool was shown to you in an earlier "
    "step of this turn and has been removed to save tokens. Use what you "
    "already extracted from it; call the tool again only if you truly need it.]"
)

AGED_TRUNCATION_MARKER = (
    "\n[...result truncated after you already processed it - call the tool again "
    "if you need the full result]"
)

# Reads the agent edits from, kept whole for the turn: a Todoist task with a
# long description was aged to 2,000 chars while the agent rewrote it, and it
# concluded it could not read it (Nov 15 2026). A day's calendar listing is
# what a briefing answers from: aged after a memory round to its first three
# events, it was reported as "only partially loaded" (Dec 9 2026).
# (tool, action) pairs.
_KEPT_WHOLE = frozenset({("todoist", "get_task"), ("google_calendar", "list_events")})


# What a file or image counts as against the budget (its tokens are not text)
_MULTIMODAL_CHARS = 20_000


def _size(msg: ToolMessage) -> int:
    """What a result costs against AGENT_TOOL_RESULTS_BUDGET_CHARS."""
    if isinstance(msg.content, list):
        # Each file or image part costs its own tokens; text parts by length
        return (
            sum(
                len(str(part.get("text", ""))) if part.get("type") == "text" else _MULTIMODAL_CHARS
                for part in msg.content
                if isinstance(part, dict)
            )
            or _MULTIMODAL_CHARS
        )
    return len(msg.content) if isinstance(msg.content, str) else 0


def _aged_copy(msg: ToolMessage, max_chars: int) -> ToolMessage | None:
    """The shrunken copy of a consumed result, or None when it is small enough."""
    if isinstance(msg.content, list):
        return msg.model_copy(update={"content": AGED_MULTIMODAL_STUB})
    if isinstance(msg.content, str) and len(msg.content) > max_chars:
        aged = msg.content[:max_chars] + AGED_TRUNCATION_MARKER
        return msg.model_copy(update={"content": aged})
    return None


def _log_aged(original: ToolMessage, log: Callable[..., Any]) -> None:
    tool = getattr(original, "name", None)
    if isinstance(original.content, list):
        log("Aged multimodal tool result", extra={"tool": tool})
    else:
        log("Aged oversized tool result", extra={"tool": tool, "chars_before": _size(original)})


def _kept_whole_call_ids(messages: list[BaseMessage]) -> set[str]:
    """Ids of the turn's tool calls whose results are never aged (_KEPT_WHOLE)."""
    return {
        call_id
        for msg in messages
        if isinstance(msg, AIMessage)
        for call in msg.tool_calls
        if (call_id := call.get("id")) and (call["name"], call["args"].get("action")) in _KEPT_WHOLE
    }


def _tool_rounds(messages: list[BaseMessage]) -> list[int]:
    """Indexes of the turn's tool-calling AIMessages; a title-only round
    consumed nothing (Oct 2026: 48 turns in 14 days lost their research to
    aging after it and answered with no sources)."""
    return [
        i
        for i, msg in enumerate(messages)
        if isinstance(msg, AIMessage)
        and msg.tool_calls
        and not all(tc["name"] in EXTRACT_ONLY_TOOL_NAMES for tc in msg.tool_calls)
    ]


def _aging_plan(messages: list[BaseMessage], max_chars: int, budget: int) -> dict[int, ToolMessage]:
    """{index: aged copy}: consumed results cut oldest first until the turn's
    results fit the budget (every consumed result when the budget is 0)."""
    rounds = _tool_rounds(messages)
    last_tool_call_idx = rounds[-1] if rounds else len(messages)
    kept_whole = _kept_whole_call_ids(messages)
    total = sum(_size(m) for m in messages if isinstance(m, ToolMessage))
    plan: dict[int, ToolMessage] = {}
    for i, msg in enumerate(messages[:last_tool_call_idx]):
        if budget and total <= budget:
            break
        # A loaded skill is instructions for the whole turn, not consumed data:
        # truncating it would drop exactly the guidance later rounds need
        if not isinstance(msg, ToolMessage) or msg.name == "load_skill":
            continue
        if msg.tool_call_id in kept_whole:
            continue
        aged = _aged_copy(msg, max_chars)
        if aged is not None:
            plan[i] = aged
            total -= _size(msg) - _size(aged)
    return plan


def age_consumed_tool_messages(messages: list[BaseMessage]) -> None:
    """Shrink tool results the model has already consumed once, while the
    turn's results are over AGENT_TOOL_RESULTS_BUDGET_CHARS.

    Within a turn, every ToolMessage is re-sent on each subsequent LLM call.
    ToolMessages that answer the LATEST tool-calling AIMessage are fresh (the
    model has not seen them yet) and must pass through untouched - especially
    multimodal content (fetched PDFs/images, screenshots) which the model
    needs to analyze exactly once. Older results were consumed: once the turn
    is over the budget, the oldest become a stub (multimodal) or are truncated
    (long text) until it fits. Under the budget nothing is cut (Dec 9 2026: a
    briefing's calendar was cut to three events after one memory round and
    reported as "only partially loaded").

    Aged results are copies put into `messages` (the list sent to the model):
    the turn's state keeps the full results, which the source chips and the
    grounding check read after the turn (Oct 2026: aging a research JSON in
    place left it unparseable, and 52 of 156 research turns in 30 days lost
    their pages).
    """
    max_chars = Config.AGENT_AGED_TOOL_RESULT_MAX_CHARS
    if max_chars <= 0:
        return
    budget = Config.AGENT_TOOL_RESULTS_BUDGET_CHARS
    plan = _aging_plan(messages, max_chars, budget)
    if not plan:
        return
    # The previous model call saw the messages before the latest round: a
    # result it already cut is logged at debug, so each cut is counted once
    rounds = _tool_rounds(messages)
    previous = _aging_plan(messages[: rounds[-1]], max_chars, budget) if rounds else {}
    for i, aged in plan.items():
        original = messages[i]
        if isinstance(original, ToolMessage):
            _log_aged(original, logger.debug if i in previous else logger.info)
        messages[i] = aged
