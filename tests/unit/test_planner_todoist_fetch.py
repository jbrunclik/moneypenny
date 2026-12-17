"""Tests for the planner dashboard's Todoist fetch (fetch_todoist_dashboard_data).

Only the HTTP seam (``httpx.get``) is faked.
"""

from __future__ import annotations

from collections.abc import Generator
from datetime import date, timedelta
from typing import Any
from unittest.mock import MagicMock, patch

import httpx
import pytest

from src.services.planner.todoist import fetch_todoist_dashboard_data, tasks_by_id

TODAY = date.today()
YESTERDAY = (TODAY - timedelta(days=1)).isoformat()
TOMORROW = (TODAY + timedelta(days=1)).isoformat()


def _response(status: int = 200, body: Any = None) -> MagicMock:
    response = MagicMock()
    response.status_code = status
    response.json.return_value = body
    response.text = "error body"
    return response


class FakeHttp:
    """Answers GETs by endpoint suffix; an Exception value is raised."""

    def __init__(self) -> None:
        self.routes: dict[str, Any] = {}
        self.urls: list[str] = []
        self.params: list[Any] = []

    def get(self, url: str, **kwargs: Any) -> Any:
        self.urls.append(url)
        self.params.append(kwargs.get("params"))
        endpoint = "/" + url.rsplit("/", 1)[-1]
        answer = self.routes[endpoint]
        if isinstance(answer, list):  # successive pages
            answer = answer.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture
def http() -> Generator[FakeHttp]:
    fake = FakeHttp()
    with patch("httpx.get", fake.get):
        yield fake


def _task(task_id: str, **extra: Any) -> dict[str, Any]:
    return {"id": task_id, "content": f"Task {task_id}", **extra}


class TestFetchTodoistDashboardData:
    def test_splits_overdue_from_upcoming_and_enriches_names(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(
            body={
                "results": [
                    _task("late", due={"date": YESTERDAY}, project_id="p1"),
                    _task(
                        "soon",
                        due={"date": TOMORROW, "string": "tomorrow", "is_recurring": True},
                        project_id="p1",
                        section_id="s1",
                        priority=4,
                        labels=["focus"],
                    ),
                    _task("undated"),
                ]
            }
        )
        http.routes["/sections"] = _response(body={"results": [{"id": "s1", "name": "Doing"}]})
        http.routes["/projects"] = _response(body=[{"id": "p1", "name": "Work"}])

        upcoming, overdue, error = fetch_todoist_dashboard_data("tok")

        assert error is None
        assert [t.id for t in overdue] == ["late"]
        assert [t.id for t in upcoming] == ["soon", "undated"]
        soon = upcoming[0]
        assert soon.project_name == "Work"
        assert soon.section_name == "Doing"
        assert soon.due_string == "tomorrow"
        assert soon.is_recurring is True
        assert soon.priority == 4
        assert soon.labels == ["focus"]
        assert overdue[0].project_name == "Work"
        assert http.urls[0].endswith("/tasks/filter")
        assert http.params[0] == {"query": "7 days | overdue"}

    def test_plain_list_response_without_enrichment_requests(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(body=[_task("a", due={"date": TOMORROW})])

        upcoming, overdue, error = fetch_todoist_dashboard_data("tok")

        assert (len(upcoming), overdue, error) == (1, [], None)
        assert upcoming[0].project_name is None
        # No project/section ids -> no enrichment lookups
        assert len(http.urls) == 1

    def test_unexpected_payload_means_no_tasks(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(body={"unexpected": True})

        assert fetch_todoist_dashboard_data("tok") == ([], [], None)

    def test_failed_enrichment_still_returns_tasks(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(body=[_task("a", project_id="p1", section_id="s1")])
        http.routes["/sections"] = httpx.ConnectError("sections down")
        http.routes["/projects"] = _response(status=500)

        upcoming, _, error = fetch_todoist_dashboard_data("tok")

        assert error is None
        assert upcoming[0].project_name is None
        assert upcoming[0].section_name is None

    @pytest.mark.parametrize("status", [401, 403, 410])
    def test_revoked_access_asks_to_reconnect(self, http: FakeHttp, status: int) -> None:
        http.routes["/filter"] = _response(status=status)

        assert fetch_todoist_dashboard_data("tok") == (
            [],
            [],
            "Todoist access has expired. Please reconnect in Settings.",
        )

    def test_other_api_errors_report_the_status(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(status=503)

        assert fetch_todoist_dashboard_data("tok") == ([], [], "Todoist API error (503)")

    def test_connection_failure_is_reported(self, http: FakeHttp) -> None:
        http.routes["/filter"] = httpx.ConnectError("no route")

        tasks, overdue, error = fetch_todoist_dashboard_data("tok")

        assert (tasks, overdue) == ([], [])
        assert error == "Failed to connect to Todoist: no route"

    def test_malformed_task_is_reported_not_raised(self, http: FakeHttp) -> None:
        http.routes["/filter"] = _response(body=[{"id": "no-content"}])

        tasks, _, error = fetch_todoist_dashboard_data("tok")

        assert tasks == []
        assert error is not None and error.startswith("Error fetching Todoist data:")


class TestEveryPageIsRead:
    """Dec 9 2026: the dashboard read /tasks?filter=..., which API v1 ignores, and
    only its first page - a user with 51+ active tasks got an arbitrary 50, and
    overdue tasks past them never showed."""

    def test_the_cursor_is_followed_to_the_last_page(self, http: FakeHttp) -> None:
        first = [_task(str(i), due={"date": TOMORROW}) for i in range(50)]
        http.routes["/filter"] = [
            _response(body={"results": first, "next_cursor": "c2"}),
            _response(body={"results": [_task("late", due={"date": YESTERDAY})]}),
        ]

        upcoming, overdue, error = fetch_todoist_dashboard_data("tok")

        assert error is None
        assert len(upcoming) == 50
        assert [t.id for t in overdue] == ["late"]
        assert http.params[1] == {"query": "7 days | overdue", "cursor": "c2"}


class TestTasksById:
    """Reserved time whose task the week's filter did not return: done, or due later?"""

    def test_tells_done_from_due_later_and_from_unknown(self, http: FakeHttp) -> None:
        http.routes["/later"] = _response(body=_task("later", due={"date": "2027-03-01"}))
        http.routes["/ticked"] = _response(body=_task("ticked", checked=True))
        http.routes["/deleted"] = _response(404)
        http.routes["/broken"] = _response(503)
        http.routes["/timeout"] = httpx.ConnectTimeout("slow")
        still_open, done = tasks_by_id("tok", ["later", "ticked", "deleted", "broken", "timeout"])
        assert [task.id for task in still_open] == ["later"]
        assert done == {"ticked", "deleted"}
