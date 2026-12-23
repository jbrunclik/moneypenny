"""Embeddings are stored per model (migrations/0109_embeddings_per_model.py):
every available provider's embedding model gets a row, and a search reads
only the active provider's, so switching providers never compares vectors
of two models."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import date
from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest
from yoyo import get_backend, read_migrations

from scripts import backfill_embeddings
from src.agent.tools import memory as memory_tool
from src.agent.tools.context import set_conversation_context
from src.config import Config
from src.db.models import Database, use_database
from src.db.models import base as db_base
from src.db.models.notes import NewDecision, NoteWrite
from src.utils.embeddings import pack_vector

if TYPE_CHECKING:
    from src.db.models import User

_GEMINI = "gemini-embedding-001"
_OPENAI = "text-embedding-3-small"


@pytest.fixture
def database(test_database: Database) -> Iterator[Database]:
    with use_database(test_database), patch.object(memory_tool, "db", test_database):
        yield test_database


@pytest.fixture
def both_providers(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "GEMINI_API_KEY", "g")
    monkeypatch.setattr(Config, "FOUNDRY_ENDPOINT", "https://foundry.example/")
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "k")
    monkeypatch.setattr(Config, "EMBEDDINGS_ENABLED", True)


def _models(db: Database, ref_id: str) -> set[str]:
    with db._pool.get_connection() as conn:
        rows = conn.execute("SELECT model FROM embeddings WHERE ref_id = ?", (ref_id,))
        return {row[0] for row in rows.fetchall()}


def test_a_memory_is_embedded_by_every_available_provider(
    database: Database, test_user: User, both_providers: None
) -> None:
    asked: list[str] = []

    def embed(text: str, model: str) -> list[float]:
        asked.append(model)
        return [1.0, 0.0]

    with patch("src.db.models.embeddings.embed_text", embed):
        database.embed_and_store(test_user.id, "memory", "mem-1", "Has a dog")

    assert sorted(asked) == [_GEMINI, _OPENAI]
    assert _models(database, "mem-1") == {_GEMINI, _OPENAI}


def _search(user_id: str, query_vec: list[float]) -> str:
    set_conversation_context("conv-1", user_id)
    try:
        with patch.object(memory_tool, "embed_text", lambda text, model: query_vec):
            return str(memory_tool.search_memory.invoke({"query": "what pet"}))
    finally:
        set_conversation_context(None, None)


def test_a_search_on_openai_reads_only_openai_vectors(
    database: Database, test_user: User, both_providers: None
) -> None:
    dog = database.add_memory(test_user.id, "Has a golden retriever", "fact")
    cat = database.add_memory(test_user.id, "Owns a tabby", "fact")
    # The Gemini vector of "cat" points where the query does: it must not count
    database.upsert_embedding(test_user.id, "memory", cat.id, _GEMINI, 2, pack_vector([1.0, 0.0]))
    database.upsert_embedding(test_user.id, "memory", dog.id, _OPENAI, 2, pack_vector([1.0, 0.0]))

    with patch("src.services.model_provider.active_provider", return_value="openai"):
        result = _search(test_user.id, [1.0, 0.0])

    assert "golden retriever" in result
    assert "tabby" not in result


def test_only_gemini_vectors_and_openai_active_finds_nothing_semantic(
    database: Database, test_user: User, both_providers: None
) -> None:
    memory = database.add_memory(test_user.id, "Has a golden retriever", "fact")
    database.upsert_embedding(
        test_user.id, "memory", memory.id, _GEMINI, 2, pack_vector([1.0, 0.0])
    )

    with (
        patch("src.services.model_provider.active_provider", return_value="openai"),
        patch.object(memory_tool, "embed_text", lambda text, model: [1.0, 0.0]),
    ):
        ids = memory_tool._semantic_ids(test_user.id, "what pet", {memory.id})

    assert ids == []


def test_backfill_adds_exactly_the_missing_rows_once(
    database: Database, test_user: User, both_providers: None, test_db_path: object
) -> None:
    kept = database.add_memory(test_user.id, "Has a dog", "fact")
    missing = database.add_memory(test_user.id, "Likes tea", "fact")
    database.upsert_embedding(test_user.id, "memory", kept.id, _OPENAI, 2, pack_vector([1.0, 0.0]))
    database.upsert_embedding(test_user.id, "memory", kept.id, _GEMINI, 2, pack_vector([1.0, 0.0]))
    database.upsert_embedding(
        test_user.id, "memory", missing.id, _GEMINI, 2, pack_vector([1.0, 0.0])
    )

    with (
        patch("src.utils.embeddings.embed_text", lambda text, model: [0.5, 0.5]),
        sqlite3.connect(str(test_db_path)) as conn,
    ):
        first = backfill_embeddings.backfill(conn, database, _OPENAI, ["memory"])
        again = backfill_embeddings.backfill(conn, database, _OPENAI, ["memory"])

    assert (first.embedded, first.failed) == (1, 0)
    assert first.cost_usd > 0
    assert (again.embedded, again.failed) == (0, 0)
    assert _models(database, missing.id) == {_GEMINI, _OPENAI}


_MIGRATION = "0109_embeddings_per_model"


def _migrate(path: object, *, up: bool) -> None:
    backend = get_backend(f"sqlite:///{path}")
    migrations = read_migrations(str(db_base.MIGRATIONS_DIR))
    with backend.lock():
        if up:
            todo = backend.to_apply(migrations)
            backend.apply_migrations(todo.filter(lambda m: m.id == _MIGRATION))
        else:
            todo = backend.to_rollback(migrations)
            backend.rollback_migrations(todo.filter(lambda m: m.id == _MIGRATION))


def test_0109_rolls_back_to_one_row_per_ref_keeping_gemini(
    test_db_path: object, test_user: User
) -> None:
    db = Database(db_path=test_db_path)  # type: ignore[arg-type]
    db.upsert_embedding(test_user.id, "memory", "mem-1", _OPENAI, 2, pack_vector([0.0, 1.0]))
    db.upsert_embedding(test_user.id, "memory", "mem-1", _GEMINI, 2, pack_vector([1.0, 0.0]))
    db.upsert_embedding(test_user.id, "memory", "mem-2", _OPENAI, 2, pack_vector([0.0, 1.0]))
    db.close()

    _migrate(test_db_path, up=False)
    with sqlite3.connect(str(test_db_path)) as conn:
        down = dict(conn.execute("SELECT ref_id, model FROM embeddings").fetchall())
    _migrate(test_db_path, up=True)
    with sqlite3.connect(str(test_db_path)) as conn:
        up = dict(conn.execute("SELECT ref_id, model FROM embeddings").fetchall())

    assert down == {"mem-1": _GEMINI, "mem-2": _OPENAI}
    assert up == down


def _at(score: float) -> list[float]:
    """A unit vector at cosine `score` to the query [1, 0]."""
    return [score, (1 - score**2) ** 0.5]


@pytest.mark.parametrize(
    ("provider", "model", "score", "found"),
    [
        ("openai", _OPENAI, 0.4, True),  # related on OpenAI's scale
        ("openai", _OPENAI, 0.25, False),  # 42% of unrelated memories score this high
        ("gemini", _GEMINI, 0.4, False),  # far on Gemini's
    ],
)
def test_the_cut_off_follows_the_embedding_model(
    database: Database,
    test_user: User,
    both_providers: None,
    provider: str,
    model: str,
    score: float,
    found: bool,
) -> None:
    """Dec 9 2026: 3% of memory pairs reach 0.5 on text-embedding-3-small
    (81% on Gemini), so on OpenAI semantic recall found almost nothing. On
    query-style probes 0.3 kept every right memory and let 24% of unrelated
    ones through (0.2: 58%)."""
    memory = database.add_memory(test_user.id, "Has a golden retriever", "fact")
    database.upsert_embedding(test_user.id, "memory", memory.id, model, 2, pack_vector(_at(score)))

    with patch("src.services.model_provider.active_provider", return_value=provider):
        ids = _semantic(test_user.id, memory.id)

    assert (ids == [memory.id]) is found


def _semantic(user_id: str, memory_id: str) -> list[str]:
    with patch.object(memory_tool, "embed_text", lambda text, model: [1.0, 0.0]):
        return memory_tool._semantic_ids(user_id, "what pet", {memory_id})


def test_a_backfill_covers_notes_with_their_decisions(
    database: Database, test_user: User, both_providers: None
) -> None:
    decision = NewDecision(date(2026, 12, 1), "Local only", "No cloud")
    write = NoteWrite("create", title="Lighting", body="Two rooms", decisions=(decision,))
    [note_id] = database.apply_note_batch(
        test_user.id, None, [write], max_entries=9, max_decisions=9
    )
    asked: list[str] = []

    def embed(text: str, model: str) -> list[float]:
        asked.append(text)
        return [1.0, 0.0]

    with patch("src.utils.embeddings.embed_text", embed), database._pool.get_connection() as conn:
        done = backfill_embeddings.backfill(conn, database, _OPENAI, ["note"])
    assert done.embedded == 1
    assert "Lighting" in asked[0] and "Local only" in asked[0]
    assert _models(database, note_id) == {_OPENAI}
