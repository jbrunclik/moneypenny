"""A tool result that holds less than exists says so (Dec 9 2026 integrations audit).

- garmin get_activities kept the newest 10 with `count` 10: "how many runs this
  month?" answered 10 when there were 25.
- search_memory kept 10 hits with no note.
- google_calendar given only time_min (or only time_max) dropped both and listed
  the next 7 days from now; with neither it started at "now", losing today's
  earlier meetings.

Dec 24 2026, found while adding the scan for such cuts (rule B13): the recent
chats, past-chat hits, saved workouts, recent activities, extra research
queries and a page's products were cut without a word, and a PDF past the
checked pages was reported as checked.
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

    def test_a_raised_limit_returns_every_activity_as_a_summary(self) -> None:
        """Dec 9 2026 review: limit past 50 turned the list into the string
        "[N items omitted ...]" - following the note above gave nothing to count."""
        activities = [
            {
                "activityId": i,
                "activityName": f"Run {i}",
                "activityType": {"typeKey": "running"},
                "startTimeLocal": "2026-11-01 07:00:00",
                "distance": 10_000.0,
                "duration": 3000.0,
                "splitSummaries": [{"x": 1}] * 30,
            }
            for i in range(120)
        ]
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", return_value=activities),
        ):
            result = json.loads(garmin_connect.invoke({"action": "get_activities", "limit": 120}))
        assert result["count"] == 120
        assert isinstance(result["activities"], list) and len(result["activities"]) == 120
        first = result["activities"][0]
        assert (first["id"], first["distance_km"], first["type"]) == (0, 10.0, "running")
        assert "splitSummaries" not in first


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

    @pytest.mark.parametrize(
        "args",
        [
            {"time_min": "2026-12-10T00:00:00", "time_max": "2026-12-10T23:59:59"},
            {"time_min": "2026-12-10T00:00:00"},
            {"time_max": "2026-12-10T23:59:59"},
        ],
    )
    def test_bounds_without_an_offset_are_sent_as_local_time_with_one(
        self, args: dict[str, str]
    ) -> None:
        """Dec 10 2026: the briefing prefetch sent "2026-12-10T00:00:00" and
        Google rejected the whole list with 400 Bad Request - it requires an
        RFC 3339 offset - so the morning briefing had no calendar."""
        start, end = _listed_range(**args)
        assert start.tzinfo is not None and end.tzinfo is not None
        for key, sent in (("time_min", start), ("time_max", end)):
            if key in args:
                assert sent == datetime.fromisoformat(args[key]).replace(tzinfo=app_tz())


class TestPastChats:
    @pytest.fixture
    def chats(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> Generator[None]:
        import src.agent.tools.conversation_search as module

        monkeypatch.setattr(module, "db", test_database)
        set_conversation_context("current-conv", test_user.id)
        for i in range(5):
            conv = test_database.create_conversation(test_user.id, f"Trip {i}")
            test_database.add_message(conv.id, "user", "packing list for the mountains")
        yield
        set_conversation_context(None, None)

    @pytest.mark.usefixtures("chats")
    @pytest.mark.parametrize("args", [{}, {"query": "packing list"}])
    def test_a_cut_list_says_there_are_more(self, args: dict[str, str]) -> None:
        from src.agent.tools.conversation_search import search_conversations

        cut = str(search_conversations.invoke({**args, "limit": 3}))
        whole = str(search_conversations.invoke({**args, "limit": 5}))

        assert "there are more" in cut.splitlines()[0]
        assert "there are more" not in whole


@pytest.mark.parametrize(("saved", "more"), [(100, True), (99, False)])
def test_a_full_page_of_workouts_says_there_may_be_more(saved: int, more: bool) -> None:
    from src.agent.tools.garmin_workout import garmin_workout

    with (
        patch("src.agent.tools.garmin_workout.get_garmin_client", return_value=MagicMock()),
        patch(
            "src.agent.tools.garmin_workout.safe_api_call",
            return_value=[{"workoutId": i} for i in range(saved)],
        ),
    ):
        result = json.loads(garmin_workout.invoke({"action": "list"}))

    assert ("note" in result) is more


def test_a_readiness_snapshot_says_its_activities_are_the_newest_few() -> None:
    with (
        patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
        patch(
            "src.agent.tools.garmin.safe_api_call",
            return_value=[{"activityId": i} for i in range(12)],
        ),
    ):
        result = json.loads(garmin_connect.invoke({"action": "get_readiness_snapshot"}))

    assert len(result["recent_activities"]) == 5
    assert "5 of 12" in result["recent_activities_note"]


def test_research_names_the_queries_it_did_not_run() -> None:
    from src.agent.tools.research import research
    from src.config import Config

    queries = [f"query {i}" for i in range(Config.WEB_SEARCH_MAX_BATCH_QUERIES + 2)]
    page = {"title": "T", "url": "https://a", "snippet": "s"}
    with (
        patch("src.agent.tools.research.search_web", return_value=[page]),
        patch("src.agent.tools.research.fetch_page_text", return_value=("page", None)),
    ):
        result = json.loads(research.invoke({"question": "q", "queries": queries}))

    assert result["not_searched"] == queries[-2:]


def test_a_page_with_more_products_gives_their_number() -> None:
    from src.agent.tools.product_data import product_data_line

    offer = '"offers":{"@type":"Offer","price":"10","priceCurrency":"CZK"}'
    markup = "".join(
        f'<script type="application/ld+json">{{"@type":"Product","name":"P{i}",{offer}}}</script>'
        for i in range(5)
    )

    assert "2 more on the page" in product_data_line(f"<html>{markup}</html>")


def test_a_long_pdf_is_confirmed_only_as_far_as_it_was_checked() -> None:
    from src.agent.tools.docker_sandbox import ExecResult
    from src.agent.tools.pdf_check import PDF_CHECK_MAX_PAGES, check_pdfs

    session = MagicMock()
    report = {"plan.pdf": {"pages": PDF_CHECK_MAX_PAGES + 5, "off_page": [], "overlaps": []}}
    session.run.return_value = ExecResult(exit_code=0, stdout=json.dumps(report), stderr="")

    note = check_pdfs(session, ["plan.pdf"])

    assert note is not None
    assert f"only the first {PDF_CHECK_MAX_PAGES} were checked" in note
