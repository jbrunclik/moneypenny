#!/usr/bin/env python3
"""Run the pending migrations on a copy of the database.

`make update` runs this from the new commit's code, unpacked beside the live
checkout, before anything there changes: a migration that fails on the real
data stops the deploy while the old version keeps running.

Usage:
    python scripts/rehearse_migrations.py DATABASE
"""

import os
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))


def rehearse(database: Path) -> int:
    """Migrate a copy of `database`; returns how many migrations it ran."""
    # Beside the database: the system's temp folder may be too small, or in memory
    with tempfile.TemporaryDirectory(prefix=".rehearsal-", dir=database.parent) as folder:
        copy = Path(folder) / "chatbot.db"
        source = sqlite3.connect(f"file:{database}?mode=ro", uri=True)
        target = sqlite3.connect(copy)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()

        # A migration may write files too: to an empty store, never the live
        # one. Set before the import, which reads the settings.
        os.environ["DATABASE_PATH"] = str(copy)
        os.environ["BLOB_STORAGE_PATH"] = str(Path(folder) / "files.db")
        from src.db.models import Database

        db = Database(db_path=copy, apply_migrations=False)
        try:
            pending = db.pending_migration_count()
            db.migrate()
            left = db.pending_migration_count()
        finally:
            db.close()
        if left:
            raise RuntimeError(f"{left} migrations are still pending")

        conn = sqlite3.connect(copy)
        try:
            result = conn.execute("PRAGMA quick_check").fetchone()[0]
        finally:
            conn.close()
        if result != "ok":
            raise RuntimeError(f"quick_check: {result}")
        return pending


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    database = Path(sys.argv[1]).resolve()
    if not database.exists():
        print("No database yet, nothing to rehearse")
        return 0
    started = time.monotonic()
    count = rehearse(database)
    print(f"Rehearsed {count} migrations on a copy in {time.monotonic() - started:.1f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
