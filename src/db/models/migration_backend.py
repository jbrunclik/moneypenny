"""yoyo's SQLite backend for a database that other processes are writing to."""

from __future__ import annotations

from typing import TYPE_CHECKING

from yoyo.backends.core.sqlite3 import SQLiteBackend
from yoyo.connections import parse_uri

if TYPE_CHECKING:
    import sqlite3
    from pathlib import Path

_MIGRATION_TABLE = "_yoyo_migration"
# As long as a pooled connection waits
_BUSY_TIMEOUT_MS = 30_000


class MigrationBackend(SQLiteBackend):  # type: ignore[misc]
    """Waits for other writers instead of failing.

    A plain BEGIN takes the write lock only at the first write. If another
    connection committed since the transaction's first read, SQLite then
    refuses at once, whatever the timeout: a migration's changes stayed while
    its record did not (Dec 24 2026 outage).
    """

    def init_connection(self, connection: sqlite3.Connection) -> None:
        connection.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")

    def begin(self) -> None:
        self.execute("BEGIN IMMEDIATE")
        self._in_transaction = True


def open_migration_backend(db_path: Path) -> MigrationBackend:
    """yoyo's backend for the database, as its ``get_backend`` builds one."""
    backend = MigrationBackend(parse_uri(f"sqlite:///{db_path}"), _MIGRATION_TABLE)
    backend.init_database()
    return backend
