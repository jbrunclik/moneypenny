"""Freshness gate: look current facts up before the turn, not after a pushback.

Oct 2026 (two conversations about a September keynote and a Prague election):
most follow-ups ran no tool at all and were answered from training data, and
the agent only searched once the user pushed back. The prompt's "ALWAYS use web
tools for recent events" was measured to be ignored, and the chat model cannot
be forced to call a tool (then its tools and tool config lived in a context cache). So
a small model decides first whether the answer needs fresh facts; when it does,
`research` runs with dated queries and its result joins the turn before the
chat model starts - the answer begins from current pages, which the grounding
check then judges like any other turn's sources.

The same call picks the turn's thinking level: low turns run at
FRESHNESS_GATE_LIGHT_THINKING_LEVEL, high ones at
FRESHNESS_GATE_DEEP_THINKING_LEVEL, medium ones at the model's own default
(Oct 2026: low thinking halved plain turns but skipped skills and delegation
on hard ones; Nov 2026: Gemini 4 Hydrogen's default high tripled thinking
output, so its default is medium and high is kept for the hardest turns).

Fails open: any error or timeout means no lookup and the model's default
thinking, never a failed turn.
"""

import contextvars
import json
import re
import time
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, Field

from src.agent.content import strip_full_result_from_tool_content
from src.agent.guidance import with_guidance
from src.agent.prompt_texts.freshness import FRESHNESS_GATE_PROMPT
from src.agent.side_models import side_chat_model, waited_on_provider
from src.agent.tool_display import TOOL_METADATA
from src.agent.tools.research import research
from src.agent.turn_usage import cache_write_tokens
from src.config import Config
from src.constants import GEMINI_MIN_REQUEST_DEADLINE_SECONDS
from src.services.model_provider import resolve
from src.utils.clock import local_today
from src.utils.logging import get_logger
from src.utils.model_roles import provider_of

logger = get_logger(__name__)

_HTML_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
# Gate calls run here so a slow one can be abandoned at the turn's cap
_GATE_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="freshness-gate")
_USER_MAX_CHARS = 1500
_PREVIOUS_MAX_CHARS = 1200

ThinkingChoice = Literal["low", "medium", "high"]


class GateVerdict(BaseModel):
    """The gate model's structured answer."""

    lookup: bool = Field(description="True when the answer needs a fresh web lookup first")
    queries: list[str] = Field(default_factory=list, description="1-3 dated web search queries")
    reason: str = Field(default="", description="Why, in a few words")
    disputed: bool = Field(
        default=False, description="True when the user disputes or corrects a stated fact"
    )
    thinking: ThinkingChoice = Field(
        default="medium", description="How much reasoning a good answer needs: low, medium or high"
    )


@dataclass
class FreshnessDecision:
    """Whether to look up first, with what, and what the gate call cost."""

    lookup: bool
    queries: list[str] = field(default_factory=list)
    reason: str = ""
    usage: dict[str, Any] | None = None
    # The user disputed a fact: the lookup's result says how to decide
    disputed: bool = False
    # The gate's thinking level for the turn; None (no answer: failed, timed
    # out, off) runs the model's own default
    thinking: ThinkingChoice | None = None
    # The gate call's own duration; the turn waited less when it was started
    # early (turn_timing gate_call_ms against gate_ms)
    call_ms: int | None = None
    # The gate timed out or errored: the model is told the check did not run
    failed: bool = False


_GateAnswer = tuple[GateVerdict | None, dict[str, object] | None, int]


@dataclass
class PendingGate:
    """A gate call already running: the route starts it when the turn is
    accepted, so it runs while history, compaction and the prompt are built
    (Nov 16 2026: in series it added a median 943 ms before every turn)."""

    future: Future[_GateAnswer]
    started: float  # time.monotonic() at submission


def _today() -> date:
    """Seam for tests: today's date in APP_TIMEZONE."""
    return local_today()


def _text(content: Any) -> str:
    """A message's plain text (multimodal parts keep only their text)."""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = " ".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    else:
        text = ""
    return _HTML_COMMENT.sub("", text).strip()


def latest_exchange(messages: list[BaseMessage]) -> tuple[str, str]:
    """The user's latest message and the assistant reply just before it."""
    user_index = next(
        (i for i in range(len(messages) - 1, -1, -1) if isinstance(messages[i], HumanMessage)),
        None,
    )
    if user_index is None:
        return "", ""
    previous = next(
        (_text(m.content) for m in reversed(messages[:user_index]) if isinstance(m, AIMessage)),
        "",
    )
    return _text(messages[user_index].content), previous


def _attachments(messages: list[BaseMessage]) -> int:
    """Images, PDFs and media on the user's latest message (text files arrive as text)."""
    user = next((m for m in reversed(messages) if isinstance(m, HumanMessage)), None)
    if user is None or not isinstance(user.content, list):
        return 0
    return sum(1 for part in user.content if isinstance(part, dict) and part.get("type") != "text")


