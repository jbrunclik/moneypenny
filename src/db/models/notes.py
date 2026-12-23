"""Topic notes: where a lasting topic stands, and its dated decisions.

Looked up on demand, never listed in the prompt. Private to their user: every
query is scoped by user_id. Deletes are soft, like saved documents: a note
stays restorable for NOTES_SOFT_DELETE_RETENTION_DAYS before the nightly purge.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date
from typing import TYPE_CHECKING, Literal

from src.db.models.dataclasses import Note, NoteDecision
from src.db.models.timestamps import from_db, from_db_or_none, purge_cutoff, to_db
from src.utils.clock import utc_now

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool


class NoteWriteError(Exception):
    """A note write the store refused; the message says why."""


@dataclass(frozen=True)
class NewDecision:
    """A decision to add to a note."""

    decided_on: date
    text: str
    why: str
    revisit: str = ""


@dataclass(frozen=True)
class NoteWrite:
    """One validated write of a batch (fields per action). ``expected_body`` is
    the text a patch was computed from: a parallel edit is never overwritten."""

    action: Literal["create", "patch", "decide", "delete"]
    note_id: str = ""
    title: str | None = None
    body: str | None = None
    expected_body: str | None = None
    links: tuple[str, ...] | None = None
    decisions: tuple[NewDecision, ...] = ()


class NotesMixin:
    """Mixin providing topic-note database operations."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[object, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def apply_note_batch(
        self,
        user_id: str,
        conversation_id: str | None,
        writes: Sequence[NoteWrite],
        *,
        max_entries: int,
        max_decisions: int,
        already_changed: Collection[str] = (),
    ) -> list[str]:
        """Apply every write in one transaction, or none; the note ids, in order.
        A note in ``already_changed`` keeps the previous text it has.

        Raises:
            NoteWriteError: a note is gone or changed meanwhile, or a cap would
                be passed. Nothing is written.
        """
        with self._pool.get_connection() as conn:
            self._execute_with_timing(conn, "BEGIN IMMEDIATE")
            try:
                ids = []
                changed = set(already_changed)  # notes whose text this batch replaced already
                for w in writes:
                    first = w.note_id not in changed
                    ids.append(self._write_note(conn, user_id, conversation_id, w, first))
                    if w.body is not None:
                        changed.add(w.note_id)
                # On the batch's end state, so delete-one-add-one fits a full store
                if any(w.action == "create" for w in writes):
                    self._check_note_cap(conn, user_id, max_entries)
                self._check_decision_cap(conn, ids, max_decisions)
            except BaseException:
                conn.rollback()
                raise
            conn.commit()
        return ids

    def _write_note(
        self,
        conn: sqlite3.Connection,
        user_id: str,
        conversation_id: str | None,
        write: NoteWrite,
        keep_previous: bool,
    ) -> str:
        """One write of a batch (uncommitted); its note's id. ``keep_previous``
        is off for a note's later patches: the text before the batch is kept."""
        now = to_db(utc_now())
        note_id = write.note_id
        if write.action == "create":
            note_id = str(uuid.uuid4())
            self._execute_with_timing(
                conn,
                """INSERT INTO user_notes
                   (id, user_id, title, body, links, source_conversation_id, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    note_id,
                    user_id,
                    write.title,
                    write.body,
                    json.dumps(list(write.links or ())),
                    conversation_id,
                    now,
                    now,
                ),
            )
        elif write.action == "delete":
            self._require_changed(self._soft_delete(conn, note_id, user_id), note_id)
        else:
            changed = self._update_note(conn, user_id, write, now, keep_previous)
            self._require_changed(changed, note_id)
        for decision in write.decisions:
            self._execute_with_timing(
                conn,
                """INSERT INTO user_note_decisions
                   (id, note_id, decided_on, text, why, revisit, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    str(uuid.uuid4()),
                    note_id,
                    decision.decided_on.isoformat(),
                    decision.text,
                    decision.why,
                    decision.revisit,
                    now,
                ),
            )
        return note_id

    def _update_note(
        self,
        conn: sqlite3.Connection,
        user_id: str,
        write: NoteWrite,
        now: str,
        keep_previous: bool = True,
    ) -> int:
        """Change a live note's given fields; the rows changed (uncommitted)."""
        sets, params = ["updated_at = ?"], [now]
        if write.title is not None:
            sets.append("title = ?")
            params.append(write.title)
        if write.body is not None:
            if keep_previous:
                # The right side reads the row as it was before this update
                sets.append("previous_body = CASE WHEN body = ? THEN previous_body ELSE body END")
                params.append(write.body)
            sets.append("body = ?")
            params.append(write.body)
        if write.links is not None:
            sets.append("links = ?")
            params.append(json.dumps(list(write.links)))
        where = "id = ? AND user_id = ? AND deleted_at IS NULL"
        params += [write.note_id, user_id]
        if write.expected_body is not None:
            where += " AND body = ?"
            params.append(write.expected_body)
        cursor = self._execute_with_timing(
            conn, f"UPDATE user_notes SET {', '.join(sets)} WHERE {where}", tuple(params)
        )
        return cursor.rowcount

    @staticmethod
    def _require_changed(rowcount: int, note_id: str) -> None:
        if rowcount == 0:
            raise NoteWriteError(f"note {note_id} is gone or was changed meanwhile; open it again")

    def _soft_delete(self, conn: sqlite3.Connection, note_id: str, user_id: str) -> int:
        cursor = self._execute_with_timing(
            conn,
            "UPDATE user_notes SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
            (to_db(utc_now()), note_id, user_id),
        )
        return cursor.rowcount

    def _live_note_count(self, conn: sqlite3.Connection, user_id: str) -> int:
        row = self._execute_with_timing(
            conn,
            "SELECT COUNT(*) FROM user_notes WHERE user_id = ? AND deleted_at IS NULL",
            (user_id,),
        ).fetchone()
        return int(row[0])

    def _check_note_cap(self, conn: sqlite3.Connection, user_id: str, max_entries: int) -> None:
        if self._live_note_count(conn, user_id) > max_entries:
            raise NoteWriteError(f"the notes are full ({max_entries}); merge or delete some")

    def _check_decision_cap(
        self, conn: sqlite3.Connection, note_ids: Sequence[str], max_decisions: int
    ) -> None:
        for note_id in set(note_ids):
            row = self._execute_with_timing(
                conn, "SELECT COUNT(*) FROM user_note_decisions WHERE note_id = ?", (note_id,)
            ).fetchone()
            if int(row[0]) > max_decisions:
                raise NoteWriteError(
                    f"note {note_id} would pass {max_decisions} decisions; start a narrower note"
                )

    def _rows_to_notes(self, conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> list[Note]:
        """Notes with their decisions, oldest decision first."""
        decisions: dict[str, list[NoteDecision]] = {row["id"]: [] for row in rows}
        marks = ", ".join("?" * len(decisions))
        for d in self._execute_with_timing(
            conn,
            f"""SELECT * FROM user_note_decisions WHERE note_id IN ({marks})
                ORDER BY decided_on, created_at, rowid""",
            tuple(decisions),
        ).fetchall():
            decisions[d["note_id"]].append(
                NoteDecision(
                    id=d["id"],
                    decided_on=date.fromisoformat(d["decided_on"]),
                    text=d["text"],
                    why=d["why"],
                    revisit=d["revisit"],
                )
            )
        return [
            Note(
                id=row["id"],
                user_id=row["user_id"],
                title=row["title"],
                body=row["body"],
                previous_body=row["previous_body"],
                links=json.loads(row["links"]),
                decisions=decisions[row["id"]],
                source_conversation_id=row["source_conversation_id"],
                created_at=from_db(row["created_at"]),
                updated_at=from_db(row["updated_at"]),
                deleted_at=from_db_or_none(row["deleted_at"]),
                last_opened_at=from_db_or_none(row["last_opened_at"]),
            )
            for row in rows
        ]

    def _select_notes(self, where: str, params: tuple[object, ...]) -> list[Note]:
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn, f"SELECT * FROM user_notes WHERE {where}", params
            ).fetchall()
            return self._rows_to_notes(conn, rows)

    def get_note(self, note_id: str, user_id: str) -> Note | None:
        """A note of this user, live or recently deleted."""
        return next(iter(self._select_notes("id = ? AND user_id = ?", (note_id, user_id))), None)

    def list_notes(self, user_id: str) -> list[Note]:
        """Live notes, last changed first."""
        return self._select_notes(
            "user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC", (user_id,)
        )

    def list_deleted_notes(self, user_id: str) -> list[Note]:
        """Deleted notes still restorable, most recently deleted first."""
        return self._select_notes(
            "user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC", (user_id,)
        )

    def edit_note(
        self, note_id: str, user_id: str, *, title: str, body: str, expected_body: str
    ) -> Note | None:
        """The user's own correction of the text they were shown; None when the
        note is not a live one of theirs or its text changed since."""
        write = NoteWrite(
            "patch", note_id=note_id, title=title, body=body, expected_body=expected_body
        )
        with self._pool.get_connection() as conn:
            changed = self._update_note(conn, user_id, write, to_db(utc_now()))
            conn.commit()
        return self.get_note(note_id, user_id) if changed else None

    def delete_note(self, note_id: str, user_id: str) -> bool:
        """Soft-delete a live note."""
        with self._pool.get_connection() as conn:
            changed = self._soft_delete(conn, note_id, user_id)
            conn.commit()
        return changed > 0

    def restore_note(self, note_id: str, user_id: str, *, max_entries: int) -> bool:
        """Bring a deleted note back; False when it is not one, or the notes are full."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(conn, "BEGIN IMMEDIATE")
            if self._live_note_count(conn, user_id) >= max_entries:
                conn.rollback()
                return False
            cursor = self._execute_with_timing(
                conn,
                """UPDATE user_notes SET deleted_at = NULL
                   WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL""",
                (note_id, user_id),
            )
            conn.commit()
        return cursor.rowcount > 0

    def delete_note_decision(self, decision_id: str, user_id: str) -> str | None:
        """Remove one decision the user says is wrong (for good); its note's id."""
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                """DELETE FROM user_note_decisions WHERE id = ? AND note_id IN (
                       SELECT id FROM user_notes WHERE user_id = ? AND deleted_at IS NULL)
                   RETURNING note_id""",
                (decision_id, user_id),
            ).fetchone()
            conn.commit()
        return str(row[0]) if row else None

    def touch_note_opened(self, note_id: str) -> None:
        """Record that the agent opened the note (are notes ever used?)."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "UPDATE user_notes SET last_opened_at = ? WHERE id = ?",
                (to_db(utc_now()), note_id),
            )
            conn.commit()

    def purge_deleted_notes(self, retention_days: int) -> int:
        """Erase notes deleted more than ``retention_days`` ago, with their
        decisions and embeddings (foreign keys are not enforced). The count."""
        gone = "SELECT id FROM user_notes WHERE deleted_at IS NOT NULL AND deleted_at < ?"
        cutoff = (purge_cutoff(retention_days),)
        with self._pool.get_connection() as conn:
            self._execute_with_timing(conn, "BEGIN IMMEDIATE")
            self._execute_with_timing(
                conn, f"DELETE FROM user_note_decisions WHERE note_id IN ({gone})", cutoff
            )
            self._execute_with_timing(
                conn, f"DELETE FROM embeddings WHERE kind = 'note' AND ref_id IN ({gone})", cutoff
            )
            cursor = self._execute_with_timing(
                conn,
                "DELETE FROM user_notes WHERE deleted_at IS NOT NULL AND deleted_at < ?",
                cutoff,
            )
            conn.commit()
        return cursor.rowcount
