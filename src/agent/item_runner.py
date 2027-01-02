"""Run a watcher, a recurring item or a standing job; deliver a result into its chat.

A run uses the agent machinery (ChatAgent in autonomous mode) with a
JobContext that permission checks and the schedule tool read.

- A light item (no grants) reads untrusted web pages, so it gets only the web
  tools (RUN_TOOL_NAMES: no files, no kv store), not the user's memories, and
  a stored report that looks like injected instructions is not replayed into
  the next run. In a standing chat it also sees the chat's instructions and
  state, so a coach's check-in knows the program.
- A standing job (grants set: an agent's schedule) runs with its grants (plus
  the safe basics, request_approval and kv_store), its model, the chat's
  standing context, and the chat's history unless fresh_context; the user's
  memories only when manage_memory is granted. Its approvals and run rows name
  the job, and its cost rows carry job_id (its daily budget).

Cost is recorded against the item's chat: on the delivered message, or under a
synthetic message id for a silent run ("silent:") and for one that paused for
an approval or failed ("unfinished:").
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import TYPE_CHECKING, Literal, TypedDict
from zoneinfo import ZoneInfo

from src.agent.agent import ChatAgent
from src.agent.briefing_prefetch import briefing_prefetch
from src.agent.daily_briefing import SYSTEM_TYPE_DAILY_BRIEFING
from src.agent.note_uses import extract_note_uses
from src.agent.prompt_texts.scheduled_items import (
    NO_PREVIOUS_RESULT,
    RECURRING_RUN_PROMPT,
    STANDING_JOB_TASK,
    WATCHER_RUN_PROMPT,
)
from src.agent.run_context import (
    JobContext,
    build_trigger_message,
    clear_job_context,
    is_silent_reply,
    record_approval_request,
    run_history,
    set_job_context,
)
from src.agent.standing import StandingContext
from src.agent.standing_context import load_standing_context
from src.agent.tool_outputs import build_tool_outputs
from src.agent.tool_results import get_full_tool_results, set_current_request_id
from src.agent.tools import set_conversation_context, tools_for_grants
from src.agent.tools.request_approval import ApprovalRequestedException
from src.agent.turn_usage import TokenTotals, collecting_model_usage
from src.config import Config
from src.db.models import db
from src.db.models.dataclasses import NoteShown
from src.enums import MessageRole
from src.services.costs import calculate_and_save_message_cost
from src.services.push import notification_lines, send_push_to_user
from src.utils.files import UploadedFile
from src.utils.images import (
    extract_code_output_files_from_tool_results,
    extract_generated_images_from_tool_results,
)
from src.utils.logging import get_logger
from src.utils.model_access import turn_slot
from src.utils.model_roles import Slot
from src.utils.threat_patterns import find_injection

if TYPE_CHECKING:
    from langchain_core.tools import BaseTool

    from src.db.models import Message, User
    from src.db.models.dataclasses import ItemKind, ScheduledItem

logger = get_logger(__name__)

_MARKS = r"[`*]*"
# [DONE] opening the reply (with a following '.', ':' or dash), closing it,
# or alone on a line of its own anywhere - never quoted inside a sentence
_DONE_AT_START = re.compile(
    rf"^\s*{_MARKS}\[done\]{_MARKS}\s*[.:\-\u2013\u2014]?\s*", re.IGNORECASE
)
_DONE_AT_END = re.compile(rf"\s*{_MARKS}\[done\]{_MARKS}\.?\s*$", re.IGNORECASE)
_DONE_LINE = re.compile(
    rf"^[ \t]*{_MARKS}\[done\]{_MARKS}\.?[ \t]*(?:\n|$)", re.IGNORECASE | re.MULTILINE
)
_NAME_MAX_CHARS = 40
ALL_GRANTS = "*"
RUN_TOOL_NAMES = frozenset({"web_search", "fetch_url", "research"})
_PUSH_BODY_CHARS = 160
_PUSH_TITLE_CHARS = 100  # the briefing's summary line as the title
_KIND_TITLES: dict[str, str] = {
    "reminder": "Reminder",
    "check_in": "Check-in",
    "watcher": "Watcher",
    "recurring": "Recurring",
}


@dataclass
class RunOutcome:
    """What a run produced: nothing new, a report, the end condition met, or a failure."""

    # "approval": a standing job paused on an approval request (already
    # posted into the chat and pushed)
    status: Literal["silent", "report", "done", "failed", "approval"]
    text: str
    error: str | None = None
    # Saves the run's cost against a message id (the delivered turn, or a
    # synthetic one for a silent run); None when there is no cost to record
    record_cost: Callable[[str], None] | None = None
    # The run's tool calls, saved with the delivered turn: later questions in
    # the chat, and a Continue after a stopped run, reuse them (tool_outputs.py)
    tool_outputs: list[dict[str, str]] | None = None
    # The model that wrote the report when the run's own was down (the chat
    # path stores the same on messages.model_fallback)
    model_fallback: str | None = None
    # Files and images the run made, attached to the delivered turn
    files: list[UploadedFile] = field(default_factory=list)
    # The topic notes the run read or changed, labelling the delivered turn
    topic_notes: list[NoteShown] | None = None


class _RunExtras(TypedDict):
    """What a run leaves besides its text (RunOutcome's fields)."""

    record_cost: Callable[[str], None]
    tool_outputs: list[dict[str, str]] | None
    model_fallback: str | None
    files: list[UploadedFile]
    topic_notes: list[NoteShown] | None


def parse_reply(raw: str) -> RunOutcome:
    """Silent, done (the [DONE] marker at the very start or end), or a report."""
    if is_silent_reply(raw):
        return RunOutcome("silent", "")
    for pattern in (_DONE_AT_START, _DONE_AT_END, _DONE_LINE):
        if pattern.search(raw):
            return RunOutcome("done", pattern.sub("", raw, count=1).strip())
    return RunOutcome("report", raw.strip())


def _standing_goals(item: ScheduledItem, standing: StandingContext | None) -> str:
    """The run's goals: the item's text, after the chat's standing context
    (instructions and state) when the chat is a standing chat."""
    task = STANDING_JOB_TASK.format(text=item.text) if item.standing else item.text
    if standing is None:
        return task
    parts = [f"# This chat: {standing.name}", standing.instructions]
    # A light item reads the web with no grants: never hand it the chat's
    # personal data (an injected page could send it out via fetch_url)
    if standing.data and item.standing:
        parts.append(standing.data)
    return "\n\n".join([*parts, task])


@dataclass
class _RunSetup:
    """What a run is told about itself: its name, goals, model and history mode."""

    name: str
    goals: str
    slot: Slot
    timezone: str
    fresh_context: bool
    briefing: bool = False  # the Daily Briefing: its sources are fetched up front


def _run_setup(item: ScheduledItem, user: User) -> _RunSetup:
    conv = db.get_conversation(item.conversation_id, user.id)
    standing = load_standing_context(conv, user) if conv else None
    # A standing job runs as its chat (approval pushes and the prompt name the
    # agent); a light item by its text
    name = standing.name if item.standing and standing else item.text[:_NAME_MAX_CHARS]
    return _RunSetup(
        name=name,
        goals=_standing_goals(item, standing),
        slot=turn_slot(user.email, item.model),
        timezone=item.timezone or Config.APP_TIMEZONE,
        fresh_context=item.fresh_context if item.standing else True,
        briefing=bool(item.standing and conv and conv.standing_type == SYSTEM_TYPE_DAILY_BRIEFING),
    )


def _remembers(item: ScheduledItem) -> bool:
    """Memories feed only standing jobs granted manage_memory (or all tools)."""
    return item.grants is not None and bool({"manage_memory", ALL_GRANTS} & set(item.grants))


def _run_message(item: ScheduledItem, trigger: str, message: str | None) -> str:
    if item.standing:
        return build_trigger_message(trigger, message)
    previous = item.last_result or NO_PREVIOUS_RESULT
    if find_injection(previous):
        previous = NO_PREVIOUS_RESULT
    if item.kind == "watcher":
        return WATCHER_RUN_PROMPT.format(
            text=item.text, end_condition=item.end_condition or "", last_result=previous
        )
    return RECURRING_RUN_PROMPT.format(text=item.text, last_result=previous)


RunTrigger = Literal["scheduled", "manual", "agent_trigger", "approval"]


def _tools(item: ScheduledItem) -> list[BaseTool]:
    tools = tools_for_grants(item.grants, item.user_id)
    return tools if item.standing else [t for t in tools if t.name in RUN_TOOL_NAMES]


def _chat(
    setup: _RunSetup,
    user: User,
    item: ScheduledItem,
    request_id: str,
    run: tuple[RunTrigger, str | None],
) -> tuple[str, _RunExtras]:
    trigger, message = run
    tools = _tools(item)
    chat_agent = ChatAgent(
        slot=setup.slot,
        anonymous_mode=False,
        is_planning=False,
        is_autonomous=True,
        agent_context={
            "name": setup.name,
            "description": None,
            "schedule": item.schedule,
            "timezone": setup.timezone,
            "goals": setup.goals,
            "tools": [t.name for t in tools],
            "trigger_type": trigger,
            "fresh_context": setup.fresh_context,
        },
        tools=tools,
        # The user's memories only for a job granted manage_memory; the rest
        # of the user context (language, saved places) always
        include_memories=_remembers(item),
    )
    history = [] if setup.fresh_context else run_history(item, item.conversation_id)
    # One parallel round before the model starts: on OpenAI the briefing's
    # lookups ran one per round and the run hit its wrap-up notice part-way
    prefetched = (
        briefing_prefetch(tools, datetime.now(ZoneInfo(setup.timezone)).date().isoformat())
        if setup.briefing
        else None
    )
    raw, _, usage, result_messages = chat_agent.chat_batch(
        text=_run_message(item, trigger, message),
        files=None,
        history=history,
        force_tools=None,
        user_name=user.name,
        # Light items get no user context at all (web-reading, no grants)
        user_id=user.id if item.standing else None,
        custom_instructions=user.custom_instructions,
        is_planning=False,
        prefetched=prefetched,
    )
    tool_results = get_full_tool_results(request_id)  # pops: read once, now
    tool_outputs = build_tool_outputs(result_messages, stopped=bool(usage.get("stopped_by")))

    def record_cost(message_id: str) -> None:
        try:
            _save_cost(message_id)
        except Exception:  # the result reached the user: a lost cost row is not a failed run
            logger.warning(
                "Scheduled item cost not recorded", extra={"item_id": item.id}, exc_info=True
            )

    def _save_cost(message_id: str) -> None:
        calculate_and_save_message_cost(
            message_id,
            item.conversation_id,
            item.user_id,
            str(usage.get("model_fallback") or chat_agent.model_name),
            usage,
            tool_results,
            len(raw),
            mode="item",
            # Every item's runs carry its id: its daily budget counts them
            job_id=item.id,
        )

    return raw, {
        "record_cost": record_cost,
        "tool_outputs": tool_outputs,
        "model_fallback": usage.get("model_fallback"),
        "files": [
            *extract_generated_images_from_tool_results(tool_results),
            *extract_code_output_files_from_tool_results(tool_results),
        ],
        "topic_notes": extract_note_uses(result_messages, item.user_id, request_id) or None,
    }


def _save_unfinished_cost(item: ScheduledItem, request_id: str, spent: TokenTotals) -> None:
    """Record what a run spent before it paused for an approval or failed: no
    usage comes back then. One row per model that answered; never raises."""
    # A delegate's own calls are in `spent` already: only images are left to add
    results = [
        r for r in get_full_tool_results(request_id) if "_delegate_usage" not in str(r["content"])
    ]
    for model, used in spent.by_model.items():
        try:
            calculate_and_save_message_cost(
                f"unfinished:{uuid.uuid4()}",
                item.conversation_id,
                item.user_id,
                model,
                {
                    "input_tokens": used.input_tokens,
                    "output_tokens": used.output_tokens,
                    "cached_input_tokens": used.cached_tokens,
                    "cache_write_tokens": used.cache_write_tokens,
                },
                results,
                0,
                mode="item",
                job_id=item.id,
            )
        except Exception:  # the run's outcome stands without its cost row
            logger.warning(
                "Scheduled item cost not recorded", extra={"item_id": item.id}, exc_info=True
            )
        results = []  # counted once


def run_model_item(
    item: ScheduledItem,
    user: User,
    *,
    trigger: RunTrigger = "scheduled",
    message: str | None = None,
    trigger_chain: list[str] | None = None,
) -> RunOutcome:
    """Run a watcher, recurring item or standing job; never raises (errors are 'failed').

    `message` carries a triggering agent's instructions or an approval's
    outcome into a standing job's run; `trigger_chain` the agents upstream.
    """
    setup = _run_setup(item, user)
    execution_id = db.create_execution(item.id, trigger).id if item.standing else None
    request_id = str(uuid.uuid4())
    set_current_request_id(request_id)
    set_conversation_context(item.conversation_id, user.id)
    context = JobContext(
        item=item, user=user, name=setup.name, trigger_chain=[*(trigger_chain or []), item.id]
    )
    set_job_context(context)
    spent = TokenTotals()
    try:
        with collecting_model_usage(spent):
            raw, extras = _chat(setup, user, item, request_id, (trigger, message))
    except ApprovalRequestedException as e:
        _save_unfinished_cost(item, request_id, spent)
        if execution_id is None:  # a light item has no request_approval tool
            return RunOutcome("failed", "", error=str(e))
        record_approval_request(e, context, item.conversation_id, execution_id)
        return RunOutcome("approval", "")
    except Exception as e:  # any tool/model error: the scheduler counts a failure
        logger.warning(
            "Scheduled item run failed",
            extra={"item_id": item.id, "user_id": user.id, "error": str(e)},
            exc_info=True,
        )
        _save_unfinished_cost(item, request_id, spent)
        if execution_id is not None:
            db.update_execution(execution_id, status="failed", error_message=str(e))
        return RunOutcome("failed", "", error=str(e))
    finally:
        set_current_request_id(None)
        set_conversation_context(None, None)
        clear_job_context()
    if execution_id is not None:
        db.update_execution(execution_id, status="completed")
    outcome = replace(parse_reply(raw), **extras)
    if outcome.status == "silent":
        extras["record_cost"](f"silent:{uuid.uuid4()}")
    return outcome


def delivery_label(kind: ItemKind, when: datetime, tz: str, outcome: str | None = None) -> str:
    """'Check-in · Fri 18:00', 'Watcher · found', 'Recurring · Mon 09:00'..."""
    title = _KIND_TITLES[kind]
    if outcome:
        return f"{title} · {outcome}"
    return f"{title} · {when.astimezone(ZoneInfo(tz)).strftime('%a %H:%M')}"


def _push_text(item: ScheduledItem, text: str) -> tuple[str, str]:
    """A delivery's push (title, body). A standing job's is titled with its
    chat (the coach) and shows the report's first line; the Daily Briefing's
    first line sums up the day, so it is the title and the next line the body.
    A light item's is titled with its kind."""
    lines = notification_lines(text)
    first = lines[0] if lines else ""
    if not item.standing:
        return _KIND_TITLES[item.kind], first[:_PUSH_BODY_CHARS]
    conv = db.get_conversation(item.conversation_id, item.user_id)
    briefing = conv is not None and conv.standing_type == SYSTEM_TYPE_DAILY_BRIEFING
    # The title is the lock screen's most trusted line: a summary that looks
    # injected (it read pages, events, tasks) keeps the chat's name instead
    if briefing and first and not find_injection(first):
        rest = lines[1] if len(lines) > 1 else ""
        return first[:_PUSH_TITLE_CHARS], rest[:_PUSH_BODY_CHARS]
    title = conv.title if conv is not None and conv.title else _KIND_TITLES[item.kind]
    return title, first[:_PUSH_BODY_CHARS]


def deliver(
    item: ScheduledItem,
    text: str,
    label: str,
    push: bool = True,
    outcome: RunOutcome | None = None,
) -> Message:
    """Post `text` into the item's chat as a labelled assistant turn (and push it)."""
    message = db.add_message(
        item.conversation_id,
        MessageRole.ASSISTANT,
        text,
        files=(outcome.files or None) if outcome is not None else None,
        delivery={"kind": item.kind, "label": label},
        tool_outputs=outcome.tool_outputs if outcome is not None else None,
        model_fallback=outcome.model_fallback if outcome is not None else None,
        topic_notes=outcome.topic_notes if outcome is not None else None,
    )
    if outcome is not None and outcome.record_cost is not None:
        outcome.record_cost(message.id)
    if push:
        (title, body), tag = _push_text(item, text), f"item-{item.id}"
        if item.standing:  # one notification per job, replaced by its next run
            tag = f"job-{item.id}"
        send_push_to_user(
            item.user_id,
            title,
            body,
            url=f"/#/conversations/{item.conversation_id}",
            tag=tag,
        )
    logger.info(
        "Scheduled item delivered",
        extra={"item_id": item.id, "user_id": item.user_id, "label": label, "pushed": push},
    )
    return message
