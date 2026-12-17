"""Time blocks: private calendar time for a Todoist task.

A task's Todoist date is its deadline and is never moved; a time block says
when the work happens. A block is an ordinary event on the user's own
calendar that names its task in a private extended property, so the planner
can show it on the task and no second schedule exists.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from itertools import pairwise
from typing import TYPE_CHECKING

from src.services.planner.dates import due_day, parse_date
from src.utils.clock import app_tz, local_date_start, local_today, to_local

if TYPE_CHECKING:
    from collections.abc import Container, Iterable, Sequence

    from src.services.planner.models import PlannerDashboard, PlannerEvent, PlannerTask

# The event's private extended property: the Todoist task's id
TASK_PROPERTY = "moneypenny_task"
MAX_BLOCKS = 8


@dataclass(frozen=True)
class TimeBlock:
    """A time to work on one task, new or moved from where it is reserved."""

    task_id: str
    title: str
    start: datetime
    end: datetime
    event_id: str = ""
    # The reserved time this one replaces (its event is ``event_id``)
    was: tuple[datetime, datetime] | None = None
    # On top of time the task already has
    adds: bool = False


def moment(value: str | None) -> datetime | None:
    """An ISO datetime as an aware one; without an offset it is local wall time."""
    if not value or "T" not in value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))  # tz-naive: checked below
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=app_tz())


def deadline(task: PlannerTask) -> datetime | None:
    """When the task is due: its time, else the end of its local day."""
    if timed := moment(task.due_date):
        return timed
    day = parse_date(task.due_date)
    if day is None:
        return None
    return local_date_start(day + timedelta(days=1))


def all_tasks(dashboard: PlannerDashboard) -> list[PlannerTask]:
    dated = (task for day in dashboard.days for task in day.tasks)
    return [*dashboard.overdue_tasks, *dated, *dashboard.later_tasks]


def days_through_next_week(today: date) -> int:
    """How many days from today reach the end (Sunday) of next week: 8-14."""
    return 14 - today.weekday()


def _timed_events(dashboard: PlannerDashboard) -> list[tuple[PlannerEvent, datetime, datetime]]:
    """Events with a start and an end (all-day ones do not fill the day)."""
    timed = []
    for day in dashboard.days:
        for event in day.events:
            start, end = moment(event.start), moment(event.end)
            if not event.is_all_day and start and end:
                timed.append((event, start, end))
    return timed


def clock(value: datetime) -> str:
    return to_local(value).strftime("%H:%M")


def day_label(value: datetime | date) -> str:
    """Like "Thu 17 Dec"."""
    day = to_local(value) if isinstance(value, datetime) else value
    return f"{day.strftime('%a')} {day.day} {day.strftime('%b')}"


def span(start: datetime, end: datetime) -> str:
    return f"{clock(start)}–{clock(end)}"


def due_label(task: PlannerTask, on: datetime | None = None) -> str:
    """The task's deadline in a few words; on that same day (``on``), just the time."""
    day = due_day(task.due_date)
    same_day = on is not None and day == to_local(on).date()
    if timed := moment(task.due_date):
        return f"due {clock(timed)}" if same_day else f"due {day_label(timed)} {clock(timed)}"
    if same_day:
        return "due that day"
    return f"due {day_label(day)}" if day else "no due date"


def _block_problem(
    block: TimeBlock,
    task: PlannerTask | None,
    events: Iterable[tuple[PlannerEvent, datetime, datetime]],
    now: datetime,
    last_day_end: datetime,
) -> str | None:
    """Why this block cannot be reserved, or None."""
    if task is None:
        return f"“{block.title}” is not an open task due by the end of next week."
    if block.end <= block.start:
        return f"“{task.content}”: the end must be after the start."
    if block.start < now:
        return f"“{task.content}”: {clock(block.start)} has already passed."
    if block.end > last_day_end:
        return f"“{task.content}”: only this week and the next can be planned."
    due = deadline(task)
    if due and due > now and block.end > due:
        return (
            f"“{task.content}” is {due_label(task)}: {span(block.start, block.end)} ends after it."
        )
    for event, start, end in events:
        if event.task_id == task.id and end > now and not (block.was or block.adds):
            return (
                f"“{task.content}” already has {day_label(start)}, {span(start, end)} reserved "
                f"(event {event.id}): move that event, or set adds when it needs more time."
            )
        if event.takes_my_time and block.start < end and start < block.end:
            return (
                f"“{task.content}”: {span(block.start, block.end)} overlaps "
                f"“{event.summary}” ({span(start, end)})."
            )
    return None