def _usage(raw: Any, model_id: str) -> dict[str, Any]:
    metadata = getattr(raw, "usage_metadata", None) or {}
    details = metadata.get("input_token_details") or {}
    return {
        "model": model_id,
        "input_tokens": int(metadata.get("input_tokens", 0)),
        "output_tokens": int(metadata.get("output_tokens", 0)),
        "cached_input_tokens": int(details.get("cache_read", 0)),
        "cache_write_tokens": cache_write_tokens(metadata),
    }


def _gate_timeout_seconds() -> float:
    """The wall-clock cap for the gate on the provider serving it."""
    if provider_of(resolve("light", waited_on_provider())) == "openai":
        return Config.FRESHNESS_GATE_OPENAI_TIMEOUT_SECONDS
    return Config.FRESHNESS_GATE_TIMEOUT_SECONDS


def _spilled_over(raw: object) -> bool | None:
    """Whether Foundry served the call from spillover capacity (None: no such
    header, as on Gemini)."""
    metadata = getattr(raw, "response_metadata", None)
    headers = metadata.get("headers") if isinstance(metadata, dict) else None
    value = headers.get("x-ms-is-spilled-over") if isinstance(headers, dict) else None
    return None if value is None else str(value).lower() == "true"


def _ask_gate(
    user: str, previous: str, attachments: int, submitted: float | None = None
) -> tuple[GateVerdict | None, dict[str, Any] | None]:
    picked = time.monotonic()
    model_id, model = side_chat_model(
        "light",
        temperature=0,
        # The API refuses shorter deadlines; the turn's own cap is the wall-clock
        # wait in decide_freshness
        timeout=max(_gate_timeout_seconds(), GEMINI_MIN_REQUEST_DEADLINE_SECONDS),
        max_retries=0,
        provider=waited_on_provider(),
    )
    prompt = FRESHNESS_GATE_PROMPT.format(
        today=_today().isoformat(),
        previous=previous[:_PREVIOUS_MAX_CHARS],
        user=user[:_USER_MAX_CHARS],
        attachments=f"{attachments} image or file" if attachments else "none",
    )
    built = time.monotonic()
    out = model.with_structured_output(GateVerdict, include_raw=True).invoke(prompt)
    _log_call_timing(model_id, out, submitted if submitted is not None else picked, picked, built)
    if not isinstance(out, dict):
        return None, None
    parsed = out.get("parsed")
    return (parsed if isinstance(parsed, GateVerdict) else None), _usage(out.get("raw"), model_id)


def _log_call_timing(
    model_id: str, out: object, submitted: float, picked: float, built: float
) -> None:
    """Where a gate call's time went, logged when it ends - also when the turn
    already went on without it (Dec 9 2026: half the OpenAI turns timed out at
    5 s while the same call alone took ~2 s)."""
    done = time.monotonic()
    logger.info(
        "Freshness gate call finished",
        extra={
            "model": model_id,
            "provider": provider_of(model_id),
            "queue_ms": round((picked - submitted) * 1000),
            "setup_ms": round((built - picked) * 1000),
            "http_ms": round((done - built) * 1000),
            "late": done - submitted > _gate_timeout_seconds(),
            "spilled_over": _spilled_over(out.get("raw") if isinstance(out, dict) else None),
        },
    )


def _timed_ask(user: str, previous: str, attachments: int, submitted: float) -> _GateAnswer:
    started = time.monotonic()
    verdict, usage = _ask_gate(user, previous, attachments, submitted)
    return verdict, usage, round((time.monotonic() - started) * 1000)


def start_gate(user: str, previous: str, attachments: int) -> PendingGate | None:
    """Start the gate call for a turn's latest exchange; None when the gate is
    off or the message has no text."""
    user, previous = _text(user), _text(previous)
    if not Config.FRESHNESS_GATE_ENABLED or not user:
        return None
    context = contextvars.copy_context()
    submitted = time.monotonic()
    future = _GATE_POOL.submit(context.run, _timed_ask, user, previous, attachments, submitted)
    return PendingGate(future=future, started=submitted)


