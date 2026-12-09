"""Answer feedback: a thumbs-down with a reason, per reply and person
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md).

One row holds a person's latest word on a reply; it outlives the reply and
goes with its conversation (migration 0110).
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, cast

from src.db.models.dataclasses import FeedbackReason, MessageFeedback
from src.db.models.timestamps import from_db, to_db
from src.utils.clock import utc_now

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool


def _row_to_feedback(row: sqlite3.Row) -> MessageFeedback:
    return MessageFeedback(
        message_id=row["message_id"],
        user_id=row["user_id"],
        conversation_id=row["conversation_id"],
        reason=cast("FeedbackReason", row["reason"]),
        note=row["note"],
        model=row["model"],
        job_run=bool(row["job_run"]),
        created_at=from_db(row["created_at"]),
        updated_at=from_db(row["updated_at"]),
    )


# The answering model and job-run flag come from the reply's cost row
_UPSERT = """INSERT INTO message_feedback (message_id, user_id, conversation_id, reason, note,
        model, job_run, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?,
        (SELECT model FROM message_costs WHERE message_id = ?),
        COALESCE((SELECT job_id IS NOT NULL FROM message_costs WHERE message_id = ?), 0),
        ?, ?)
    ON CONFLICT(message_id, user_id) DO UPDATE SET
        reason = excluded.reason, note = excluded.note, updated_at = excluded.updated_at
    RETURNING *"""


class MessageFeedbackMixin:
    """Mixin providing answer feedback storage."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[object, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def set_message_feedback(
        self,
        message_id: str,
        user_id: str,
        conversation_id: str,
        reason: FeedbackReason,
        note: str | None,
    ) -> MessageFeedback:
        """Store or replace the person's feedback on a reply."""
        now = to_db(utc_now())
        params = (message_id, user_id, conversation_id, reason, note, message_id, message_id)
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(conn, _UPSERT, (*params, now, now)).fetchone()
            conn.commit()
        return _row_to_feedback(row)

    def clear_message_feedback(self, message_id: str, user_id: str) -> bool:
        """Remove the person's feedback on a reply; False when there was none."""
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                "DELETE FROM message_feedback WHERE message_id = ? AND user_id = ?",
                (message_id, user_id),
            )
            conn.commit()
        return cursor.rowcount == 1

    def feedback_for_messages(
        self, message_ids: list[str], user_id: str
    ) -> dict[str, MessageFeedback]:
        """The person's own feedback on each of these replies (absent: none)."""
        if not message_ids:
            return {}
        marks = ",".join("?" * len(message_ids))
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"SELECT * FROM message_feedback WHERE user_id = ? AND message_id IN ({marks})",
                (user_id, *message_ids),
            ).fetchall()
        return {row["message_id"]: _row_to_feedback(row) for row in rows}
