"""Conversation listing database operations mixin (sidebar pages, sync)."""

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

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool

# The user's live, unarchived chats of the sidebar's lists (alias c)
_ACTIVE_CHATS_WHERE = f"""WHERE c.user_id = ? AND c.deleted_at IS NULL
  AND (c.archived = 0 OR c.archived IS NULL)
  AND {LISTED_CHAT_SQL}"""


class ConversationListingMixin:
    """Mixin providing paginated conversation listings and sync queries."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def list_conversations_paginated_with_counts(
        self,
        user_id: str,
        limit: int = 30,
        cursor: str | None = None,
    ) -> tuple[list[tuple[Conversation, int, str | None]], str | None, bool, int]:
        """List conversations for a user with cursor-based pagination and message counts.

        Returns conversations ordered by updated_at DESC (most recent first).
        Excludes planning conversations (they are fetched separately).

        Args:
            user_id: The user ID
            limit: Maximum number of conversations to return
            cursor: Optional cursor from previous page (format: '{updated_at}:{id}')

        Returns:
            Tuple of:
            - List of (Conversation, message_count, preview) tuples
            - Next cursor (None if no more pages)
            - has_more: True if there are more pages
            - total_count: Total number of conversations the list shows
        """
        after, after_params = after_cursor(cursor)
        with self._pool.get_connection() as conn:
            # Pinned chats are listed apart, but count - also those in a project
            total_row = self._execute_with_timing(
                conn,
                f"""SELECT COUNT(*) as count FROM conversations c
                   {_ACTIVE_CHATS_WHERE} AND (c.project_id IS NULL OR c.pinned = 1)""",
                (user_id,),
            ).fetchone()
            rows = self._execute_with_timing(
                conn,
                f"""{CHAT_SUMMARY_SELECT} {_ACTIVE_CHATS_WHERE}
                     AND (c.pinned = 0 OR c.pinned IS NULL)
                     AND c.project_id IS NULL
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

    def project_conversation_ids(self, project_id: str, user_id: str) -> list[str]:
        """The ids of the user's own live chats in a project (archived ones too)."""
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                """SELECT id FROM conversations
                   WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL""",
                (project_id, user_id),
            ).fetchall()
        return [row["id"] for row in rows]

    def list_project_conversations(
        self,
        project_id: str,
        user_id: str,
        limit: int = 30,
        cursor: str | None = None,
    ) -> tuple[list[tuple[Conversation, int, str | None]], str | None, bool]:
        """The user's own live, unarchived chats in a project, newest first
        (the main list's cursor format). Empty for a non-member."""
        after, after_params = after_cursor(cursor)
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"""{CHAT_SUMMARY_SELECT}
                   WHERE c.project_id = ? AND c.user_id = ? AND c.deleted_at IS NULL
                     AND (c.archived = 0 OR c.archived IS NULL)
                     AND EXISTS (SELECT 1 FROM project_members pm
                                 WHERE pm.project_id = ? AND pm.user_id = ?)
                     {after}
                   {NEWEST_FIRST_SQL} LIMIT ?""",
                (project_id, user_id, project_id, user_id, *after_params, limit + 1),
            ).fetchall()
        page, next_cursor, has_more = page_rows(rows, limit)
        return [row_to_conversation_summary(row) for row in page], next_cursor, has_more

    def list_conversations_with_message_count(
        self, user_id: str
    ) -> list[tuple[Conversation, int, str | None]]:
        """All of a user's active listed chats with message counts and previews.

        A full sync compares the counts to detect unread messages. The planner
        is fetched separately.
        """
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"{CHAT_SUMMARY_SELECT} {_ACTIVE_CHATS_WHERE} ORDER BY c.updated_at DESC",
                (user_id,),
            ).fetchall()
        return [row_to_conversation_summary(row) for row in rows]
