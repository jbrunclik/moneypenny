"""The background memory review: a cheap pass that adds or patches memories.

Every few user turns (api/helpers/memory_review_trigger.py) the recent turns of
a chat are reread by the fast model, which may return a few add/patch
operations. Each is applied on its own through the memory tool's guards, so one
rejected op does not block the rest. Conservative by design: see
docs/superpowers/specs/2026-11-08-background-memory-review-design.md.
"""

from __future__ import annotations

import json
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, cast

from src.agent.open_loops import ReminderOffer, parse_reminder
from src.agent.prompt_texts.memory_review import (
    MEMORY_REVIEW_PROJECT_BLOCK,
    MEMORY_REVIEW_PROMPT,
    MEMORY_REVIEW_SHARED_RULE,
)
from src.agent.side_models import SideText, run_side_text
from src.agent.tools.memory import MemoryOp, apply_single_op
from src.config import Config
from src.db.models import db
from src.utils.clock import local_today, utc_now
from src.utils.logging import get_logger
from src.utils.memory_ids import matching_memory_ids
from src.utils.service_tier import STANDARD

if TYPE_CHECKING:
    from src.db.models import Memory, Project
    from src.db.models.dataclasses import Message

logger = get_logger(__name__)

_MESSAGE_MAX_CHARS = 2000
_NOTE_ITEM_MAX_CHARS = 60
_NOTE_MAX_ITEMS = 2
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$")


@dataclass
class ReviewResult:
    """What one pass applied (new memory texts and their ops) and its tokens."""

    applied: list[str] = field(default_factory=list)
    ops: list[MemoryOp] = field(default_factory=list)
    # The applied texts that went to the project's memory
    project_applied: list[str] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    # The Gemini tier that served the call (flex bills FLEX_PRICE_RATIO)
    service_tier: str = STANDARD
    model_ms: int = 0
    # The model that served the call, for pricing the pass
    model: str = ""
    # A promise the user made, offered back as a reminder card (open_loops.py)
    reminder: ReminderOffer | None = None
    # Why a remind op the model returned was not kept
    dropped_reminder: str | None = None
    # Remind ops past the first (at most one is offered)
    extra_reminders: int = 0


class UnreadableReviewError(ValueError):
    """The review model's reply is not a JSON list: the pass fails, and the
    trigger retries it from the same cursor on the next turn."""


def parse_ops(text: str) -> list[MemoryOp]:
    """The add/patch ops of the model's reply, capped.

    Raises UnreadableReviewError when the reply is not a JSON list: read as
    "nothing to remember" (before Dec 9 2026), the cursor moved past those
    messages for good.
    """
    data = _decoded(text)
    ops = [
        cast(MemoryOp, item)
        for item in data
        if isinstance(item, dict) and item.get("action") in ("add", "patch")
    ]
    return ops[: Config.MEMORY_REVIEW_MAX_OPS]


def _decoded(text: str) -> list[object]:
    try:
        data = json.loads(_FENCE.sub("", text.strip()))
    except ValueError as e:
        raise UnreadableReviewError(f"not JSON ({len(text)} chars)") from e
    if not isinstance(data, list):
        raise UnreadableReviewError(f"not a list but {type(data).__name__}")
    return data


def parse_reminder_ops(text: str) -> list[dict[str, object]]:
    """The reply's remind ops (open loops), in order."""
    return [
        item for item in _decoded(text) if isinstance(item, dict) and item.get("action") == "remind"
    ]


def _reminder(text: str) -> tuple[ReminderOffer | None, str | None, int]:
    """The first remind op as an offer, why it was dropped (or None), and how
    many more the model returned."""
    ops = parse_reminder_ops(text)
    if not ops:
        return None, None, 0
    parsed = parse_reminder(ops[0], utc_now())
    if isinstance(parsed, str):
        return None, parsed, len(ops) - 1
    return parsed, None, len(ops) - 1


def format_note(applied: list[str], project_name: str | None = None) -> str:
    """The reply's label: up to two items, then "and N more"; for a shared
    project's memory, which project's members now read it."""
    items = [_truncate(text) for text in applied[:_NOTE_MAX_ITEMS]]
    note = ", ".join(items)
    rest = len(applied) - len(items)
    note = f"{note}, and {rest} more" if rest > 0 else note
    if project_name:
        # Leads, so it cannot be read as covering personal items before it
        note = f"shared in {project_name} (its members see it): {note}"
    return note


