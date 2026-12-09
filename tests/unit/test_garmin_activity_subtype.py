"""A subtype filter ("trail_running") still lists those activities.

Dec 9 2026 prod: Garmin's activity search filters by parent type only and
answered a subtype with HTTP 400 "Activity type cannot be an activity sub type";
the turn got an error instead of the runs it asked for.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock, patch

from src.agent.tools.garmin import garmin_connect


def _activity(i: int, type_key: str) -> dict[str, Any]:
    return {"activityId": i, "activityName": f"A{i}", "activityType": {"typeKey": type_key}}


def _garmin() -> MagicMock:
    everything = [
        _activity(1, "trail_running"),
        _activity(2, "running"),
        _activity(3, "trail_running"),
    ]

    def by_date(_start: str, _end: str, activity_type: str | None) -> list[dict[str, Any]]:
        if activity_type == "trail_running":
            raise Exception("400 Client Error: Activity type cannot be an activity sub type")
        return everything

    garmin = MagicMock()
    garmin.get_activities_by_date.side_effect = by_date
    return garmin


def _invoke(**args: Any) -> dict[str, Any]:
    with patch("src.agent.tools.garmin.get_garmin_client", return_value=_garmin()):
        return dict(json.loads(garmin_connect.invoke({"action": "get_activities", **args})))


def test_a_subtype_is_filtered_here_when_garmin_refuses_it() -> None:
    result = _invoke(activity_type="trail_running")
    assert [a["activityId"] for a in result["activities"]] == [1, 3]
    assert result["count"] == 2


def test_a_parent_type_still_goes_to_garmin() -> None:
    result = _invoke(activity_type="running")
    assert result["count"] == 3
