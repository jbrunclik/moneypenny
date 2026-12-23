"""Integration tests for the topic-note routes."""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from src.config import Config
from src.db.models.notes import NewDecision, NoteWrite

if TYPE_CHECKING:
    from flask.testing import FlaskClient

    from src.db.models import Database, Note, User

Headers = dict[str, str]


def _add(db: Database, user_id: str, title: str = "Lighting") -> Note:
    write = NoteWrite(
        "create",
        title=title,
        body="Two rooms",
        decisions=(NewDecision(date(2026, 12, 1), "Local only", "No cloud"),),
    )
    [note_id] = db.apply_note_batch(user_id, None, [write], max_entries=99, max_decisions=9)
    note = db.get_note(note_id, user_id)
    assert note is not None
    return note


def test_list_separates_deleted(
    client: FlaskClient, auth_headers: Headers, test_user: User, test_database: Database
) -> None:
    live = _add(test_database, test_user.id)
    gone = _add(test_database, test_user.id, "Old")
    test_database.delete_note(gone.id, test_user.id)
    body = client.get("/api/notes", headers=auth_headers).get_json()
    assert [n["id"] for n in body["notes"]] == [live.id]
    assert [n["id"] for n in body["deleted"]] == [gone.id]
    assert body["notes"][0]["decisions"][0]["decided_on"] == "2026-12-01"
    assert body["limit"] == Config.NOTES_MAX_ENTRIES


def test_edit(
    client: FlaskClient, auth_headers: Headers, test_user: User, test_database: Database
) -> None:
    note = _add(test_database, test_user.id)
    response = client.patch(
        f"/api/notes/{note.id}",
        headers=auth_headers,
        json={"title": "Lights\n", "body": " One ", "expected_body": "Two rooms"},
    )
    assert response.status_code == 200
    body = response.get_json()
    assert (body["title"], body["body"], body["previous_body"]) == ("Lights", "One", "Two rooms")


@pytest.mark.parametrize(
    "body", [{}, {"title": "a", "body": "b"}, {"title": " ", "body": "b", "expected_body": "b"}]
)
def test_edit_needs_a_title_and_text(
    client: FlaskClient,
    auth_headers: Headers,
    test_user: User,
    test_database: Database,
    body: dict[str, str],
) -> None:
    note = _add(test_database, test_user.id)
    response = client.patch(f"/api/notes/{note.id}", headers=auth_headers, json=body)
    assert response.status_code == 400


def test_an_edit_never_overwrites_a_newer_text(
    client: FlaskClient, auth_headers: Headers, test_user: User, test_database: Database
) -> None:
    note = _add(test_database, test_user.id)
    patched = NoteWrite("patch", note_id=note.id, body="Three rooms")
    test_database.apply_note_batch(test_user.id, None, [patched], max_entries=9, max_decisions=9)
    edit = {"title": "Lights", "body": "Two rooms.", "expected_body": "Two rooms"}
    response = client.patch(f"/api/notes/{note.id}", headers=auth_headers, json=edit)
    assert response.status_code == 409
    kept = test_database.get_note(note.id, test_user.id)
    assert kept is not None and (kept.title, kept.body) == ("Lighting", "Three rooms")


def test_delete_restore_and_the_cap(
    client: FlaskClient,
    auth_headers: Headers,
    test_user: User,
    test_database: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    note = _add(test_database, test_user.id)
    url = f"/api/notes/{note.id}"
    assert client.post(f"{url}/restore", headers=auth_headers).status_code == 404
    assert client.delete(url, headers=auth_headers).status_code == 200
    monkeypatch.setattr(Config, "NOTES_MAX_ENTRIES", 0)
    assert client.post(f"{url}/restore", headers=auth_headers).status_code == 409
    monkeypatch.setattr(Config, "NOTES_MAX_ENTRIES", 1)
    assert client.post(f"{url}/restore", headers=auth_headers).status_code == 200


def test_remove_a_decision(
    client: FlaskClient, auth_headers: Headers, test_user: User, test_database: Database
) -> None:
    note = _add(test_database, test_user.id)
    url = f"/api/notes/decisions/{note.decisions[0].id}"
    with patch.object(type(test_database), "embed_and_store_async") as embed:
        assert client.delete(url, headers=auth_headers).status_code == 200
    assert "Local only" not in embed.call_args.args[-1]
    assert client.delete(url, headers=auth_headers).status_code == 404


def test_another_users_note_is_not_found(
    client: FlaskClient, auth_headers: Headers, test_database: Database
) -> None:
    other = test_database.get_or_create_user("other@example.com", "Other")
    note = _add(test_database, other.id)
    test_database.delete_note(note.id, other.id)
    kept = _add(test_database, other.id)
    edit = {"title": "x", "body": "y", "expected_body": "Two rooms"}
    assert client.patch(f"/api/notes/{kept.id}", headers=auth_headers, json=edit).status_code == 404
    assert client.delete(f"/api/notes/{kept.id}", headers=auth_headers).status_code == 404
    assert client.post(f"/api/notes/{note.id}/restore", headers=auth_headers).status_code == 404
    decision = kept.decisions[0].id
    assert (
        client.delete(f"/api/notes/decisions/{decision}", headers=auth_headers).status_code == 404
    )


def test_needs_a_token(client: FlaskClient) -> None:
    assert client.get("/api/notes").status_code == 401
