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
