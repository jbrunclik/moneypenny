"""Conversation archive and pin database operations mixin."""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from src.db.models.conversation_rows import (
    CHAT_SUMMARY_SELECT,
    LISTED_CHAT_SQL,
    NEWEST_FIRST_SQL,
    after_cursor,
    page_rows,
    row_to_conversation_summary,
)
from src.db.models.dataclasses import Conversation
from src.db.models.timestamps import to_db
from src.utils.clock import utc_now

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool


class ConversationArchiveMixin:
    """Mixin providing conversation archive/unarchive and pin operations."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def archive_conversation(self, conv_id: str, user_id: str) -> bool:
        """Archive a conversation (hide from main list); only a listed chat."""
        with self._pool.get_connection() as conn:
            now = to_db(utc_now())
            cursor = self._execute_with_timing(
                conn,
                "UPDATE conversations AS c SET archived = 1, updated_at = ?"
                f" WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND {LISTED_CHAT_SQL}",
                (now, conv_id, user_id),
            )
            conn.commit()
            return cursor.rowcount > 0

    def set_conversation_pinned(self, conv_id: str, user_id: str, pinned: bool) -> bool:
        """Pin/unpin a conversation (pinned rows show atop the sidebar).

        Deliberately does NOT touch updated_at - pinning is organization,
        not activity. Only a listed chat is pinned; any can be unpinned.
        """
        listed = f" AND {LISTED_CHAT_SQL}" if pinned else ""
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                "UPDATE conversations AS c SET pinned = ? WHERE id = ? AND user_id = ?"
                f" AND deleted_at IS NULL{listed}",
                (1 if pinned else 0, conv_id, user_id),
            )
            conn.commit()
            return cursor.rowcount > 0

    def list_pinned_conversations(self, user_id: str) -> list[tuple[Conversation, int, str | None]]:
        """Pinned, non-archived conversations with counts and previews,
        most recently updated first. Small by nature - not paginated."""
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"""{CHAT_SUMMARY_SELECT}
                   WHERE c.user_id = ? AND c.pinned = 1
                     AND (c.archived = 0 OR c.archived IS NULL)
                     AND c.deleted_at IS NULL
                     AND {LISTED_CHAT_SQL}
                   {NEWEST_FIRST_SQL}""",
                (user_id,),
            ).fetchall()
            return [row_to_conversation_summary(row) for row in rows]

    def unarchive_conversation(self, conv_id: str, user_id: str) -> bool:
        """Unarchive a conversation (restore to main list)."""
        with self._pool.get_connection() as conn:
            now = to_db(utc_now())
            cursor = self._execute_with_timing(
                conn,
                "UPDATE conversations SET archived = 0, updated_at = ? WHERE id = ? AND user_id = ?"
                " AND deleted_at IS NULL",
                (now, conv_id, user_id),
            )
            conn.commit()
            return cursor.rowcount > 0

    def list_archived_conversations_paginated(
        self,
        user_id: str,
        limit: int = 30,
        cursor: str | None = None,
    ) -> tuple[list[tuple[Conversation, int, str | None]], str | None, bool, int]:
        """List archived conversations with message counts and pagination.

        Same structure as list_conversations_paginated_with_counts but filtering archived = 1.
        """
        after, after_params = after_cursor(cursor)
        with self._pool.get_connection() as conn:
            total_row = self._execute_with_timing(
                conn,
                f"""SELECT COUNT(*) as count FROM conversations c
                   WHERE user_id = ? AND archived = 1 AND deleted_at IS NULL AND {LISTED_CHAT_SQL}""",
                (user_id,),
            ).fetchone()
            rows = self._execute_with_timing(
                conn,
                f"""{CHAT_SUMMARY_SELECT}
                   WHERE c.user_id = ? AND c.archived = 1 AND c.deleted_at IS NULL
                     AND {LISTED_CHAT_SQL}
                     {after}
                   {NEWEST_FIRST_SQL} LIMIT ?""",
                (user_id, *after_params, limit + 1),
            ).fetchall()

        total_count = int(total_row["count"]) if total_row else 0
        page, next_cursor, has_more = page_rows(rows, limit)
        return (
            [row_to_conversation_summary(row) for row in page],
            next_cursor,
            has_more,
            total_count,
        )
