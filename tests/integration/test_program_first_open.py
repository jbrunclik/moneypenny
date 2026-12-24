"""A program has one chat, also when two devices open it for the first time at once."""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import pytest

    from src.db.models import Database, User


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
