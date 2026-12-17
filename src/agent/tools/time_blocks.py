"""plan_time_blocks: propose private calendar time for the user's tasks, or a
change to it. read_next_week: the week after this one, to plan it.

The planner's card: which task gets which time, beside its deadline; a moved
one says where it was. Only the user's yes changes the calendar, and the same rules are checked again right before the
events are written - a schedule that changed meanwhile fails with its reason,
it is never planned differently under an old yes. Todoist is not touched.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import asdict, replace
from datetime import timedelta
from functools import partial
from typing import TYPE_CHECKING, Any

from langchain_core.tools import tool
from pydantic import BaseModel, Field

from src.agent.prompt_dashboard import week_data
from src.agent.proposals import (
    EDITED_BY_USER,
    ProposalFailedError,
    card_shown,
    file_proposal,
    register_kind,
)
from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import tool_error
from src.agent.tools.planner import user_tokens
from src.db.models import Proposal, ProposalOption, db
from src.services.planner.dashboard import build_planner_dashboard
from src.services.planner.google_calendar import (
    CalendarWriteError,
    delete_own_event,
    insert_own_event,
    patch_event,
)
from src.services.planner.models import PlannerDashboard
from src.services.planner.time_blocks import (
    MAX_BLOCKS,
    TimeBlock,
    all_tasks,
    block_problems,
    day_label,
    days_through_next_week,
    due_label,
    event_body,
    event_times,
    moment,
    reserved_blocks,
    span,
)
from src.utils.clock import local_today, utc_now
from src.utils.logging import get_logger

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

logger = get_logger(__name__)

KIND = "time_blocks"


class TimeBlockArg(BaseModel):
    """One block of time for one task."""

    task_id: str = Field(description="The task's `id` in the schedule data")
    start: str = Field(description="Local start, YYYY-MM-DDTHH:MM")
    end: str = Field(description="Local end, YYYY-MM-DDTHH:MM")
    event_id: str | None = Field(
        default=None, description="Move this reserved time (its `event_id`) instead of adding one"
    )
    adds: bool = Field(
        default=False, description="More time for a task that already has some reserved"
    )


def _fresh_dashboard(user_id: str) -> PlannerDashboard:
    """Today to the end of next week, past every cache."""
    _, todoist_token, calendar_token, garmin_token = user_tokens(user_id)
    return build_planner_dashboard(
        todoist_token=todoist_token,
        calendar_token=calendar_token,
        garmin_token=garmin_token,
        user_id=user_id,
        force_refresh=True,
        db=db,
        days=days_through_next_week(local_today()),
    )


def _parse(blocks: list[TimeBlockArg], dashboard: PlannerDashboard) -> list[TimeBlock] | str:
    """The blocks with their tasks' titles, in time order, or what is wrong."""
    titles = {task.id: task.content for task in all_tasks(dashboard)}
    reserved = reserved_blocks(dashboard)
    parsed = []
    for block in blocks:
        start, end = moment(block.start), moment(block.end)
        if start is None or end is None:
            return f"start and end must be YYYY-MM-DDTHH:MM, not {block.start!r} and {block.end!r}"
        moved = reserved.get(block.event_id) if block.event_id else None
        if block.event_id and (moved is None or moved.task_id != block.task_id):
            return f"event {block.event_id} is not time reserved for task {block.task_id}"
        title = titles.get(block.task_id, block.task_id)
        # A new event's id, made now: approving twice cannot make a second one
        event_id = block.event_id or uuid.uuid4().hex
        was = moved.was if moved else None
        parsed.append(TimeBlock(block.task_id, title, start, end, event_id, was, block.adds))
    return sorted(parsed, key=lambda block: block.start)


def _parse_released(event_ids: list[str], dashboard: PlannerDashboard) -> list[TimeBlock] | str:
    reserved = reserved_blocks(dashboard)
    if unknown := [event_id for event_id in event_ids if event_id not in reserved]:
        return f"not time reserved for a task: {', '.join(unknown)}"
    return sorted((reserved[i] for i in dict.fromkeys(event_ids)), key=lambda block: block.start)