def reserved_blocks(dashboard: PlannerDashboard) -> dict[str, TimeBlock]:
    """The time reserved in the user's calendar, by event id."""
    return {
        event.id: TimeBlock(event.task_id, event.summary, start, end, event.id, (start, end))
        for event, start, end in _timed_events(dashboard)
        if event.task_id
    }


def _changed_since(
    dashboard: PlannerDashboard, changed: Iterable[TimeBlock], now: datetime
) -> list[str]:
    """Reserved time that is not where the plan thinks it is, or has begun."""
    reserved = reserved_blocks(dashboard)
    problems = []
    for block in changed:
        if block.was is None:
            continue
        current = reserved.get(block.event_id)
        if current is None or current.was != block.was or current.task_id != block.task_id:
            problems.append(f"The time reserved for “{block.title}” has changed meanwhile.")
        elif block.was[0] <= now:
            problems.append(f"The time reserved for “{block.title}” has already begun.")
    return problems


def block_problems(
    dashboard: PlannerDashboard,
    blocks: Sequence[TimeBlock],
    now: datetime,
    released: Sequence[TimeBlock] = (),
) -> list[str]:
    """Why these blocks cannot be reserved as they are; empty when they can.

    The time that ``blocks`` move away from and that ``released`` gives up is free.
    """
    if dashboard.calendar_error or not dashboard.calendar_connected:
        return ["Google Calendar did not answer, so the free time is not known."]
    if dashboard.todoist_error or not dashboard.todoist_connected:
        return ["Todoist did not answer, so the deadlines are not known."]
    tasks = {task.id: task for task in all_tasks(dashboard)}
    given_up = {block.event_id for block in (*blocks, *released) if block.was}
    events = [row for row in _timed_events(dashboard) if row[0].id not in given_up]
    last_day_end = local_date_start(local_today(now) + timedelta(days=len(dashboard.days)))
    problems = _changed_since(dashboard, (*blocks, *released), now)
    problems += [
        problem
        for block in blocks
        if (problem := _block_problem(block, tasks.get(block.task_id), events, now, last_day_end))
    ]
    in_order = sorted(blocks, key=lambda block: block.start)
    problems += [
        f"“{first.title}” and “{second.title}” overlap each other."
        for first, second in pairwise(in_order)
        if second.start < first.end
    ]
    return problems


def _misfit(
    block: TimeBlock,
    task: PlannerTask | None,
    events: Iterable[tuple[PlannerEvent, datetime, datetime]],
    done_tasks: Container[str],
    now: datetime,
) -> str | None:
    """Why time already reserved no longer fits, in a few words, or None."""
    if block.task_id in done_tasks:
        return "Task is done"
    for event, start, end in events:
        if event.id == block.event_id or not event.takes_my_time:
            continue
        if block.start < end and start < block.end:
            return f"Overlaps {event.summary}, {span(start, end)}"
    due = deadline(task) if task else None
    if task and due and due > now and block.end > due:
        return f"Ends after the deadline, {due_label(task, block.start)}"
    return None


def flag_misfits(dashboard: PlannerDashboard, done_tasks: Container[str], now: datetime) -> None:
    """Mark the upcoming reserved time that a change around it has broken."""
    tasks = {task.id: task for task in all_tasks(dashboard)}
    timed = _timed_events(dashboard)
    reserved = reserved_blocks(dashboard)
    for event, start, _ in timed:
        block = reserved.get(event.id)
        if block and start > now:
            event.task_done = block.task_id in done_tasks
            event.needs_change = _misfit(block, tasks.get(block.task_id), timed, done_tasks, now)


def event_times(block: TimeBlock) -> dict[str, object]:
    return {
        "start": {"dateTime": block.start.isoformat()},
        "end": {"dateTime": block.end.isoformat()},
    }


def event_body(block: TimeBlock) -> dict[str, object]:
    """The Google event for a block. Its id is ours, so sending it twice makes one event."""
    return {
        "id": block.event_id,
        "summary": block.title,
        **event_times(block),
        "visibility": "private",
        "extendedProperties": {"private": {TASK_PROPERTY: block.task_id}},
    }
