"""plan_time_blocks: propose private calendar time for the user's tasks.

The planner's card: which task gets which time, beside its deadline. Only the
user's yes reserves it, and the same rules are checked again right before the
events are written - a schedule that changed meanwhile fails with its reason,
it is never planned differently under an old yes. Todoist is not touched.
"""

from __future__ import annotations

import uuid

from langchain_core.tools import tool
from pydantic import BaseModel, Field

from src.agent.proposals import ProposalFailedError, card_shown, file_proposal, register_kind
from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import tool_error
from src.agent.tools.planner import user_tokens
from src.db.models import Proposal, ProposalOption, db
from src.services.planner.dashboard import build_planner_dashboard
from src.services.planner.google_calendar import CalendarWriteError, insert_own_event
from src.services.planner.models import PlannerDashboard
from src.services.planner.time_blocks import (
    MAX_BLOCKS,
    TimeBlock,
    all_tasks,
    block_problems,
    day_label,
    due_label,
    event_body,
    moment,
    span,
)
from src.utils.clock import utc_now
from src.utils.logging import get_logger

logger = get_logger(__name__)

KIND = "time_blocks"


class TimeBlockArg(BaseModel):
    """One block of time for one task."""

    task_id: str = Field(description="The task's `id` in the schedule data")
    start: str = Field(description="Local start, YYYY-MM-DDTHH:MM")
    end: str = Field(description="Local end, YYYY-MM-DDTHH:MM")


def _fresh_dashboard(user_id: str) -> PlannerDashboard:
    _, todoist_token, calendar_token, garmin_token = user_tokens(user_id)
    return build_planner_dashboard(
        todoist_token=todoist_token,
        calendar_token=calendar_token,
        garmin_token=garmin_token,
        user_id=user_id,
        force_refresh=True,
        db=db,
    )


def _parse(blocks: list[TimeBlockArg], dashboard: PlannerDashboard) -> list[TimeBlock] | str:
    """The blocks with their tasks' titles, in time order, or what is wrong."""
    titles = {task.id: task.content for task in all_tasks(dashboard)}
    parsed = []
    for block in blocks:
        start, end = moment(block.start), moment(block.end)
        if start is None or end is None:
            return f"start and end must be YYYY-MM-DDTHH:MM, not {block.start!r} and {block.end!r}"
        title = titles.get(block.task_id, block.task_id)
        parsed.append(TimeBlock(block.task_id, title, start, end))
    return sorted(parsed, key=lambda block: block.start)


def _summary(count: int) -> str:
    return "Reserve time for a task" if count == 1 else f"Reserve time for {count} tasks"


@tool
def plan_time_blocks(blocks: list[TimeBlockArg]) -> str:
    """Propose time in the user's own calendar for working on their Todoist tasks.

    Use it whenever they ask you to plan a day, find time for a task, or agree to
    your suggestion of focus time for a task. The user sees a card with each task,
    its time and its deadline, and only their yes reserves it. A changed plan is
    this tool again with every block that should be on the card.

    The rules it enforces: only free time (an event with "takes_my_time": false is
    someone else's and does not count), nothing in the past, and nothing after the
    task's deadline. The night (23:00-06:00) is for sleep: never offer it unless the
    user asks for it. Todoist dates are deadlines: never move one to make a plan fit -
    when the time is too short, say how much is missing.

    Args:
        blocks: 1-8 blocks, each {task_id, start, end}, times local. Split a long
            task only when the user wants to. Estimate a length you don't know and
            say that it is your estimate.
    """
    _, user_id = get_conversation_context()
    if not user_id:
        return tool_error("Not proposed: this works only in the planner.", retriable=False)
    if not 1 <= len(blocks) <= MAX_BLOCKS:
        return tool_error(f"Not proposed: give 1-{MAX_BLOCKS} blocks.")
    dashboard = _fresh_dashboard(user_id)
    parsed = _parse(blocks, dashboard)
    if isinstance(parsed, str):
        return tool_error(f"Not proposed: {parsed}.")
    if problems := block_problems(dashboard, parsed, utc_now()):
        logger.info("Time blocks refused", extra={"blocks": len(parsed), "problems": len(problems)})
        return tool_error(
            "Not proposed: " + " ".join(problems) + " Choose other free time, or tell the user "
            "what does not fit. Training sessions move only in their program's chat."
        )
    return card_shown(_file(parsed, dashboard))


def _file(blocks: list[TimeBlock], dashboard: PlannerDashboard) -> Proposal:
    tasks = {task.id: task for task in all_tasks(dashboard)}
    details = {
        # The deadline wraps as one piece
        f"{day_label(b.start)}, {span(b.start, b.end)}": f"{b.title} · "
        + due_label(tasks[b.task_id], b.start).replace(" ", "\u00a0")
        for b in blocks
    }
    payload: dict[str, object] = {
        # The events' ids, made now: approving twice cannot make a second event
        "blocks": [
            {
                "task_id": b.task_id,
                "title": b.title,
                "start": b.start.isoformat(),
                "end": b.end.isoformat(),
                "event_id": uuid.uuid4().hex,
            }
            for b in blocks
        ]
    }
    label = "Reserve time" if len(blocks) == 1 else f"Reserve {len(blocks)} time blocks"
    option: ProposalOption = {
        "label": label,
        "description": "Private, in your Google Calendar. Todoist deadlines stay as they are.",
        "payload": payload,
    }
    logger.info("Time blocks proposed", extra={"blocks": len(blocks)})
    return file_proposal(KIND, _summary(len(blocks)), details, [option])


def _approved_blocks(option: ProposalOption) -> list[tuple[TimeBlock, str]]:
    rows = option["payload"].get("blocks")
    approved = []
    for row in rows if isinstance(rows, list) else []:
        start, end = moment(row["start"]), moment(row["end"])
        if start and end:
            approved.append((TimeBlock(row["task_id"], row["title"], start, end), row["event_id"]))
    return approved


def reserve(proposal: Proposal, option: ProposalOption) -> str:
    """Write the approved blocks to the user's calendar, after checking them again."""
    approved = _approved_blocks(option)
    _, _, calendar_token, _ = user_tokens(proposal.user_id)
    problems = block_problems(
        _fresh_dashboard(proposal.user_id), [block for block, _ in approved], utc_now()
    )
    if problems or not calendar_token:
        logger.info("Time blocks stale", extra={"blocks": len(approved), "problems": len(problems)})
        raise ProposalFailedError(
            "the schedule changed since. " + " ".join(problems) + " Ask for a new plan."
        )
    done: list[str] = []
    failed: list[str] = []
    for block, event_id in approved:
        when = f"{block.title}, {day_label(block.start)} {span(block.start, block.end)}"
        try:
            insert_own_event(calendar_token, event_body(block, event_id))
            done.append(when)
        except CalendarWriteError as e:
            failed.append(f"{when} ({e})")
    # The planner reads the calendar again
    db.delete_cached_dashboard(proposal.user_id)
    logger.info("Time blocks reserved", extra={"reserved": len(done), "failed": len(failed)})
    if not done:
        raise ProposalFailedError("; ".join(failed))
    line = "Time reserved: " + "; ".join(done) + "."
    return f"{line} Not reserved: {'; '.join(failed)}." if failed else line


register_kind(KIND, reserve)
