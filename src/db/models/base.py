"""Base database infrastructure.

Contains the core Database class with initialization and connection pooling.
The Database class is extended via mixins defined in other modules.
"""

import sqlite3
from pathlib import Path
from typing import Any

from yoyo import read_migrations

from src.config import Config
from src.db.models.migration_backend import open_migration_backend
from src.db.models.timestamps import register_sql_functions
from src.utils.connection_pool import ConnectionPool
from src.utils.db_helpers import execute_with_timing, init_query_logging
from src.utils.logging import get_logger

logger = get_logger(__name__)

# Path to migrations directory
MIGRATIONS_DIR = Path(__file__).parent.parent.parent.parent / "migrations"


class DatabaseBase:
    """Base database class with core infrastructure.

    Provides connection pooling, query execution with timing, and migration support.
    Extended via mixins for specific entity operations.
    """

    def __init__(self, db_path: Path | None = None, *, apply_migrations: bool = True) -> None:
        """Open the database; ``apply_migrations`` brings its schema up to date.

        Only the web app (``create_app``) and harnesses that build a fresh
        database apply migrations. The process-wide ``db`` is built without:
        timers and scripts run from the same checkout, so after a deploy's pull
        they would otherwise apply a new migration before its backup and
        outside the health gate (see ``skip_if_migrations_pending``).
        """
        self.db_path = db_path or Config.DATABASE_PATH
        # Query logging is only active in development/debug mode
        self._should_log_queries, self._slow_query_threshold_ms = init_query_logging()
        # Use connection pool for efficient connection reuse
        # Every pooled connection gets the timestamp SQL functions (app_local_date)
        self._pool = ConnectionPool(self.db_path, on_connect=register_sql_functions)
        if apply_migrations:
            self._init_db()

    def migrate(self) -> None:
        """Apply pending migrations (the web app calls this at startup)."""
        self._init_db()

    def pending_migration_count(self) -> int:
        """Number of migrations this code has that the database lacks (no lock taken)."""
        backend = open_migration_backend(self.db_path)
        try:
            return len(backend.to_apply(read_migrations(str(MIGRATIONS_DIR))))
        finally:
            backend.connection.close()

    def close(self) -> None:
        """Close all connections in the pool.

        Call this on application shutdown.
        """
        self._pool.close_all()

    def close_thread_connection(self) -> None:
        """Close the calling thread's connection: a short-lived thread does this
        before it ends, or the pool keeps the connection."""
        self._pool.close_thread_connection()

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute a query with optional timing and logging.

        Delegates to shared execute_with_timing() helper.
        """
        return execute_with_timing(
            conn,
            query,
            params,
            should_log=self._should_log_queries,
            slow_query_threshold_ms=self._slow_query_threshold_ms,
        )

    def _init_db(self) -> None:
        """Run yoyo migrations to initialize/update the database schema."""
        logger.debug("Initializing database", extra={"db_path": str(self.db_path)})
        backend = open_migration_backend(self.db_path)
        migrations = read_migrations(str(MIGRATIONS_DIR))
        try:
            # Lock only when something is pending: every process that opens
            # the database (web workers, scheduler timers) ran this, and a run
            # that died while SQLite was busy left yoyo's lock row behind -
            # the next deploy's workers then crash-looped on LockTimeout
            # (Oct 13 2026). Re-checked under the lock, so two processes never
            # apply the same migration.
            if backend.to_apply(migrations):
                # A long migration keeps the other new workers waiting here;
                # yoyo's 10 s default made them fail to boot (LockTimeout)
                with backend.lock(timeout=Config.MIGRATION_LOCK_TIMEOUT_SECONDS):
                    migrations_to_apply = backend.to_apply(migrations)
                    if migrations_to_apply:
                        logger.info(
                            "Applying database migrations",
                            extra={"count": len(migrations_to_apply)},
                        )
                    backend.apply_migrations(migrations_to_apply)
            # Switch the file to WAL once, here, while nothing else holds it.
            # The pool sets WAL on every new connection too, but two first
            # connections switching a fresh rollback-journal file at the same
            # moment make one fail at once with "database is locked" (the busy
            # timeout does not cover the switch). WAL persists in the file, so
            # later connections find it already set.
            backend.connection.execute("PRAGMA journal_mode=WAL")
        finally:
            backend.connection.close()