def _truncate(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= _NOTE_ITEM_MAX_CHARS:
        return text
    return text[: _NOTE_ITEM_MAX_CHARS - 1] + "…"


def _memory_lines(memories: list[Memory], with_ids: bool) -> str:
    if not memories:
        return "(none)"
    if with_ids:
        return "\n".join(f"{m.id} | {m.category or 'fact'} | {m.content}" for m in memories)
    return "\n".join(f"- {m.content}" for m in memories)


def _transcript(messages: list[Message]) -> str:
    """Message text only: tool outputs (fetched pages, files) are left out."""
    lines = []
    for message in messages:
        role = str(message.role)
        content = str(message.content or "").strip()[:_MESSAGE_MAX_CHARS]
        if content:
            lines.append(f"{role.capitalize()}: {content}")
    return "\n\n".join(lines)


def _project_block(project: Project | None) -> str:
    if project is None:
        return ""
    return MEMORY_REVIEW_PROJECT_BLOCK.format(
        name=" ".join(project.name.split()),
        shared_rule=MEMORY_REVIEW_SHARED_RULE if project.shared else "",
        memories=_memory_lines(db.list_project_memories(project.id), with_ids=True),
    )


def build_prompt(user_id: str, messages: list[Message], project: Project | None = None) -> str:
    # A random boundary the conversation cannot forge: text inside it is data
    boundary = f"conversation-{secrets.token_hex(8)}"
    return MEMORY_REVIEW_PROMPT.format(
        boundary=boundary,
        max_ops=Config.MEMORY_REVIEW_MAX_OPS,
        today=local_today().isoformat(),
        weekday=local_today().strftime("%A"),
        memories=_memory_lines(db.list_memories(user_id), with_ids=True),
        deleted=_memory_lines(db.list_deleted_memories(user_id), with_ids=False),
        transcript=_transcript(messages),
        project_block=_project_block(project),
    )


def _call_model(prompt: str) -> SideText:
    """The review's answer, the model that gave it, its tokens (thinking billed
    as output) and the tier that served it."""
    return run_side_text(
        "standard",
        prompt,
        feature="memory_review",
        temperature=0.2,
        thinking_level="low",
        flex=Config.MEMORY_REVIEW_FLEX,
    )


def review_messages(
    user_id: str, conversation_id: str, messages: list[Message], project: Project | None = None
) -> ReviewResult:
    """Review a chat's recent messages and apply what is worth remembering.

    Synchronous (the trigger runs it on a daemon thread; evals call it directly).
    Raises when the model call fails - the caller logs and retries next time.
    """
    started = time.monotonic()
    answer = _call_model(build_prompt(user_id, messages, project))
    result = ReviewResult(
        input_tokens=answer.input_tokens,
        output_tokens=answer.output_tokens,
        service_tier=answer.tier,
        model_ms=round((time.monotonic() - started) * 1000),
        model=answer.model,
    )
    try:
        result.reminder, result.dropped_reminder, result.extra_reminders = _reminder(answer.text)
    except Exception:  # a reminder problem never costs the memory ops
        logger.warning("Open loop not parsed", extra={"user_id": user_id}, exc_info=True)
        result.dropped_reminder = "error"
    project_id = project.id if project else None
    for op in parse_ops(answer.text):
        to_project = _targets_project(op, project_id)
        applied = apply_single_op(user_id, conversation_id, op, project_id)
        if applied is not None:
            result.applied.append(applied)
            result.ops.append(op)
            if to_project:
                result.project_applied.append(applied)
    return result


def _targets_project(op: MemoryOp, project_id: str | None) -> bool:
    """Whether the op writes the project's memory: an add with the project
    scope, or a patch of one of the project's memories."""
    if project_id is None:
        return False
    if op.get("action") == "add":
        return op.get("scope") == "project"
    ref = str(op.get("id") or "").strip()
    project_ids = [m.id for m in db.list_project_memories(project_id)]
    return bool(ref) and len(matching_memory_ids(ref, project_ids)) == 1


def review_note(result: ReviewResult, project_name: str | None, shared: bool) -> str:
    """The reply's label: the personal items, then the project's - named as
    the project's (members read them) only in a shared project."""
    if not (project_name and shared and result.project_applied):
        return format_note(result.applied)
    personal = [text for text in result.applied if text not in result.project_applied]
    project_note = format_note(result.project_applied, project_name=project_name)
    return f"{format_note(personal)}; {project_note}" if personal else project_note
