"""Message database operations mixin.

Message CRUD: add, fetch, update and delete messages. Pagination lives in
message_pagination.py, file/thumbnail handling in message_files.py.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Any

from src.config import Config
from src.db.models.dataclasses import (
    ArtifactShown,
    ClaimAnnotation,
    GroundingSummary,
    Message,
    MessageAction,
    MessageDelivery,
    NoteShown,
)
from src.db.models.helpers import (
    delete_message_blobs,
    delete_messages_blobs,
    extract_file_metadata,
    save_file_to_blob_store,
)
from src.db.models.message_rows import row_to_message
from src.db.models.timestamps import to_db
from src.enums import MessageRole
from src.utils.clock import utc_now
from src.utils.files import StoredFile, UploadedFile
from src.utils.logging import get_logger

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool

logger = get_logger(__name__)


def _store_message_payload(
    message_id: str,
    files: list[UploadedFile],
    sources: list[dict[str, str]] | None,
    generated_images: list[dict[str, str]] | None,
    tool_outputs: list[dict[str, str]] | None,
) -> tuple[list[StoredFile], str | None, str | None, str | None, str | None]:
    """Save file blobs; return (files_metadata, files, sources, images, tool_outputs JSON)."""
    # Extract metadata and save binary data to blob store
    files_metadata: list[StoredFile] = []
    try:
        for idx, file_data in enumerate(files):
            save_file_to_blob_store(message_id, idx, file_data)
            # Keep only metadata in the database
            files_metadata.append(extract_file_metadata(file_data))
    except Exception:
        # The message is not saved: drop the files already written for it
        logger.exception("Failed to save file to blob store", extra={"message_id": message_id})
        delete_message_blobs(message_id)
        raise

    files_json = json.dumps(files_metadata) if files_metadata else None
    sources_json = json.dumps(sources) if sources else None
    generated_images_json = json.dumps(generated_images) if generated_images else None
    tool_outputs_json = json.dumps(tool_outputs, ensure_ascii=False) if tool_outputs else None
    return files_metadata, files_json, sources_json, generated_images_json, tool_outputs_json


def _json_or_none(value: Any) -> str | None:
    return json.dumps(value, ensure_ascii=False) if value else None


class MessageMixin:
    """Mixin providing Message-related database operations."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    if TYPE_CHECKING:

        def embed_and_store_async(self, user_id: str, kind: str, ref_id: str, text: str) -> None:
            """Defined in EmbeddingsMixin."""

    def delete_message(self, message_id: str, user_id: str) -> bool:
        """Delete a message by ID.

        Verifies that the message belongs to a conversation owned by the user.
        Also deletes associated blobs (files, thumbnails).
        Note: Message costs are intentionally preserved for accurate reporting.

        Args:
            message_id: The message ID to delete
            user_id: The user ID (for ownership verification)

        Returns:
            True if the message was deleted, False if not found or not owned
        """
        with self._pool.get_connection() as conn:
            # Verify user owns the conversation containing this message
            row = self._execute_with_timing(
                conn,
                """
                SELECT m.id FROM messages m
                JOIN conversations c ON m.conversation_id = c.id
                WHERE m.id = ? AND c.user_id = ?
                """,
                (message_id, user_id),
            ).fetchone()

            if not row:
                return False

            # Delete the message row FIRST: a crash between the two deletes
            # then leaves only a harmless orphaned blob, not a live row
            # pointing at deleted file data (404 on file serve)
            cursor = self._execute_with_timing(
                conn,
                "DELETE FROM messages WHERE id = ?",
                (message_id,),
            )
            conn.commit()

            # Delete associated blobs (files, thumbnails)
            delete_message_blobs(message_id)
            return cursor.rowcount > 0

    def delete_messages_after(
        self,
        conversation_id: str,
        user_id: str,
        message_id: str,
        inclusive: bool,
    ) -> int:
        """Truncate a conversation's tail: delete every message after
        `message_id` (and the message itself when `inclusive`).

        The shared primitive behind edit-and-resend and regenerate. Ordering
        matches insertion (created_at with rowid as tiebreak). Returns the
        number of deleted messages; 0 when the target message doesn't exist
        in this conversation or the user doesn't own it.
        """
        with self._pool.get_connection() as conn:
            doomed_ids = self._delete_tail(conn, conversation_id, user_id, message_id, inclusive)
            if not doomed_ids:
                return 0
            conn.commit()
        self._after_tail_deleted(conversation_id, message_id, inclusive, doomed_ids)
        return len(doomed_ids)

    def _delete_tail(
        self,
        conn: sqlite3.Connection,
        conversation_id: str,
        user_id: str,
        message_id: str,
        inclusive: bool,
    ) -> list[str]:
        """Delete the tail on `conn` without committing; the deleted ids."""
        target = self._execute_with_timing(
            conn,
            """
            SELECT m.rowid AS row_id, m.created_at FROM messages m
            JOIN conversations c ON m.conversation_id = c.id
            WHERE m.id = ? AND m.conversation_id = ? AND c.user_id = ?
            """,
            (message_id, conversation_id, user_id),
        ).fetchone()
        if not target:
            return []
        comparison = ">=" if inclusive else ">"
        doomed = self._execute_with_timing(
            conn,
            f"""
            SELECT id FROM messages
            WHERE conversation_id = ?
              AND (created_at > ? OR (created_at = ? AND rowid {comparison} ?))
            """,
            (conversation_id, target["created_at"], target["created_at"], target["row_id"]),
        ).fetchall()
        doomed_ids = [row["id"] for row in doomed]
        if doomed_ids:
            placeholders = ",".join("?" * len(doomed_ids))
            self._execute_with_timing(
                conn,
                f"DELETE FROM messages WHERE id IN ({placeholders})",
                tuple(doomed_ids),
            )
        return doomed_ids

    def _after_tail_deleted(
        self, conversation_id: str, message_id: str, inclusive: bool, doomed_ids: list[str]
    ) -> None:
        """Blobs and the log line, once the deletion committed."""
        # Blobs go second: a crash between the deletes leaves harmless
        # orphaned blobs, never live rows pointing at deleted data
        delete_messages_blobs(doomed_ids)
        logger.info(
            "Truncated conversation tail",
            extra={
                "conversation_id": conversation_id,
                "message_id": message_id,
                "inclusive": inclusive,
                "deleted": len(doomed_ids),
            },
        )

    def edit_user_message(
        self, conversation_id: str, user_id: str, message_id: str, content: str
    ) -> int | None:
        """Edit a sent user message in place: delete everything after it and
        replace its text, keeping its attachments (the edit-and-resend of a
        message with files; the reply is then regenerated).

        Returns the number of messages deleted after it, or None when the
        message is not this user's user message in this conversation. The
        search index follows the text (trigger fts_update_message).
        """
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                """SELECT m.role FROM messages m JOIN conversations c ON m.conversation_id = c.id
                   WHERE m.id = ? AND m.conversation_id = ? AND c.user_id = ?""",
                (message_id, conversation_id, user_id),
            ).fetchone()
        if not row or row["role"] != MessageRole.USER:
            return None
        # One commit: a failed text update must not leave the replies deleted
        # under the old text (codebase review, Dec 18 2026)
        with self._pool.get_connection() as conn:
            doomed_ids = self._delete_tail(conn, conversation_id, user_id, message_id, False)
            self._execute_with_timing(
                conn,
                "UPDATE messages SET content = ? WHERE id = ? AND conversation_id = ?",
                (content, message_id, conversation_id),
            )
            conn.commit()
        if doomed_ids:
            self._after_tail_deleted(conversation_id, message_id, False, doomed_ids)
        deleted = len(doomed_ids)
        logger.info(
            "User message edited",
            extra={
                "conversation_id": conversation_id,
                "message_id": message_id,
                "deleted": deleted,
            },
        )
        return deleted

    def add_message(
        self,
        conversation_id: str,
        role: MessageRole | str,
        content: str,
        files: list[UploadedFile] | None = None,
        sources: list[dict[str, str]] | None = None,
        generated_images: list[dict[str, str]] | None = None,
        language: str | None = None,
        message_id: str | None = None,
        tool_outputs: list[dict[str, str]] | None = None,
        stop_reason: str | None = None,
        annotations: list[ClaimAnnotation] | None = None,
        grounding: GroundingSummary | None = None,
        research: dict[str, Any] | None = None,
        action: MessageAction | None = None,
        artifacts: list[ArtifactShown] | None = None,
        delivery: MessageDelivery | None = None,
        model_fallback: str | None = None,
        topic_notes: list[NoteShown] | None = None,
    ) -> Message:
        """Add a message to a conversation.

        Files are stored in a separate blob store (files.db) to keep the main
        database small and fast. Only file metadata is stored in the messages table.

        Args:
            conversation_id: The conversation ID
            role: MessageRole.USER or MessageRole.ASSISTANT (also accepts "user"/"assistant" strings)
            content: Plain text message
            files: Optional list of file attachments (with 'data' and optional 'thumbnail')
            sources: Optional list of web sources (for assistant messages)
            generated_images: Optional list of generated image metadata (for assistant messages)
            language: Optional ISO 639-1 language code (e.g., "en", "cs") for TTS
            message_id: Optional pre-generated message ID (for streaming recovery)
            tool_outputs: Optional per-call tool output digests (assistant messages)
            stop_reason: "user" when the user pressed Stop (partial reply kept)
            annotations: Optional grounding-check claim annotations
            grounding: Optional grounding summary for the footer
            research: Optional deep-research offer or run data
            action: What a user message sent on the user's behalf was
            artifacts: Artifact versions shown under the reply ([{id, version, title}])
            delivery: The scheduled item that delivered this turn ({kind, label})
            model_fallback: The model that wrote the reply when it was the fallback
            topic_notes: Topic notes the turn opened or changed ([{id, title, action}])

        Returns:
            The created Message
        """
        # Normalize role to enum if passed as string
        if isinstance(role, str) and not isinstance(role, MessageRole):
            role = MessageRole(role)
        msg_id = message_id or str(uuid.uuid4())
        now = utc_now()
        files = files or []

        files_metadata, files_json, sources_json, generated_images_json, tool_outputs_json = (
            _store_message_payload(msg_id, files, sources, generated_images, tool_outputs)
        )
        logger.debug(
            "Adding message",
            extra={
                "conversation_id": conversation_id,
                "message_id": msg_id,
                "role": role,
                "content_length": len(content),
                "file_count": len(files),
                "has_sources": bool(sources),
                "has_generated_images": bool(generated_images),
            },
        )

        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                """INSERT INTO messages (id, conversation_id, role, content, files, sources, generated_images, language, created_at, tool_outputs, stop_reason, annotations, grounding, research, action, artifacts, delivery, model_fallback, topic_notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    msg_id,
                    conversation_id,
                    role,
                    content,
                    files_json,
                    sources_json,
                    generated_images_json,
                    language,
                    to_db(now),
                    tool_outputs_json,
                    stop_reason,
                    _json_or_none(annotations),
                    _json_or_none(grounding),
                    _json_or_none(research),
                    _json_or_none(action),
                    _json_or_none(artifacts),
                    _json_or_none(delivery),
                    model_fallback,
                    _json_or_none(topic_notes),
                ),
            )
            # Update conversation's updated_at
            self._execute_with_timing(
                conn,
                "UPDATE conversations SET updated_at = ? WHERE id = ?",
                (to_db(now), conversation_id),
            )
            conn.commit()

        logger.debug(
            "Message added", extra={"message_id": msg_id, "conversation_id": conversation_id}
        )
        self._schedule_message_embedding(msg_id, conversation_id, content)
        return Message(
            id=msg_id,
            conversation_id=conversation_id,
            role=role,
            content=content,
            created_at=now,
            files=files_metadata,
            sources=sources,
            generated_images=generated_images,
            language=language,
            tool_outputs=tool_outputs,
            annotations=annotations,
            grounding=grounding,
            research=research,
            action=action,
            artifacts=artifacts,
            delivery=delivery,
            model_fallback=model_fallback,
            topic_notes=topic_notes,
        )

    def get_streaming_placeholder_id(
        self, conversation_id: str, newer_than: datetime
    ) -> str | None:
        """Newest empty assistant placeholder (a reply still streaming) created after `newer_than`."""
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                """SELECT id FROM messages
                   WHERE conversation_id = ? AND role = 'assistant'
                     AND (content IS NULL OR content = '')
                     AND (files IS NULL OR files = '' OR files = '[]')
                     AND (sources IS NULL OR sources = '' OR sources = '[]')
                     AND (generated_images IS NULL OR generated_images = '' OR generated_images = '[]')
                     AND created_at >= ?
                   ORDER BY created_at DESC, rowid DESC LIMIT 1""",
                (conversation_id, to_db(newer_than)),
            ).fetchone()
            return row[0] if row else None

    def set_message_created_at(self, message_id: str, created_at: datetime) -> None:
        """Re-stamp a message (moves it in the conversation's order)."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "UPDATE messages SET created_at = ? WHERE id = ?",
                (to_db(created_at), message_id),
            )
            conn.commit()

    def set_message_research(self, message_id: str, research: dict[str, Any] | None) -> None:
        """Replace a message's deep-research data (offer status changes)."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "UPDATE messages SET research = ? WHERE id = ?",
                (_json_or_none(research), message_id),
            )
            conn.commit()

    def set_message_action(self, message_id: str, action: MessageAction) -> None:
        """Mark a user message as an action (a typed yes that started a run)."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "UPDATE messages SET action = ? WHERE id = ?",
                (_json_or_none(action), message_id),
            )
            conn.commit()

    def set_memory_note(self, message_id: str, note: str) -> None:
        """Label a reply with what the background memory review saved."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn, "UPDATE messages SET memory_note = ? WHERE id = ?", (note, message_id)
            )
            conn.commit()

    def _schedule_message_embedding(
        self, message_id: str, conversation_id: str, content: str
    ) -> None:
        """Fire-and-forget semantic-recall embedding for a saved message.

        This is the single seam every message write flows through (batch chat,
        streaming, agents, programs), so hooking here keeps the embedding
        write-path complete without touching each save site. The embed itself
        runs on a daemon thread; this only resolves the conversation owner.
        """

        if not Config.EMBEDDINGS_ENABLED or not content.strip():
            return
        try:
            with self._pool.get_connection() as conn:
                row = self._execute_with_timing(
                    conn,
                    "SELECT user_id FROM conversations WHERE id = ?",
                    (conversation_id,),
                ).fetchone()
            if not row:
                return

            self.embed_and_store_async(row["user_id"], "message", message_id, content)
        except Exception:
            # Embedding freshness is best-effort; a failure must never break
            # the message save
            logger.warning(
                "Failed to schedule message embedding",
                extra={"message_id": message_id},
                exc_info=True,
            )

    def get_messages(self, conversation_id: str) -> list[Message]:
        """Get all messages for a conversation."""
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at",
                (conversation_id,),
            ).fetchall()

            return [row_to_message(row) for row in rows]

    def get_last_messages(self, conversation_id: str, limit: int) -> list[Message]:
        """The newest `limit` messages, oldest first: the tail of get_messages
        without reading the rest of the conversation."""
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                """SELECT * FROM messages WHERE conversation_id = ?
                   ORDER BY created_at DESC, rowid DESC LIMIT ?""",
                (conversation_id, limit),
            ).fetchall()
        return [row_to_message(row) for row in reversed(rows)]

    def get_message_by_id(self, message_id: str) -> Message | None:
        """Get a single message by its ID."""
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                "SELECT * FROM messages WHERE id = ?",
                (message_id,),
            ).fetchone()

            if not row:
                return None

            return row_to_message(row)

    def update_message_content(
        self,
        message_id: str,
        content: str,
        files: list[UploadedFile] | None = None,
        sources: list[dict[str, str]] | None = None,
        generated_images: list[dict[str, str]] | None = None,
        language: str | None = None,
        tool_outputs: list[dict[str, str]] | None = None,
        stop_reason: str | None = None,
        annotations: list[ClaimAnnotation] | None = None,
        grounding: GroundingSummary | None = None,
        research: dict[str, Any] | None = None,
        artifacts: list[ArtifactShown] | None = None,
        model_fallback: str | None = None,
        topic_notes: list[NoteShown] | None = None,
    ) -> Message | None:
        """Update an existing message's content fields.

        Used to fill in a placeholder message saved at stream start with the
        final content once streaming completes.

        Args:
            message_id: The message ID to update
            content: The message content text
            files: Optional list of file attachments (with 'data' and optional 'thumbnail')
            sources: Optional list of web sources
            generated_images: Optional list of generated image metadata
            language: Optional ISO 639-1 language code
            tool_outputs: Optional per-call tool output digests
            stop_reason: "user" when the user pressed Stop (partial reply kept)
            annotations: Optional grounding-check claim annotations
            grounding: Optional grounding summary for the footer
            research: Optional deep-research offer or run data
            artifacts: Artifact versions shown under the reply ([{id, version, title}])
            model_fallback: The model that wrote the reply when it was the fallback
            topic_notes: Topic notes the turn opened or changed ([{id, title, action}])

        Returns:
            The updated Message, or None if the message no longer exists
        """
        files = files or []

        _, files_json, sources_json, generated_images_json, tool_outputs_json = (
            _store_message_payload(message_id, files, sources, generated_images, tool_outputs)
        )
        now = utc_now()

        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                """UPDATE messages
                   SET content = ?, files = ?, sources = ?, generated_images = ?, language = ?,
                       tool_outputs = ?, stop_reason = ?, annotations = ?, grounding = ?,
                       research = ?, artifacts = ?, model_fallback = ?, topic_notes = ?
                   WHERE id = ?""",
                (
                    content,
                    files_json,
                    sources_json,
                    generated_images_json,
                    language,
                    tool_outputs_json,
                    stop_reason,
                    _json_or_none(annotations),
                    _json_or_none(grounding),
                    _json_or_none(research),
                    _json_or_none(artifacts),
                    model_fallback,
                    _json_or_none(topic_notes),
                    message_id,
                ),
            )

            if cursor.rowcount == 0:
                # The UPDATE matched nothing but still opened a transaction
                conn.rollback()
                return None

            # Update conversation's updated_at
            self._execute_with_timing(
                conn,
                """UPDATE conversations SET updated_at = ?
                   WHERE id = (SELECT conversation_id FROM messages WHERE id = ?)""",
                (to_db(now), message_id),
            )
            conn.commit()

            # Fetch the updated message to return
            row = self._execute_with_timing(
                conn,
                "SELECT * FROM messages WHERE id = ?",
                (message_id,),
            ).fetchone()

        if not row:
            return None

        self._schedule_message_embedding(message_id, row["conversation_id"], content)

        return row_to_message(row)

    def delete_empty_message(self, message_id: str) -> bool:
        """Delete a placeholder by ID without ownership checks.

        Only while it is still empty: a turn that failed after its reply was
        stored must not take the reply back.

        Args:
            message_id: The message ID to delete

        Returns:
            True if the message was deleted, False if not found or not empty
        """
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                "DELETE FROM messages WHERE id = ? AND TRIM(content) = ''",
                (message_id,),
            )
            conn.commit()
            return cursor.rowcount > 0
