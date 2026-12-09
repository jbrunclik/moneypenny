"""A tool result that holds less than exists says so (Dec 9 2026 integrations audit).

- garmin get_activities kept the newest 10 with `count` 10: "how many runs this
  month?" answered 10 when there were 25.
- search_memory kept 10 hits with no note.
- google_calendar given only time_min (or only time_max) dropped both and listed
  the next 7 days from now; with neither it started at "now", losing today's
  earlier meetings.
"""

from __future__ import annotations

import json
from collections.abc import Generator
from datetime import datetime
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest

from src.agent.tools.context import set_conversation_context
from src.agent.tools.garmin import garmin_connect
from src.agent.tools.google_calendar import google_calendar
from src.utils.clock import app_tz

if TYPE_CHECKING:
    from src.db.models import Database, User


class TestGarminActivities:
    def _invoke(self, count: int, **args: Any) -> dict[str, Any]:
        activities = [{"activityId": i} for i in range(count)]
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", return_value=activities),
        ):
            return dict(json.loads(garmin_connect.invoke({"action": "get_activities", **args})))

    def test_a_cut_list_gives_the_total_and_says_how_to_get_the_rest(self) -> None:
        result = self._invoke(25)
        assert result["count"] == 10
        assert result["total_in_range"] == 25
        assert "15 more" in result["incomplete"]

    def test_a_whole_list_carries_no_note(self) -> None:
        result = self._invoke(4)
        assert result["count"] == 4
        assert "incomplete" not in result


@pytest.fixture
def memory_context(
    test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> Generator[tuple[Database, User]]:
    import src.agent.tools.memory as memory_module

    monkeypatch.setattr(memory_module, "db", test_database)
    set_conversation_context("conv-1", test_user.id)
    yield test_database, test_user
    set_conversation_context(None, None)


def test_memory_search_says_when_more_matched(memory_context: tuple[Database, User]) -> None:
    from src.agent.tools.memory import search_memory

    database, user = memory_context
    for i in range(13):
        database.add_memory(user.id, f"Trip note {i}: packing list", "fact")

    result = str(search_memory.invoke({"query": "trip note"}))

    assert result.startswith("Found 10 of 13 matching memories")
    assert "narrower" in result


def _listed_range(**args: Any) -> tuple[datetime, datetime]:
    """The timeMin/timeMax list_events sent for these arguments."""
    api = MagicMock(return_value={"items": []})
    with (
        patch("src.agent.tools.google_calendar.Config.GOOGLE_CALENDAR_CLIENT_ID", "id"),
        patch("src.agent.tools.google_calendar.Config.GOOGLE_CALENDAR_CLIENT_SECRET", "s"),
        patch(
            "src.agent.tools.google_calendar._get_google_calendar_access_token",
            return_value=("tok", "me@example.com"),
        ),
        patch("src.agent.tools.google_calendar._google_calendar_api_request", api),
    ):
        google_calendar.invoke({"action": "list_events", "calendar_id": "work", **args})
    params = api.call_args.kwargs["params"]
    return (
        datetime.fromisoformat(params["timeMin"].replace("Z", "+00:00")),
        datetime.fromisoformat(params["timeMax"].replace("Z", "+00:00")),
    )


class TestCalendarRange:
    def test_only_a_start_lists_seven_days_from_it(self) -> None:
        start, end = _listed_range(time_min="2026-12-20T00:00:00+01:00")
        assert start == datetime.fromisoformat("2026-12-20T00:00:00+01:00")
        assert end == datetime.fromisoformat("2026-12-27T00:00:00+01:00")

    def test_only_an_end_lists_the_seven_days_before_it(self) -> None:
        start, end = _listed_range(time_max="2026-12-20T00:00:00+01:00")
        assert start == datetime.fromisoformat("2026-12-13T00:00:00+01:00")
        assert end == datetime.fromisoformat("2026-12-20T00:00:00+01:00")

    def test_no_range_starts_at_local_midnight_today(self) -> None:
        start, _ = _listed_range()
        local = start.astimezone(app_tz())
        assert (local.hour, local.minute) == (0, 0)
