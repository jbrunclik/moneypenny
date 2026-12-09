"""The planner dashboard reads a calendar's whole week (fetch_calendar_dashboard_data).

Dec 9 2026: each calendar was read with maxResults=30 and its nextPageToken
ignored, so a busy week lost its later events; the week also started at
"now", so today's earlier meetings were missing. Only ``httpx.get`` is faked.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.services.planner.google_calendar import fetch_calendar_dashboard_data
from src.utils.clock import app_tz


def _response(body: Any) -> MagicMock:
    response = MagicMock(status_code=200)
    response.json.return_value = body
    return response


def _event(i: int) -> dict[str, Any]:
    return {
        "id": f"e{i}",
        "summary": f"Meeting {i}",
        "start": {"dateTime": f"2026-12-10T{8 + i % 10:02d}:00:00+01:00"},
        "end": {"dateTime": f"2026-12-10T{9 + i % 10:02d}:00:00+01:00"},
    }


class FakeCalendar:
    def __init__(self) -> None:
        self.params: list[dict[str, Any]] = []

    def get(self, url: str, **kwargs: Any) -> MagicMock:
        if url.endswith("/calendarList"):
            return _response({"items": []})
        params = dict(kwargs.get("params") or {})
        self.params.append(params)
        if params.get("pageToken") == "p2":
            return _response({"items": [_event(i) for i in range(30, 45)]})
        return _response({"items": [_event(i) for i in range(30)], "nextPageToken": "p2"})


@pytest.fixture
def calendar() -> Iterator[FakeCalendar]:
    fake = FakeCalendar()
    with patch("src.services.planner.google_calendar.httpx.get", fake.get):
        yield fake


def test_every_page_of_the_week_is_read(calendar: FakeCalendar) -> None:
    events, error = fetch_calendar_dashboard_data("tok", ["primary"])

    assert error is None
    assert len(events) == 45
    assert calendar.params[1]["pageToken"] == "p2"


def test_the_week_starts_at_local_midnight_today(calendar: FakeCalendar) -> None:
    fetch_calendar_dashboard_data("tok", ["primary"])

    start = datetime.fromisoformat(calendar.params[0]["timeMin"].replace("Z", "+00:00"))
    local = start.astimezone(app_tz())
    assert (local.hour, local.minute, local.second) == (0, 0, 0)
