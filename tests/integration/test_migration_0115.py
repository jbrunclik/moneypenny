"""Migration 0115 can run again over its own changes.

yoyo commits a migration's steps before it records it as applied. In production
that record hit "database is locked" (Dec 24 2026), and every restart then
failed on the index the first run had created.
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING

from src.db.models import Database

if TYPE_CHECKING:
    from pathlib import Path

_ID = "0115_index_review"


def _indexes(path: Path) -> set[str]:
    conn = sqlite3.connect(path)
    try:
        return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
    finally:
        conn.close()


def test_0115_applies_again_when_its_first_run_was_not_recorded(test_db_path: Path) -> None:
    Database(db_path=test_db_path).close()
    applied = _indexes(test_db_path)
    conn = sqlite3.connect(test_db_path)
    try:
        deleted = conn.execute("DELETE FROM _yoyo_migration WHERE migration_id = ?", (_ID,))
        assert deleted.rowcount == 1
        conn.commit()
    finally:
        conn.close()

    Database(db_path=test_db_path).close()

    assert _indexes(test_db_path) == applied
    conn = sqlite3.connect(test_db_path)
    try:
        query = "SELECT COUNT(*) FROM _yoyo_migration WHERE migration_id = ?"
        assert conn.execute(query, (_ID,)).fetchone()[0] == 1
    finally:
        conn.close()
