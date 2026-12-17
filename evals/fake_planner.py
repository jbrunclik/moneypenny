"""The planner chat in evals: a canned dashboard for the prompt and the plan tool.

A case's ``planner:`` block makes its turn a planner turn. Days are keyed by
date; a task is {id, content, due_date, priority?, project_name?} and an event
any PlannerEvent field.
"""

from __future__ import annotations

import contextlib
from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from src.services.planner.dates import day_name
from src.services.planner.models import PlannerDashboard, PlannerDay, PlannerEvent, PlannerTask
from src.services.planner.time_blocks import days_through_next_week
from src.utils.clock import local_today

if TYPE_CHECKING:
    from collections.abc import Iterator


def planner_dashboard(fixture: dict[str, Any], count: int = 7) -> PlannerDashboard:
    """The ``count`` days a case describes, starting today."""
    today = local_today()
    days = []
    for offset in range(count):
        day = today + timedelta(days=offset)
        given = (fixture.get("days") or {}).get(day.isoformat()) or {}
        days.append(
            PlannerDay(
                date=day.isoformat(),
                day_name=day_name(day, today),
                events=[PlannerEvent(**event) for event in given.get("events") or []],
                tasks=[PlannerTask(**task) for task in given.get("tasks") or []],
            )
        )
    return PlannerDashboard(
        days=days,
        overdue_tasks=[PlannerTask(**task) for task in fixture.get("overdue_tasks") or []],
        todoist_connected=True,
        calendar_connected=True,
    )


@contextlib.contextmanager
def fake_planner(fixture: dict[str, Any]) -> Iterator[PlannerDashboard | None]:
    """Serve the case's dashboard to the plan tool (None: not a planner case)."""
    if not fixture:
        yield None
        return
    with patch(
        "src.agent.tools.time_blocks._fresh_dashboard",
        lambda _: planner_dashboard(fixture, days_through_next_week(local_today())),
    ):
        yield planner_dashboard(fixture)
