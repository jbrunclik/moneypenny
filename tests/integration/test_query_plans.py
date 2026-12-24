"""The hot queries find their rows through an index.

A scan passes every other test - it only gets slower as the family's chats
grow. Each case runs the real method and asks SQLite how it would run the
statements the method sent.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import Any

import pytest

from src.db.blob_store import BlobStore
from src.db.models import Conversation, Database, User

_TEMP_SORT = "USE TEMP B-TREE"


def _plans(owner: Any, monkeypatch: pytest.MonkeyPatch, call: Callable[[], object]) -> list[str]:
    """The query plan lines of every statement `call` runs through `owner`."""
    lines: list[str] = []
    run = owner._execute_with_timing

    def explained(
        conn: sqlite3.Connection, query: str, params: tuple[Any, ...] = ()
    ) -> sqlite3.Cursor:
        rows = conn.execute(f"EXPLAIN QUERY PLAN {query}", params).fetchall()
        lines.extend(row["detail"] for row in rows)
        result: sqlite3.Cursor = run(conn, query, params)
        return result

    monkeypatch.setattr(owner, "_execute_with_timing", explained)
    call()
    assert lines, "the call ran no query"
    return lines


def _scans(lines: list[str]) -> list[str]:
    # "SCAN x USING INDEX" reads the whole index: a scan too
    return [line for line in lines if line.startswith("SCAN") and "CONSTANT ROW" not in line]


_CALLS: dict[str, Callable[[Database, str, str], object]] = {
    "sidebar page": lambda db, user, _: db.list_conversations_paginated_with_counts(user),
    "sidebar next page": lambda db, user, _: db.list_conversations_paginated_with_counts(
        user, cursor="2026-01-01T00:00:00.000000+00:00:x"
    ),
    "archived": lambda db, user, _: db.list_archived_conversations_paginated(user),
    "trash": lambda db, user, _: db.list_trashed_conversations_paginated(user),
    "pinned": lambda db, user, _: db.list_pinned_conversations(user),
    "full sync": lambda db, user, _: db.list_conversations_with_message_count(user),
    "chat tail": lambda db, _, chat: db.get_last_messages(chat, 3),
    "sidebar clocks": lambda db, user, _: db.light_item_counts(user),
    "link proposals": lambda db, *_: db.link_proposals("request", "message"),
    "agents' unread": lambda db, user, _: db.standing_unread_counts(user),
    "chats by id": lambda db, user, chat: db.get_conversations(user, {chat}),
    "recent user turns": lambda db, user, _: db.recent_ordinary_user_turns(user, 10),
}


@pytest.mark.parametrize("name", _CALLS)
def test_no_scan(
    name: str,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lines = _plans(
        test_database,
        monkeypatch,
        lambda: _CALLS[name](test_database, test_user.id, test_conversation.id),
    )
    assert _scans(lines) == []


@pytest.mark.parametrize("name", ["sidebar page", "sidebar next page", "chat tail"])
def test_a_page_stops_at_its_limit(
    name: str,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sorting first means reading every row before LIMIT takes the page. The id
    tie-break may sort within one timestamp ("LAST TERM"), which is cheap."""
    lines = _plans(
        test_database,
        monkeypatch,
        lambda: _CALLS[name](test_database, test_user.id, test_conversation.id),
    )
    assert [x for x in lines if _TEMP_SORT in x and "LAST" not in x] == []


def test_blob_deletes_do_not_scan(
    test_blob_store: BlobStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    lines = _plans(
        test_blob_store, monkeypatch, lambda: test_blob_store.delete_by_prefixes(["a/", "b/"])
    )
    assert _scans(lines) == []


def test_the_check_sees_a_scan(test_blob_store: BlobStore, monkeypatch: pytest.MonkeyPatch) -> None:
    def by_like() -> None:
        with test_blob_store._pool.get_connection() as conn:
            test_blob_store._execute_with_timing(
                conn, "SELECT data FROM blobs WHERE key LIKE ?", ("a/%",)
            )

    assert _scans(_plans(test_blob_store, monkeypatch, by_like)) == ["SCAN blobs"]
