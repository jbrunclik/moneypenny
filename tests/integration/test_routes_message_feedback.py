"""Answer feedback routes: a thumbs-down with a reason on a reply a model wrote
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md)."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

import pytest

from src.enums import MessageRole

if TYPE_CHECKING:
    from flask.testing import FlaskClient

    from src.db.models import Database, User

NOTE = "It mixed up Tuesday and Thursday"


def _reply(db: Database, user: User, *, cost: bool = True) -> tuple[str, str, str]:
    conv = db.create_conversation(user.id, "Ballet")
    question = db.add_message(conv.id, MessageRole.USER, "When is ballet?")
    reply = db.add_message(conv.id, MessageRole.ASSISTANT, "On Tuesdays.")
    if cost:
        db.save_message_cost(reply.id, conv.id, user.id, "gpt-5.2", 100, 20, 0.001)
    return conv.id, question.id, reply.id


def _shown(client: FlaskClient, headers: dict[str, str], conv_id: str) -> dict[str, object]:
    data = client.get(f"/api/conversations/{conv_id}", headers=headers).get_json()
    return {m["id"]: m.get("feedback") for m in data["messages"]}


def test_put_then_get_conversation_shows_it(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    conv_id, question_id, reply_id = _reply(test_database, test_user)
    response = client.put(
        f"/api/messages/{reply_id}/feedback", json={"reason": "wrong"}, headers=auth_headers
    )
    assert response.status_code == 200
    assert response.get_json() == {"reason": "wrong", "note": None}
    shown = _shown(client, auth_headers, conv_id)
    assert shown[reply_id] == {"reason": "wrong", "note": None}
    assert shown[question_id] is None


def test_put_other_with_a_note(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    _, _, reply_id = _reply(test_database, test_user)
    response = client.put(
        f"/api/messages/{reply_id}/feedback",
        json={"reason": "other", "note": NOTE},
        headers=auth_headers,
    )
    assert response.status_code == 200
    assert response.get_json() == {"reason": "other", "note": NOTE}


@pytest.mark.parametrize(
    "body",
    [
        {"reason": "wrong", "note": NOTE},  # a note needs "other"
        {"reason": "other", "note": "x" * 301},  # too long
        {"reason": "rude"},  # unknown
        {},
    ],
)
def test_bad_bodies_are_400(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    body: dict[str, object],
) -> None:
    _, _, reply_id = _reply(test_database, test_user)
    response = client.put(f"/api/messages/{reply_id}/feedback", json=body, headers=auth_headers)
    assert response.status_code == 400


def test_delete_clears_it(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    conv_id, _, reply_id = _reply(test_database, test_user)
    client.put(f"/api/messages/{reply_id}/feedback", json={"reason": "wrong"}, headers=auth_headers)
    for _ in range(2):  # idempotent
        response = client.delete(f"/api/messages/{reply_id}/feedback", headers=auth_headers)
        assert response.status_code == 204
    assert _shown(client, auth_headers, conv_id)[reply_id] is None


@pytest.mark.parametrize("case", ["question", "no_cost", "other_user", "unknown"])
def test_not_ratable_is_404(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    case: str,
) -> None:
    _, question_id, reply_id = _reply(test_database, test_user, cost=case != "no_cost")
    target = {"question": question_id, "unknown": "no-such-message"}.get(case, reply_id)
    if case == "other_user":
        other = test_database.get_or_create_user(email="other@example.com", name="Other")
        _, _, target = _reply(test_database, other)
    for method in (client.put, client.delete):
        response = method(
            f"/api/messages/{target}/feedback", json={"reason": "wrong"}, headers=auth_headers
        )
        assert response.status_code == 404, (case, method)


def test_the_log_line_never_carries_the_note(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    _, _, reply_id = _reply(test_database, test_user)
    client.put(
        f"/api/messages/{reply_id}/feedback",
        json={"reason": "other", "note": NOTE},
        headers=auth_headers,
    )
    [line] = [r for r in caplog.records if r.getMessage() == "Answer feedback"]
    assert (getattr(line, "action", None), getattr(line, "has_note", None)) == ("set", True)
    assert (getattr(line, "reason", None), getattr(line, "model", None)) == ("other", "gpt-5.2")
    assert all(NOTE not in str(vars(r)) for r in caplog.records)


def test_change_logs_changed_and_delete_logs_removed(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    _, _, reply_id = _reply(test_database, test_user)
    url = f"/api/messages/{reply_id}/feedback"
    client.put(url, json={"reason": "wrong"}, headers=auth_headers)
    client.put(url, json={"reason": "too_long"}, headers=auth_headers)
    client.delete(url, headers=auth_headers)
    client.delete(url, headers=auth_headers)  # nothing left: no line
    actions = [
        getattr(r, "action", None) for r in caplog.records if r.getMessage() == "Answer feedback"
    ]
    assert actions == ["set", "changed", "removed"]


def test_an_anonymous_chat_takes_none_but_can_drop_what_it_had(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    conv_id, _, reply_id = _reply(test_database, test_user)
    url = f"/api/messages/{reply_id}/feedback"
    client.put(url, json={"reason": "wrong"}, headers=auth_headers)
    test_database.set_conversation_anonymous_mode(conv_id, test_user.id, True)
    assert client.put(url, json={"reason": "too_long"}, headers=auth_headers).status_code == 404
    assert client.delete(url, headers=auth_headers).status_code == 204
    assert test_database.feedback_for_messages([reply_id], test_user.id) == {}


def test_only_replies_a_model_wrote_are_ratable(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    conv_id, question_id, reply_id = _reply(test_database, test_user)
    # A reminder delivery: an assistant message with no cost row
    delivery = test_database.add_message(conv_id, MessageRole.ASSISTANT, "Call the plumber")
    data = client.get(f"/api/conversations/{conv_id}", headers=auth_headers).get_json()
    ratable = {m["id"]: m.get("ratable") for m in data["messages"]}
    assert {k: bool(v) for k, v in ratable.items()} == {
        question_id: False,
        reply_id: True,
        delivery.id: False,
    }


@pytest.mark.parametrize(("note", "stored"), [("   ", None), ("  Mixed up  ", "Mixed up")])
def test_a_note_is_trimmed_and_a_blank_one_is_none(
    app: object,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    note: str,
    stored: str | None,
) -> None:
    _, _, reply_id = _reply(test_database, test_user)
    response = client.put(
        f"/api/messages/{reply_id}/feedback",
        json={"reason": "other", "note": note},
        headers=auth_headers,
    )
    assert response.get_json() == {"reason": "other", "note": stored}