def _things(count: int, one: str, many: str) -> str:
    return one if count == 1 else many.format(count)


def _summary(blocks: list[TimeBlock], released: list[TimeBlock]) -> str:
    new = sum(1 for block in blocks if block.was is None)
    if new == len(blocks) and not released:
        return _things(new, "Reserve time for a task", "Reserve time for {} tasks")
    if not blocks:
        return _things(len(released), "Release reserved time", "Release {} reserved times")
    if not new and not released:
        return _things(len(blocks), "Move reserved time", "Move {} reserved times")
    return "Change the plan"


def _button(blocks: list[TimeBlock], released: list[TimeBlock]) -> str:
    if any(block.was for block in blocks) or (blocks and released):
        return "Change the plan" if len(blocks) + len(released) > 1 else "Move it"
    if released:
        return "Release time"
    return _things(len(blocks), "Reserve time", "Reserve {} time blocks")


@tool
def plan_time_blocks(
    blocks: list[TimeBlockArg] | None = None, release: list[str] | None = None
) -> str:
    """Propose time in the user's own calendar for working on their Todoist tasks,
    or a change to time already reserved.

    Use it whenever they ask you to plan a day or a week, find time for a task, fix
    a plan that no longer fits, or agree to your suggestion of focus time for a task.
    The user sees a card with each task, its time and its deadline, and only their
    yes changes the calendar: say in your reply that it waits for that. A changed
    proposal is this tool again with everything that should be on the card.

    To repair a plan, move only what no longer fits (`event_id`) and leave the rest
    off the card. Release time (its event id in `release`) when its task is done or
    the user gives it up. When only a shorter time is free, offer that and say how
    much is missing.

    The rules it enforces: only free time (an event with "takes_my_time": false is
    someone else's and does not count), nothing in the past or after next week, and
    nothing after the task's deadline. The night (23:00-06:00) is for sleep: never
    offer it unless the user asks for it. Todoist dates are deadlines: never move one
    to make a plan fit - when the time is too short, say how much is missing.

    Args:
        blocks: up to 8 blocks, each {task_id, start, end}, times local. Split a long
            task only when the user wants to. Estimate a length you don't know and
            say that it is your estimate.
        release: event ids of reserved time to give up.
    """
    _, user_id = get_conversation_context()
    if not user_id:
        return tool_error("Not proposed: this works only in the planner.", retriable=False)
    blocks, release = blocks or [], release or []
    if not 1 <= len(blocks) + len(release) <= MAX_BLOCKS:
        return tool_error(f"Not proposed: give 1-{MAX_BLOCKS} blocks.")
    dashboard = _fresh_dashboard(user_id)
    parsed, released = _parse(blocks, dashboard), _parse_released(release, dashboard)
    if isinstance(parsed, str):
        return tool_error(f"Not proposed: {parsed}.")
    if isinstance(released, str):
        return tool_error(f"Not proposed: {released}.")
    if problems := block_problems(dashboard, parsed, utc_now(), released):
        logger.info("Time blocks refused", extra={"blocks": len(parsed), "problems": len(problems)})
        return tool_error(
            "Not proposed: " + " ".join(problems) + " Choose other free time, or tell the user "
            "what does not fit. Training sessions move only in their program's chat."
        )
    return card_shown(_file(parsed, released, dashboard))


def _row(block: TimeBlock) -> dict[str, object]:
    """A block as the card keeps it (read back by _from_row)."""
    row: dict[str, object] = {
        "task_id": block.task_id,
        "title": block.title,
        "start": block.start.isoformat(),
        "end": block.end.isoformat(),
        "event_id": block.event_id,
    }
    if block.was:
        row["was"] = [value.isoformat() for value in block.was]
    if block.adds:
        row["adds"] = True
    return row


