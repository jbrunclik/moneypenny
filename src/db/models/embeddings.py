"""Embeddings storage mixin (semantic recall over memories and messages).

Vectors are packed float32 blobs (src/utils/embeddings.py); similarity search
is brute-force cosine in Python - at family scale (a few thousand vectors per
user) that is faster and simpler than a vector-index extension.
"""

from __future__ import annotations

import sqlite3
import threading
import uuid
from collections.abc import Collection
from typing import TYPE_CHECKING, Any

from src.config import Config
from src.db.models.conversation_rows import SEARCHABLE_CHAT_SQL
from src.db.models.timestamps import to_db
from src.utils.clock import utc_now
from src.utils.embeddings import embed_text, pack_vector
from src.utils.logging import carry_request_id, get_logger
from src.utils.model_roles import embedding_models_to_write

if TYPE_CHECKING:
    from datetime import datetime

    from src.utils.connection_pool import ConnectionPool

logger = get_logger(__name__)


class EmbeddingsMixin:
    """Mixin providing embedding-vector storage operations."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def upsert_embedding(
        self,
        user_id: str,
        kind: str,
        ref_id: str,
        model: str,
        dim: int,
        vector: bytes,
    ) -> None:
        """Insert or replace `model`'s embedding for (kind, ref_id)."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                """INSERT INTO embeddings (id, user_id, kind, ref_id, model, dim, vector, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(kind, ref_id, model) DO UPDATE SET
                       user_id = excluded.user_id,
                       dim = excluded.dim,
                       vector = excluded.vector,
                       created_at = excluded.created_at""",
                (
                    str(uuid.uuid4()),
                    user_id,
                    kind,
                    ref_id,
                    model,
                    dim,
                    vector,
                    to_db(utc_now()),
                ),
            )
            conn.commit()

    if TYPE_CHECKING:

        def record_embedding_cost(self, text: str, user_id: str | None, model: str) -> float:
            """Defined in SideCostsMixin."""

    def embed_and_store(self, user_id: str, kind: str, ref_id: str, text: str) -> None:
        """Embed text with every available provider's embedding model and upsert
        each vector, so a provider switch finds its vectors there. Failures are
        logged, never raised."""
        for model in embedding_models_to_write():
            vec = embed_text(text, model)
            if vec is None:
                continue
            self.record_embedding_cost(text, user_id, model)
            try:
                self.upsert_embedding(user_id, kind, ref_id, model, len(vec), pack_vector(vec))
            except Exception:
                logger.warning(
                    "Failed to store embedding",
                    extra={"kind": kind, "ref_id": ref_id, "model": model},
                    exc_info=True,
                )

    def embed_and_store_async(self, user_id: str, kind: str, ref_id: str, text: str) -> None:
        """embed_and_store on a daemon thread: embedding freshness is
        best-effort and the write path must not block on the embedding API."""
        if not Config.EMBEDDINGS_ENABLED:
            return
        threading.Thread(
            target=carry_request_id(self.embed_and_store),
            args=(user_id, kind, ref_id, text),
            daemon=True,
            name=f"embed-{kind}",
        ).start()

    def get_embeddings(
        self, user_id: str, kind: str, model: str | None = None
    ) -> list[tuple[str, int, bytes]]:
        """All (ref_id, dim, vector) rows for a user and kind; a search passes
        its model (vectors of two models are not comparable)."""
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                """SELECT ref_id, dim, vector FROM embeddings
                   WHERE user_id = ? AND kind = ? AND (? IS NULL OR model = ?)""",
                (user_id, kind, model, model),
            )
            return [(row[0], row[1], row[2]) for row in cursor.fetchall()]

    def get_embeddings_for_refs(
        self, kind: str, ref_ids: Collection[str], model: str
    ) -> list[tuple[str, int, bytes]]:
        """(ref_id, dim, vector) for exactly these refs, whoever wrote them.
        Callers pass only ids the turn may see (a project's memories are
        written by several members; the stored user_id is the last writer)."""
        ids = list(ref_ids)
        if not ids:
            return []
        marks = ", ".join("?" * len(ids))
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                f"""SELECT ref_id, dim, vector FROM embeddings
                    WHERE kind = ? AND model = ? AND ref_id IN ({marks})""",
                (kind, model, *ids),
            )
            return [(row[0], row[1], row[2]) for row in cursor.fetchall()]

    def get_message_embeddings(
        self, user_id: str, after: datetime | None, before: datetime | None, model: str
    ) -> list[tuple[str, int, bytes]]:
        """The user's message (ref_id, dim, vector) rows from ``[after, before)``.

        A dated past-chat search ranks within the period: ranking all time and
        filtering afterwards left older, closer chats holding every slot.
        """
        after_db = to_db(after) if after else None
        before_db = to_db(before) if before else None
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                """SELECT e.ref_id, e.dim, e.vector FROM embeddings e
                   JOIN messages m ON m.id = e.ref_id
                   WHERE e.user_id = ? AND e.kind = 'message' AND e.model = ?
                     AND (? IS NULL OR m.created_at >= ?)
                     AND (? IS NULL OR m.created_at < ?)""",
                (user_id, model, after_db, after_db, before_db, before_db),
            )
            return [(row[0], row[1], row[2]) for row in cursor.fetchall()]

    def get_message_rows_for_ids(
        self,
        user_id: str,
        message_ids: list[str],
        after: datetime | None = None,
        before: datetime | None = None,
    ) -> list[tuple[str, str, str, str, str]]:
        """Resolve message ids to (message_id, conversation_id, content,
        created_at, conversation_title), scoped to the user's conversations.

        Used to render semantic search hits, never from the planner or a
        program chat; ids whose message or conversation
        no longer exists simply drop out (a trashed conversation keeps its
        embeddings until the purge), and so do messages outside
        ``[after, before)``.
        """
        if not message_ids:
            return []
        placeholders = ",".join("?" for _ in message_ids)
        after_db = to_db(after) if after else None
        before_db = to_db(before) if before else None
        with self._pool.get_connection() as conn:
            cursor = self._execute_with_timing(
                conn,
                f"""SELECT m.id, m.conversation_id, m.content, m.created_at, c.title
                    FROM messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    WHERE c.user_id = ? AND c.deleted_at IS NULL AND {SEARCHABLE_CHAT_SQL}
                      AND (? IS NULL OR m.created_at >= ?)
                      AND (? IS NULL OR m.created_at < ?)
                      AND m.id IN ({placeholders})""",  # placeholders only
                (user_id, after_db, after_db, before_db, before_db, *message_ids),
            )
            rows = cursor.fetchall()
        by_id = {row[0]: (row[0], row[1], row[2], row[3], row[4]) for row in rows}
        # Preserve the caller's (similarity-ranked) order
        return [by_id[message_id] for message_id in message_ids if message_id in by_id]

    def delete_embedding(self, kind: str, ref_id: str) -> None:
        """Remove every model's embedding for (kind, ref_id), if any."""
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "DELETE FROM embeddings WHERE kind = ? AND ref_id = ?",
                (kind, ref_id),
            )
            conn.commit()
