"""A write by another process while a migration is recorded makes it wait, not fail.

yoyo began its transactions with a plain BEGIN and read before it wrote. When
another connection committed in between, SQLite refused the write at once, with
no busy timeout: the migration's changes stayed, its record did not (the Dec 24
2026 outage).
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from src.db.models import Database
from src.db.models.migration_backend import MigrationBackend

if TYPE_CHECKING:
    from pathlib import Path

    import pytest


def test_another_write_while_a_migration_is_recorded(
    test_db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    Database(db_path=test_db_path).close()
    other = sqlite3.connect(test_db_path, timeout=0, isolation_level=None)
    last = other.execute(
        "SELECT migration_id FROM _yoyo_migration ORDER BY migration_id DESC LIMIT 1"
    ).fetchone()[0]
    other.execute("DELETE FROM _yoyo_migration WHERE migration_id = ?", (last,))
    other.execute("CREATE TABLE other_writes (n INTEGER)")
    refused: list[str] = []
    original = MigrationBackend.ensure_internal_schema_updated

    def read_then_other_write(self: Any) -> None:
        """The other process writes right after yoyo's read in the transaction."""
        original(self)
        if self._in_transaction:
            self.execute("SELECT COUNT(*) FROM _yoyo_migration").fetchone()
            try:
                other.execute("INSERT INTO other_writes VALUES (1)")
            except sqlite3.OperationalError as e:
                refused.append(str(e))

    monkeypatch.setattr(MigrationBackend, "ensure_internal_schema_updated", read_then_other_write)
    try:
        Database(db_path=test_db_path).close()

        # The migration held the write lock from the start; the other one waits
        assert refused == ["database is locked"]
        query = "SELECT COUNT(*) FROM _yoyo_migration WHERE migration_id = ?"
        assert other.execute(query, (last,)).fetchone()[0] == 1
    finally:
        other.close()
