"""list_events covers every calendar the user selected, not just primary.

Dec 9 2026: the daily briefing listed calendar_id="primary" (as the tool's
docstring advised) while its user had a second, personal calendar selected:
every briefing missed that calendar's events. An explicitly named calendar is
still listed alone.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.agent.tools.google_calendar import google_calendar

_EVENTS: dict[str, list[dict[str, Any]]] = {
    "primary": [
        {"id": "w1", "summary": "Standup", "start": {"dateTime": "2026-12-09T10:00:00+01:00"}},
        {"id": "both", "summary": "Shared", "start": {"dateTime": "2026-12-09T12:00:00+01:00"}},
    ],
    "me@home.example": [
        {"id": "h1", "summary": "Dentist", "start": {"dateTime": "2026-12-09T08:00:00+01:00"}},
        {"id": "both", "summary": "Shared", "start": {"dateTime": "2026-12-09T12:00:00+01:00"}},
    ],
}


def _api(method: str, endpoint: str, token: str, params: Any = None, data: Any = None) -> Any:
    if endpoint == "/users/me/calendarList":
        return {"items": [{"id": "work@example.com", "primary": True, "summary": "Work"}]}
    calendar = endpoint.split("/")[2].replace("%40", "@")
    if calendar not in _EVENTS:
        raise Exception("Google Calendar API error (404): not found")
    return {"items": _EVENTS[calendar]}


@pytest.fixture
def api() -> Iterator[MagicMock]:
    user = MagicMock(google_calendar_selected_ids=["primary", "me@home.example"])
    database = MagicMock()
    database.get_user_by_id.return_value = user
    with (
        patch("src.agent.tools.google_calendar.Config.GOOGLE_CALENDAR_CLIENT_ID", "id"),
        patch("src.agent.tools.google_calendar.Config.GOOGLE_CALENDAR_CLIENT_SECRET", "s"),
        patch(
            "src.agent.tools.google_calendar._get_google_calendar_access_token",
            return_value=("tok", "work@example.com"),
        ),
        patch("src.agent.tools.google_calendar.get_conversation_context", return_value=("c", "u")),
        patch("src.agent.tools.google_calendar.db", database),
        patch(
            "src.agent.tools.google_calendar._google_calendar_api_request", side_effect=_api
        ) as mock,
    ):
        yield mock


def _list(**args: Any) -> dict[str, Any]:
    return dict(json.loads(google_calendar.invoke({"action": "list_events", **args})))


@pytest.mark.parametrize("calendar_id", [None, "primary"])
def test_the_default_listing_covers_every_selected_calendar(
    api: MagicMock, calendar_id: str | None
) -> None:
    result = _list(**({"calendar_id": calendar_id} if calendar_id else {}))
    summaries = [e["summary"] for e in result["events"]]
    # Merged in start order, an event on both calendars once
    assert summaries == ["Dentist", "Standup", "Shared"]
    assert result["count"] == 3
    assert {e["calendar_id"] for e in result["events"]} == {"primary", "me@home.example"}


def test_a_named_calendar_is_listed_alone(api: MagicMock) -> None:
    result = _list(calendar_id="me@home.example")
    assert [e["summary"] for e in result["events"]] == ["Dentist", "Shared"]


def test_a_calendar_that_fails_is_named_and_the_rest_still_listed(api: MagicMock) -> None:
    database = MagicMock()
    database.get_user_by_id.return_value = MagicMock(
        google_calendar_selected_ids=["primary", "gone@example.com"]
    )
    with patch("src.agent.tools.google_calendar.db", database):
        result = _list()
    assert [e["summary"] for e in result["events"]] == ["Standup", "Shared"]
    assert "gone@example.com" in result["unavailable_calendars"]


# ---- long ranges list compactly (Jan 2 2027: six weeks of events was 381k characters)

_LONG = {"time_min": "2026-12-09T00:00:00+01:00", "time_max": "2027-01-20T00:00:00+01:00"}
_WEEK = {"time_min": "2026-12-07T00:00:00+01:00", "time_max": "2026-12-14T00:00:00+01:00"}
_RICH = {
    "id": "r1",
    "summary": "Review",
    "description": "Agenda " * 200,
    "status": "confirmed",
    "htmlLink": "https://www.google.com/calendar/event?eid=abc",
    "location": "Room 4",
    "organizer": {"email": "boss@example.com"},
    "conferenceData": {"entryPoints": [{"uri": "https://meet.example/x"}]},
    "start": {"dateTime": "2026-12-10T10:00:00+01:00", "timeZone": "Europe/Prague"},
    "end": {"dateTime": "2026-12-10T11:00:00+01:00", "timeZone": "Europe/Prague"},
    "attendees": [
        {"email": "boss@example.com", "responseStatus": "accepted"},
        {"email": "me@home.example", "self": True, "responseStatus": "declined"},
    ],
}


@pytest.fixture
def rich(api: MagicMock, monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    monkeypatch.setitem(_EVENTS, "me@home.example", [_RICH])
    return api


def test_a_long_range_lists_every_event_without_its_details(rich: MagicMock) -> None:
    result = _list(**_LONG)

    assert result["count"] == 3
    [event] = [e for e in result["events"] if e["id"] == "r1"]
    assert event == {
        "id": "r1",
        "calendar_id": "me@home.example",
        "summary": "Review",
        "start": "2026-12-10T10:00:00+01:00",
        "end": "2026-12-10T11:00:00+01:00",
        "location": "Room 4",
        "my_response": "declined",
        "more": ["description", "attendees", "conference"],
    }


def test_a_compact_list_says_how_to_read_the_details(rich: MagicMock) -> None:
    note = _list(**_LONG)["compact"]

    assert "get_event" in note
    assert "calendar_id" in note


def test_a_compact_list_of_one_calendar_names_it_on_each_event(rich: MagicMock) -> None:
    [event] = _list(calendar_id="me@home.example", **_LONG)["events"]
    assert event["calendar_id"] == "me@home.example"


def test_a_week_keeps_its_details(rich: MagicMock) -> None:
    result = _list(**_WEEK)

    assert "compact" not in result
    [event] = [e for e in result["events"] if e["id"] == "r1"]
    assert event["description"] == _RICH["description"]
    assert len(event["attendees"]) == 2


def test_the_details_open_on_a_calendar_with_a_hash_in_its_id(api: MagicMock) -> None:
    """A holiday calendar's id holds a "#": unescaped, the rest of the address was lost."""
    api.side_effect = None
    api.return_value = _RICH
    calendar_id = "cs.czech#holiday@group.v.calendar.google.com"
    call = {"action": "get_event", "calendar_id": calendar_id, "event_id": "r1"}
    event = json.loads(google_calendar.invoke(call))["event"]

    assert event["description"] == _RICH["description"]
    path = api.call_args.args[1]
    assert path == "/calendars/cs.czech%23holiday%40group.v.calendar.google.com/events/r1"