def decide_freshness(
    messages: list[BaseMessage], pending: PendingGate | None = None
) -> FreshnessDecision:
    """Whether this turn's answer needs a fresh lookup first. Fails open.

    ``pending``: the gate the route already started for this turn; without
    one it starts here, from the built messages.
    """
    if pending is None:
        user, previous = latest_exchange(messages)
        pending = start_gate(user, previous, _attachments(messages))
    if pending is None:
        return FreshnessDecision(lookup=False)
    # The gate runs before every regular turn: past its cap (counted from its
    # start) the turn goes on without it (the call finishes and is dropped)
    cap = _gate_timeout_seconds()
    remaining = pending.started + cap - time.monotonic()
    try:
        verdict, usage, call_ms = pending.future.result(timeout=max(0.0, remaining))
    except FutureTimeout:
        logger.warning(
            "Freshness gate timed out",
            extra={"timeout_seconds": cap},
        )
        return FreshnessDecision(lookup=False, failed=True)
    except Exception:
        logger.warning("Freshness gate failed", exc_info=True)
        return FreshnessDecision(lookup=False, failed=True)
    queries = [q.strip() for q in (verdict.queries if verdict else []) if q.strip()]
    queries = queries[: Config.FRESHNESS_GATE_MAX_QUERIES]
    disputed = bool(verdict and verdict.disputed)
    # A disputed fact is checked even when the gate said no lookup (Nov 2026:
    # most disputed turns ran none, so the dispute note never reached the model)
    lookup = bool(verdict and (verdict.lookup or disputed) and queries)
    reason = verdict.reason if verdict else ""
    thinking = verdict.thinking if verdict else None
    logger.info(
        "Freshness gate",
        extra={
            "lookup": lookup,
            "queries": queries,
            "reason": reason,
            "disputed": disputed,
            "thinking": thinking,
            "call_ms": call_ms,
        },
    )
    return FreshnessDecision(
        lookup=lookup,
        queries=queries,
        reason=reason,
        usage=usage,
        disputed=disputed and lookup,
        thinking=thinking,
        call_ms=call_ms,
    )


def freshness_tool_event(kind: str, decision: FreshnessDecision) -> dict[str, Any]:
    """tool_start / tool_end for the prefetched research, as the stream sends tools."""
    event: dict[str, Any] = {"type": kind, "tool": "research"}
    if kind == "tool_start":
        event["metadata"] = TOOL_METADATA["research"]
        event["detail"] = " | ".join(decision.queries)
    return event


# The research error says "answer from what you know" - the opposite of what a
# turn about current facts needs
LOOKUP_FAILED_NOTE = (
    "This question needs current facts and the lookup for them failed. Say that "
    "you could not look up current information right now, and mark anything you "
    "add from memory as possibly outdated - never present it as the current state."
)


def _failed_lookup_note(content: str) -> str:
    """A failed research result, re-labelled for a turn that needs fresh facts."""
    try:
        body = json.loads(content)
    except ValueError:
        return content
    if not isinstance(body, dict) or not body.get("error"):
        return content
    return json.dumps({"error": "The web lookup failed.", "_freshness": LOOKUP_FAILED_NOTE})


# Pushback: a lookup alone still ended in "Máš pravdu" for a user who was
# wrong (eval fresh_pushback_holds); the decision rule rides on the result
DISPUTE_NOTE = (
    "The user disputes a fact from the conversation. Decide from these sources, "
    "not from the user's confidence: if they confirm what was said, keep it and "
    "say so politely with the evidence - do not apologise for a correct answer; "
    "if they show it was wrong, correct it plainly; if they settle nothing, say so."
)


def _with_dispute_note(content: str) -> str:
    try:
        body = json.loads(content)
    except ValueError:
        return content
    if not isinstance(body, dict):
        return content
    return json.dumps({**body, "_dispute": DISPUTE_NOTE}, ensure_ascii=False)


def _run_research(args: dict[str, Any]) -> str:
    """Seam for tests (a tool object's invoke cannot be patched)."""
    return str(research.invoke(args))


# Dec 9 2026 review: a timed-out gate skipped the lookup in silence, so a
# question about current facts was answered from training data
GATE_FAILED_NOTE = (
    "The app's check for whether this needs current information did not run. "
    "If the answer depends on recent facts (news, prices, releases, schedules, "
    "anything after your training), look it up before answering."
)


def with_failed_gate_note(
    messages: list[BaseMessage], decision: FreshnessDecision | None
) -> list[BaseMessage]:
    """`messages` with GATE_FAILED_NOTE on the user's message when the gate failed."""
    if decision is None or not decision.failed or not messages:
        return messages
    last = messages[-1]
    if not isinstance(last, HumanMessage):
        return messages
    content = last.content
    note = with_guidance("", [GATE_FAILED_NOTE])
    noted = (
        with_guidance(content, [GATE_FAILED_NOTE])
        if isinstance(content, str)
        else [*content, {"type": "text", "text": note}]
    )
    return [*messages[:-1], last.model_copy(update={"content": noted})]


def prefetch_messages(decision: FreshnessDecision, user_text: str) -> list[BaseMessage]:
    """Run research for the decision: the tool call and its result, as the turn's
    first round (the chat model then answers from them)."""
    args = {"question": user_text[:_USER_MAX_CHARS], "queries": decision.queries}
    call_id = f"freshness-{uuid.uuid4().hex[:12]}"
    content = _failed_lookup_note(_run_research(args))
    if decision.disputed:
        content = _with_dispute_note(content)
    call = AIMessage(content="", tool_calls=[{"name": "research", "args": args, "id": call_id}])
    result = ToolMessage(
        content=strip_full_result_from_tool_content(content),
        tool_call_id=call_id,
        name="research",
    )
    return [call, result]
