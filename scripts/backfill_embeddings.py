#!/usr/bin/env python3
"""Backfill one embedding model's vectors for existing memories and messages.

Embeddings are stored per model (migration 0109): new writes embed with every
available provider's model, so this covers rows written before a provider
was added - run it with that provider's embedding model before switching to
it. Idempotent: only rows without a vector of that model are embedded.

Usage:
    python scripts/backfill_embeddings.py --model text-embedding-3-small \
        [--dry-run] [--kind memory|message]
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

sys.path.insert(0, str(Path(__file__).parent.parent))

from dotenv import load_dotenv

load_dotenv(Path(__file__).parent.parent / ".env")

if TYPE_CHECKING:
    from src.db.models import Database

# Courtesy pause between embedding API calls
_SLEEP_BETWEEN_CALLS_SECONDS = 0.2


@dataclass
class Backfilled:
    embedded: int = 0
    failed: int = 0
    cost_usd: float = 0.0


def _rows_missing_embeddings(
    conn: sqlite3.Connection, kind: str, model: str
) -> list[tuple[str, str, str]]:
    """(ref_id, user_id, content) rows of `kind` with no `model` vector yet."""
    if kind == "memory":
        query = """
            SELECT m.id, m.user_id, m.content FROM user_memories m
            LEFT JOIN embeddings e ON e.kind = 'memory' AND e.ref_id = m.id AND e.model = ?
            WHERE e.id IS NULL AND m.deleted_at IS NULL AND TRIM(m.content) != ''
        """
    else:
        query = """
            SELECT msg.id, c.user_id, msg.content FROM messages msg
            JOIN conversations c ON c.id = msg.conversation_id
            LEFT JOIN embeddings e ON e.kind = 'message' AND e.ref_id = msg.id AND e.model = ?
            WHERE e.id IS NULL AND TRIM(msg.content) != ''
        """
    return [(row[0], row[1], row[2]) for row in conn.execute(query, (model,)).fetchall()]


def backfill(
    conn: sqlite3.Connection, db: Database, model: str, kinds: list[str], pause: float = 0.0
) -> Backfilled:
    """Embed every `kinds` row missing a `model` vector; its count and cost."""
    from src.utils import embeddings

    done = Backfilled()
    for kind in kinds:
        rows = _rows_missing_embeddings(conn, kind, model)
        for i, (ref_id, user_id, content) in enumerate(rows, 1):
            vec = embeddings.embed_text(content, model)
            if vec is None:
                done.failed += 1
            else:
                done.cost_usd += db.record_embedding_cost(content, user_id, model)
                db.upsert_embedding(
                    user_id, kind, ref_id, model, len(vec), embeddings.pack_vector(vec)
                )
                done.embedded += 1
            if i % 50 == 0:
                print(f"  {kind}: {i}/{len(rows)}")
            time.sleep(pause)
    return done


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="the embedding model to backfill")
    parser.add_argument("--dry-run", action="store_true", help="only count, don't embed")
    parser.add_argument("--kind", choices=["memory", "message"], help="limit to one kind")
    args = parser.parse_args()

    from src.config import Config
    from src.db.models import db, skip_if_migrations_pending

    if skip_if_migrations_pending("backfill-embeddings"):
        return 0
    models = {roles["embedding"] for roles in Config.MODEL_ROLES.values()}
    if args.model not in models:
        print(f"Unknown embedding model {args.model!r}: one of {sorted(models)}")
        return 1

    kinds = [args.kind] if args.kind else ["memory", "message"]
    with sqlite3.connect(Config.DATABASE_PATH) as conn:
        for kind in kinds:
            missing = len(_rows_missing_embeddings(conn, kind, args.model))
            print(f"{kind}: {missing} rows missing {args.model} embeddings")
        if args.dry_run:
            return 0
        done = backfill(conn, db, args.model, kinds, pause=_SLEEP_BETWEEN_CALLS_SECONDS)

    print(f"Done: {done.embedded} embedded, {done.failed} failed, ${done.cost_usd:.4f}")
    return 0 if done.failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
