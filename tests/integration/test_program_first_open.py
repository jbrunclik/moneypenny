"""A program has one chat, also when two devices open it for the first time at once."""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import pytest
    from flask.testing import FlaskClient

    from src.db.models import Database, User


def test_the_list_describes_the_chat_that_opens(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    """A program that got two chats before first opens were atomic."""
    program = {
        "id": "cycling",
        "name": "Cycling",
        "emoji": "🚴",
        "created_at": "2026-01-01T00:00:00+00:00",
    }
    test_database.kv_set(test_user.id, "sports", "programs", json.dumps([program]))
    opened = test_database.get_or_create_program_conversation("sports", test_user.id, "cycling")
    with test_database._pool.get_connection() as conn:
        conn.execute(
            "INSERT INTO conversations (id, user_id, title, model, is_sports, sports_program, "
            "created_at, updated_at) SELECT 'a-duplicate', user_id, title, model, is_sports, "
            "sports_program, '2099-01-01T00:00:00+00:00', updated_at FROM conversations WHERE id = ?",
            (opened.id,),
        )
        conn.commit()
    test_database.add_message(opened.id, "user", "Hello")

    again = test_database.get_or_create_program_conversation("sports", test_user.id, "cycling")
    assert again.id == opened.id
    listed = client.get("/api/sports/programs", headers=auth_headers).get_json()["programs"]
    assert [p["session_count"] for p in listed] == [1]


def test_two_first_opens_share_one_chat(
    test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = test_database._execute_with_timing
    others: list[str] = []

    def other_device_opens_after_the_look(
        conn: sqlite3.Connection, query: str, params: tuple[Any, ...] = ()
    ) -> sqlite3.Cursor:
        cursor = real(conn, query, params)
        if not others and query.startswith("SELECT * FROM conversations"):
            others.append("opening")
            other = test_database.get_or_create_program_conversation(
                "sports", test_user.id, "cycling"
            )
            others.append(other.id)
        return cursor

    monkeypatch.setattr(test_database, "_execute_with_timing", other_device_opens_after_the_look)

    conv = test_database.get_or_create_program_conversation("sports", test_user.id, "cycling")

    assert conv.id == others[1]
    assert len(test_database.list_program_conversations("sports", test_user.id)) == 1
