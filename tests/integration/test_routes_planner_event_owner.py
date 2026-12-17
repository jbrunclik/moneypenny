"""PUT /api/planner/event-owner: who takes care of a shared calendar's event."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from src.services.planner.google_calendar import CalendarWriteError

if TYPE_CHECKING:
    from flask.testing import FlaskClient

    from src.db.models import Database, User

URL = "/api/planner/event-owner"
CALENDAR = "family@group.calendar.google.com"


@pytest.fixture
def family(test_database: Database, test_user: User) -> User:
    """Another member; both selected the family calendar."""
    other = test_database.get_or_create_user(email="other@example.com", name="Petr Novak")
    for user in (test_user, other):
        test_database.update_user_google_calendar_tokens(
            user.id, "access", refresh_token="refresh", email=user.email
        )
        test_database.update_user_calendar_selected_ids(user.id, ["primary", CALENDAR])
    return other


def _put(
    client: FlaskClient, headers: dict[str, str], owner: str, usual: bool = False
) -> tuple[int, list[tuple[object, ...]]]:
    with (
        patch("src.api.routes.planner.get_valid_calendar_access_token", return_value="token"),
        patch("src.api.routes.planner.patch_event") as patched,
    ):
        body = {"calendar_id": CALENDAR, "event_id": "e1", "owner_ids": [owner], "usual": usual}
        response = client.put(URL, headers=headers, json=body)
    return response.status_code, [call.args for call in patched.call_args_list]


def test_saves_it_on_the_event(
    client: FlaskClient, auth_headers: dict[str, str], family: User, test_database: Database
) -> None:
    status, calls = _put(client, auth_headers, family.id)
    assert status == 204
    owner = {"extendedProperties": {"shared": {"moneypenny_owner": family.id}}}
    assert calls == [("token", CALENDAR, "e1", owner)]
    assert test_database.kv_list(family.id, "planner_usual_owner") == []


def test_usual_is_the_calendars_answer_for_every_member(
    client: FlaskClient,
    auth_headers: dict[str, str],
    family: User,
    test_user: User,
    test_database: Database,
) -> None:
    assert _put(client, auth_headers, family.id, usual=True)[0] == 204
    for user in (family, test_user):
        assert test_database.kv_list(user.id, "planner_usual_owner") == [(CALENDAR, family.id)]


def test_only_members_can_have_it(
    client: FlaskClient, auth_headers: dict[str, str], family: User
) -> None:
    assert _put(client, auth_headers, "someone-else") == (400, [])


def test_a_calendar_that_is_not_shared_is_not_found(
    client: FlaskClient, auth_headers: dict[str, str], test_user: User
) -> None:
    assert _put(client, auth_headers, test_user.id) == (404, [])


def test_a_calendar_one_can_only_view(
    client: FlaskClient, auth_headers: dict[str, str], family: User, test_database: Database
) -> None:
    refused = CalendarWriteError("You can only view this calendar, not change it.")
    with (
        patch("src.api.routes.planner.get_valid_calendar_access_token", return_value="token"),
        patch("src.api.routes.planner.patch_event", side_effect=refused),
    ):
        body = {"calendar_id": CALENDAR, "event_id": "e1", "owner_ids": [family.id], "usual": True}
        response = client.put(URL, headers=auth_headers, json=body)
    assert response.status_code == 409
    assert "only view" in response.get_json()["error"]["message"]
    # Nothing is stored for the others on the word of someone Google refused
    assert test_database.kv_list(family.id, "planner_usual_owner") == []