def _from_row(row: dict[str, Any]) -> TimeBlock | None:
    start, end = moment(row["start"]), moment(row["end"])
    if start is None or end is None:
        return None
    was_start, was_end = (moment(value) for value in row.get("was") or (None, None))
    was = (was_start, was_end) if was_start and was_end else None
    return TimeBlock(
        row["task_id"], row["title"], start, end, row["event_id"], was, bool(row.get("adds"))
    )


def _when(start: datetime, end: datetime) -> str:
    return f"{day_label(start)}, {span(start, end)}"


def _moved_from(block: TimeBlock) -> str:
    """ "was 14:15–15:15": the day too when it was another one."""
    if not block.was:
        return ""
    same_day = day_label(block.was[0]) == day_label(block.start)
    return f" · was {span(*block.was) if same_day else _when(*block.was)}"


def _card(
    blocks: list[TimeBlock],
    released: list[TimeBlock],
    dashboard: PlannerDashboard,
    *,
    edited: bool = False,
) -> tuple[dict[str, object], ProposalOption]:
    """A card's rows (the blocks, then what is released) and its option."""
    tasks = {task.id: task for task in all_tasks(dashboard)}
    details: dict[str, object] = {
        # The deadline wraps as one piece
        _when(b.start, b.end): f"{b.title}{_moved_from(b)} · "
        + due_label(tasks[b.task_id], b.start).replace(" ", "\u00a0")
        for b in blocks
    }
    details |= {f"Release {_when(b.start, b.end)}": b.title for b in released}
    payload: dict[str, object] = {
        "blocks": [_row(b) for b in blocks],
        "released": [_row(b) for b in released],
    }
    if edited:
        payload[EDITED_BY_USER] = True
    option: ProposalOption = {
        "label": _button(blocks, released),
        "description": "Only in your own Google Calendar. Todoist deadlines stay as they are."
        if released or any(b.was for b in blocks)
        else "Private, in your Google Calendar. Todoist deadlines stay as they are.",
        "payload": payload,
    }
    return details, option


def _counts(blocks: list[TimeBlock], released: list[TimeBlock]) -> dict[str, int]:
    """For the log: how often plans are made, and how often repaired."""
    moved = sum(1 for block in blocks if block.was)
    return {"blocks": len(blocks), "moved": moved, "released": len(released)}


def _file(
    blocks: list[TimeBlock], released: list[TimeBlock], dashboard: PlannerDashboard
) -> Proposal:
    details, option = _card(blocks, released, dashboard)
    logger.info("Time blocks proposed", extra=_counts(blocks, released))
    return file_proposal(KIND, _summary(blocks, released), details, [option])


class BlockEditError(Exception):
    """The new time cannot be reserved; str(e) says why."""


def edit_block(proposal: Proposal, block_id: str, start: str, minutes: int) -> Proposal:
    """Give one block of an open card another start or length, by the plan's rules.

    The card's other blocks stay as they are. Raises BlockEditError.
    """
    blocks, released = _approved(proposal.options[0])
    begins = moment(start)
    if begins is None or block_id not in {block.event_id for block in blocks}:
        raise BlockEditError("That time block is not on the card.")
    ends = begins + timedelta(minutes=minutes)
    changed = sorted(
        (
            replace(block, start=begins, end=ends) if block.event_id == block_id else block
            for block in blocks
        ),
        key=lambda block: block.start,
    )
    dashboard = _fresh_dashboard(proposal.user_id)
    problems = block_problems(dashboard, changed, utc_now(), released)
    logger.info("Time block edited", extra={"minutes": minutes, "problems": len(problems)})
    if problems:
        raise BlockEditError(" ".join(problems))
    details, option = _card(changed, released, dashboard, edited=True)
    db.extend_proposal(proposal.id, proposal.summary, details, [option])
    return db.get_proposal(proposal.id, proposal.user_id) or proposal


