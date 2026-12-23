"""Integration tests for topic-note storage."""

from __future__ import annotations

from datetime import date, timedelta
from typing import TYPE_CHECKING

import pytest

from src.db.models.notes import NewDecision, NoteWrite, NoteWriteError
from src.db.models.timestamps import to_db
from src.utils.clock import utc_now

if TYPE_CHECKING:
    from src.db.models import Database, Note, User

DAY = date(2026, 12, 1)


def _create(db: Database, user_id: str, title: str = "Lighting", body: str = "Two rooms") -> Note:
    write = NoteWrite(
        "create", title=title, body=body, decisions=(NewDecision(DAY, "Local only", "No cloud"),)
    )
    [note_id] = db.apply_note_batch(user_id, "conv-1", [write], max_entries=200, max_decisions=50)
    note = db.get_note(note_id, user_id)
    assert note is not None
    return note


def _apply(db: Database, user_id: str, *writes: NoteWrite, max_entries: int = 200) -> list[str]:
    return db.apply_note_batch(
        user_id, None, list(writes), max_entries=max_entries, max_decisions=2
    )


class TestNoteStorage:
    def test_create_roundtrip(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        assert (note.title, note.body, note.previous_body) == ("Lighting", "Two rooms", None)
        assert note.source_conversation_id == "conv-1"
        assert [(d.decided_on, d.text, d.why) for d in note.decisions] == [
            (DAY, "Local only", "No cloud")
        ]

    def test_another_user_reaches_nothing(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        other = test_database.get_or_create_user("other@example.com", "Other")
        assert test_database.get_note(note.id, other.id) is None
        assert test_database.list_notes(other.id) == []
        assert not test_database.delete_note(note.id, other.id)
        assert not test_database.delete_note_decision(note.decisions[0].id, other.id)
        with pytest.raises(NoteWriteError):
            _apply(
                test_database,
                other.id,
                NoteWrite("patch", note_id=note.id, body="x", expected_body=note.body),
            )

    def test_patch_keeps_the_previous_text(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        _apply(
            test_database,
            test_user.id,
            NoteWrite("patch", note_id=note.id, body="Three rooms", expected_body="Two rooms"),
        )
        got = test_database.get_note(note.id, test_user.id)
        assert got is not None
        assert (got.body, got.previous_body) == ("Three rooms", "Two rooms")

    def test_stale_patch_rolls_the_whole_batch_back(
        self, test_database: Database, test_user: User
    ) -> None:
        note = _create(test_database, test_user.id)
        with pytest.raises(NoteWriteError):
            _apply(
                test_database,
                test_user.id,
                NoteWrite("create", title="New", body="x"),
                NoteWrite("patch", note_id=note.id, body="b", expected_body="not the text"),
            )
        assert [n.id for n in test_database.list_notes(test_user.id)] == [note.id]

    def test_caps_hold_inside_the_write(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        with pytest.raises(NoteWriteError, match="full"):
            _apply(
                test_database,
                test_user.id,
                NoteWrite("create", title="B", body="x"),
                max_entries=1,
            )
        extra = (NewDecision(DAY, "a", "b"), NewDecision(DAY, "c", "d"))
        with pytest.raises(NoteWriteError, match="decisions"):
            _apply(
                test_database,
                test_user.id,
                NoteWrite("decide", note_id=note.id, decisions=extra),
            )

    def test_decisions_are_added_in_date_order(
        self, test_database: Database, test_user: User
    ) -> None:
        note = _create(test_database, test_user.id)
        earlier = NewDecision(DAY - timedelta(days=5), "Wall switches stay", "Guests")
        _apply(
            test_database,
            test_user.id,
            NoteWrite("decide", note_id=note.id, decisions=(earlier,)),
        )
        got = test_database.get_note(note.id, test_user.id)
        assert got is not None
        assert [d.text for d in got.decisions] == ["Wall switches stay", "Local only"]

    def test_delete_restore_and_purge(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        test_database.upsert_embedding(test_user.id, "note", note.id, "m", 1, b"\0\0\0\0")
        assert test_database.delete_note(note.id, test_user.id)
        assert test_database.list_notes(test_user.id) == []
        assert [n.id for n in test_database.list_deleted_notes(test_user.id)] == [note.id]
        assert test_database.restore_note(note.id, test_user.id, max_entries=1)
        assert test_database.delete_note(note.id, test_user.id)
        assert test_database.purge_deleted_notes(30) == 0
        with test_database._pool.get_connection() as conn:
            conn.execute(
                "UPDATE user_notes SET deleted_at = ?", (to_db(utc_now() - timedelta(days=31)),)
            )
            conn.commit()
        assert test_database.purge_deleted_notes(30) == 1
        with test_database._pool.get_connection() as conn:
            assert conn.execute("SELECT COUNT(*) FROM user_note_decisions").fetchone()[0] == 0
        assert test_database.get_embeddings_for_refs("note", [note.id], "m") == []

    def test_restore_past_the_cap_is_refused(
        self, test_database: Database, test_user: User
    ) -> None:
        note = _create(test_database, test_user.id)
        test_database.delete_note(note.id, test_user.id)
        _create(test_database, test_user.id, title="Other")
        assert not test_database.restore_note(note.id, test_user.id, max_entries=1)

    def test_user_edit_and_decision_removal(self, test_database: Database, test_user: User) -> None:
        note = _create(test_database, test_user.id)
        edited = test_database.edit_note(
            note.id, test_user.id, title="Lights", body="One room", expected_body=note.body
        )
        assert edited is not None
        assert (edited.title, edited.previous_body) == ("Lights", "Two rooms")
        assert test_database.delete_note_decision(note.decisions[0].id, test_user.id)
        got = test_database.get_note(note.id, test_user.id)
        assert got is not None and got.decisions == []
