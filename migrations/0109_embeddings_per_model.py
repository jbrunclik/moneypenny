"""
Embeddings are stored per model: one row per (kind, ref_id, model).

Each provider has its own embedding model (docs/features/model-providers.md);
writes embed with every available provider's model and a search reads only
the active one's, so switching providers never compares vectors of two
models. The table is rebuilt to widen its unique key; rows are copied as they
are. Rollback keeps one row per (kind, ref_id), the Gemini one where both
exist (Gemini was the only provider before this).

legacy_alter_table: the rename must leave the messages_embedding_delete
trigger (migration 0095), which names this table, untouched.
"""

from typing import Any

from yoyo import step

__depends__ = {"0108_model_slots"}

_COLUMNS = "id, user_id, kind, ref_id, model, dim, vector, created_at"


def _table(unique: str) -> str:
    return f"""
        CREATE TABLE embeddings_new (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            ref_id TEXT NOT NULL,
            model TEXT NOT NULL,
            dim INTEGER NOT NULL,
            vector BLOB NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE({unique})
        )
    """


def _swap(conn: Any) -> None:
    cursor = conn.cursor()
    cursor.execute("PRAGMA legacy_alter_table = ON")
    cursor.execute("DROP TABLE embeddings")
    cursor.execute("ALTER TABLE embeddings_new RENAME TO embeddings")
    cursor.execute("PRAGMA legacy_alter_table = OFF")
    cursor.execute("CREATE INDEX idx_embeddings_user_kind ON embeddings(user_id, kind)")


def apply(conn: Any) -> None:
    cursor = conn.cursor()
    cursor.execute(_table("kind, ref_id, model"))
    cursor.execute(f"INSERT INTO embeddings_new ({_COLUMNS}) SELECT {_COLUMNS} FROM embeddings")
    _swap(conn)


def rollback(conn: Any) -> None:
    cursor = conn.cursor()
    cursor.execute(_table("kind, ref_id"))
    # The Gemini row first: INSERT OR IGNORE keeps the first per (kind, ref_id)
    cursor.execute(
        f"""INSERT OR IGNORE INTO embeddings_new ({_COLUMNS})
            SELECT {_COLUMNS} FROM embeddings
            ORDER BY model = 'gemini-embedding-001' DESC, created_at DESC"""
    )
    _swap(conn)


steps = [step(apply, rollback)]