def _approved(option: ProposalOption) -> tuple[list[TimeBlock], list[TimeBlock]]:
    """(the blocks, what is released) of a card's option."""

    def blocks(key: str) -> list[TimeBlock]:
        rows = option["payload"].get(key)
        parsed = (_from_row(row) for row in (rows if isinstance(rows, list) else []))
        return [block for block in parsed if block]

    return blocks("blocks"), blocks("released")


def _write_changes(
    token: str, blocks: list[TimeBlock], released: list[TimeBlock]
) -> tuple[dict[str, list[str]], list[str]]:
    """(what was done, by verb; what Google did not take)."""
    done: dict[str, list[str]] = {}
    failed: list[str] = []

    def attempt(verb: str, block: TimeBlock, write: Callable[[], None]) -> None:
        when = f"{block.title}, {day_label(block.start)} {span(block.start, block.end)}"
        try:
            write()
            done.setdefault(verb, []).append(when)
        except CalendarWriteError as e:
            failed.append(f"{when} ({e})")

    for block in released:
        attempt("released", block, partial(delete_own_event, token, block.event_id))
    for block in blocks:
        if block.was:
            times = event_times(block)
            attempt("moved", block, partial(patch_event, token, "primary", block.event_id, times))
        else:
            attempt("reserved", block, partial(insert_own_event, token, event_body(block)))
    return done, failed


def reserve(proposal: Proposal, option: ProposalOption) -> str:
    """Write the approved plan to the user's calendar, after checking it again."""
    blocks, released = _approved(option)
    _, _, calendar_token, _ = user_tokens(proposal.user_id)
    problems = block_problems(_fresh_dashboard(proposal.user_id), blocks, utc_now(), released)
    if problems or not calendar_token:
        logger.info(
            "Time blocks stale", extra={**_counts(blocks, released), "problems": len(problems)}
        )
        raise ProposalFailedError(
            "the schedule changed since. " + " ".join(problems) + " Ask for a new plan."
        )
    done, failed = _write_changes(calendar_token, blocks, released)
    # The planner reads the calendar again
    db.delete_cached_dashboard(proposal.user_id)
    logger.info(
        "Time blocks reserved",
        extra={
            **{verb: len(done.get(verb, [])) for verb in ("reserved", "moved", "released")},
            "failed": len(failed),
        },
    )
    if not done:
        raise ProposalFailedError("; ".join(failed))
    lines = [f"Time {verb}: {'; '.join(items)}." for verb, items in done.items()]
    if failed:
        lines.append(f"Not done: {'; '.join(failed)}.")
    return " ".join(lines)


@tool
def read_next_week() -> str:
    """Read next week (Monday to Sunday) in the planner: its events, the tasks due
    in it, and how much time each already has reserved (`reserved_minutes`, this week
    included).

    Use it before planning next week; the schedule you already have covers only the
    next 7 days. It is complete: don't read the week again with todoist or
    google_calendar. Then propose with plan_time_blocks, and only what is useful: subtract
    `reserved_minutes` from what a task needs, keep what is already reserved, and leave
    the week alone when nothing needs time. When the work does not fit before its
    deadlines, say how much is missing.
    """
    _, user_id = get_conversation_context()
    if not user_id:
        return tool_error("This works only in the planner.", retriable=False)
    dashboard = _fresh_dashboard(user_id)
    for source, error in (
        ("Google Calendar", dashboard.calendar_error),
        ("Todoist", dashboard.todoist_error),
    ):
        if error:
            return tool_error(f"{source} did not answer: {error}")
    minutes: dict[str, int] = {}
    for block in reserved_blocks(dashboard).values():
        length = round((block.end - block.start).total_seconds() / 60)
        minutes[block.task_id] = minutes.get(block.task_id, 0) + length
    logger.info("Next week read")
    return json.dumps(week_data(asdict(dashboard), minutes), ensure_ascii=False)


register_kind(KIND, reserve)
