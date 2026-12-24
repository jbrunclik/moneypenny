# Database Architecture

The app uses SQLite for data storage with a separate blob storage database for files and thumbnails.

## Database Files

- **`chatbot.db`** - Main database (users, conversations, messages with metadata)
- **`files.db`** - Blob storage (file data, thumbnails)

## Blob Storage

File data and thumbnails are stored in a separate SQLite database to keep the main database small and fast.

### Why Separate Blob Storage

- Main DB stays small (~KB per message instead of ~MB with embedded images)
- Faster queries on conversations and messages (no large BLOB columns)
- Native SQLite BLOB storage is ~33% smaller than base64-encoded JSON
- Easier backup strategies (can backup main DB more frequently)

### Key Format

Blobs are stored with keys that encode the message and file index:

- **Files**: `{message_id}/{index}` (e.g., `msg-abc123/0`)
- **Thumbnails**: `{message_id}/{index}.thumb` (e.g., `msg-abc123/0.thumb`)

### How It Works

**1. Message creation** - When a message with files is saved:
- File metadata (name, type, size, has_thumbnail) stored in `messages.files` JSON column
- File binary data extracted from base64, saved to blob store
- A file whose write fails fails the message save, and the blobs already written for it are removed (Dec 18 2026; until then the message was saved listing a file with no bytes). A thumbnail stays best-effort
- Thumbnail data (if present) saved separately with `.thumb` suffix

**2. File retrieval** - `/api/messages/<id>/files/<idx>` endpoint:
- First tries blob store lookup with `{message_id}/{index}` key
- Falls back to legacy base64 in `messages.files` JSON (for unmigrated messages)

**3. Thumbnail retrieval** - `/api/messages/<id>/files/<idx>/thumbnail` endpoint:
- First tries blob store lookup with `{message_id}/{index}.thumb` key
- Falls back to legacy `thumbnail` field in files JSON

**4. Conversation deletion**:
- A user delete first only sets `deleted_at` (the [trash](../features/ui-conversations.md#trash)); blobs go when the trash entry is purged, deleted forever, or emptied
- Uses `delete_by_prefixes()` to delete all blobs for all messages in a single SQL query (batched deletion)

### Indexing

The blob store uses `key TEXT PRIMARY KEY` which automatically provides a B-tree index:
- Exact key lookups (`WHERE key = ?`)
- Prefix queries (`WHERE key LIKE 'prefix%'`) - SQLite uses the B-tree for left-anchored LIKE patterns

No additional indexes are needed.

### Configuration

```bash
# .env
BLOB_STORAGE_PATH=files.db  # Path relative to project root (default: files.db)
```

### Migration

Existing messages are migrated via yoyo migration `0012_migrate_files_to_blob_store.py`:
- Processes messages in batches of 100
- Extracts base64 data → saves to blob store
- Updates JSON to remove `data`/`thumbnail`, add `size`/`has_thumbnail`
- Idempotent (skips already migrated files)
- Has rollback support

### Key Files

- [blob_store.py](../../src/db/blob_store.py) - `BlobStore` class with CRUD methods
- [models/helpers.py](../../src/db/models/helpers.py) - Blob key helpers, file metadata extraction
- [routes/files.py](../../src/api/routes/files.py) - File/thumbnail endpoints with blob store + legacy fallback
- [config.py](../../src/config.py) - Configuration
- [0011_create_blob_store.py](../../migrations/0011_create_blob_store.py) - Creates blob store DB
- [0012_migrate_files_to_blob_store.py](../../migrations/0012_migrate_files_to_blob_store.py) - Migrates existing data

### Testing

- Unit tests: [test_blob_store.py](../../tests/unit/test_blob_store.py)
- Test fixtures use isolated blob stores per test (see `test_blob_store` fixture in conftest.py)

---

## Connection Pooling

The application uses thread-local connection pooling to avoid the overhead of repeatedly opening and closing database connections.

### How It Works

1. Each thread gets its own connection that's reused for all operations
2. Connections are stored in a thread-local variable and tracked for cleanup
3. Broken connections are detected and replaced automatically
4. WAL (Write-Ahead Logging) mode is enabled for better concurrent read/write performance, with `synchronous=NORMAL` (Dec 24 2026): commits don't wait for the disk, so a power cut can lose the last ones but never corrupts the file; an app crash or restart loses nothing

### Why Thread-Local Instead of Traditional Pool

- SQLite uses file-level locking, so connection pools don't improve concurrency
- Reusing connections within a thread avoids open/close overhead
- Thread-local connections avoid thread-safety issues without explicit locking

### Key Features

- Automatic connection health checking (verifies connection with `SELECT 1`)
- Graceful handling of broken connections (creates new connection if broken)
- Rollback on exceptions (uncommitted transactions are rolled back)
- Proper cleanup on shutdown (`close()` method closes all connections)

### Usage in Code

```python
# Both Database and BlobStore use the same pattern
with self._pool.get_connection() as conn:
    conn.execute("SELECT * FROM users")
    conn.commit()
```

### Gotcha: a write without `conn.commit()` locks the database

`get_connection()` does not commit on exit, and the connection outlives the
request on its pooled thread. A write that never commits keeps its transaction,
and the database's write lock, open on an idle thread. Every other writer, in
any process, then fails with `database is locked` until a later request on that
same thread happens to commit, or the service restarts. Reads still work, so
`/api/health` stays 200. This happened twice on Oct 25 2026, both times from
`record_client_error`. Every write path ends with `conn.commit()`. The test
suite enforces it: `test_database` fails any test that leaves the write lock
held. `/api/ready` (and with it the deploy gate) reports `database_writes:
error` while the lock is stuck. In
production, `/proc/locks` shows the culprit: the PID holding a WRITE lock on
byte 120 of `chatbot.db-shm` is the one with the open write.

### Gotcha: thread-ident recycling

The pool tracks connections in a dict keyed by `threading.get_ident()`. That ident is **not unique over time** - the OS recycles idents after a thread dies, so a brand-new thread can be handed the same key a dead thread used. Combined with deferred cleanup (a `weakref.finalize` callback that fires when the old `Thread` object is garbage-collected), a naive "pop and close whatever sits under this ident" callback closed a *live* connection belonging to the new thread mid-`execute`, crashing the sqlite3 C extension. This surfaced as CI segfaults ("Segmentation fault (core dumped)") killing the E2E server mid-run.

**Invariant:** never assume `get_ident()` uniquely identifies a thread over time. Any per-thread registry with deferred cleanup (finalizers, reapers) must **identity-guard** before removing or closing - the finalizer must close only the exact connection it was registered for, not the dict's current entry:

```python
# _release_connection / close_thread_connection in connection_pool.py
if connections.get(thread_id) is conn:  # identity check, not just key presence
    connections.pop(thread_id, None)
conn.close()
```

Keep `faulthandler.enable()` in `tests/e2e-server.py` - its traceback dump is what made this diagnosable.

**Same crash, other path (Oct 2026):** `close_all()` closed every pooled connection from the
calling thread, including one a live thread was mid-statement on. Test teardown
(`db.close()`) raced the previous request's still-running stream thread inside
`journal_append_events` and segfaulted the backend CI job. `close_all()` now skips
connections owned by other live threads. Each one's finalizer closes it when the thread exits.
Rule: never close a sqlite connection from a thread other than its live owner.

A short-lived thread of our own calls `close_thread_connection()` (on `db` and on
the blob store) when it ends, instead of waiting for its finalizer.

### Key Files

- [connection_pool.py](../../src/utils/connection_pool.py) - `ConnectionPool` class (see `_release_connection` / `close_thread_connection` identity guards)
- [models/base.py](../../src/db/models/base.py) - `Database` class uses `self._pool`
- [blob_store.py](../../src/db/blob_store.py) - `BlobStore` class uses `self._pool`

---

## Timestamps

Every datetime in the app is **aware**: instants are UTC, and the
household's days are drawn in `APP_TIMEZONE`. Rule B12 in
[conventions](../conventions.md) and its guards keep it that way. Every stored
timestamp is fixed-width UTC (`YYYY-MM-DDTHH:MM:SS.ffffff+00:00`, the string
the API sends; it sorts chronologically as a string), and a value without an
offset is an error on read.

History ([the timezone design](../superpowers/specs/2026-10-26-timezone-aware-datetimes-design.md)):
until Nov 2026 columns held one of two naive formats - **local-naive** (host
wall-clock time, Europe/Prague) for conversation data, costs, memories, users,
push subscriptions, client errors and the agents' `last_viewed_at` (now
`conversations.standing_viewed_at`), and
**UTC-naive** for the rest of the agent tables, caches, kv_store, settings and
artifacts (only since Jun 10 2026; older rows there were local too). Migration
0072 (Nov 1 2026) rewrote every column as fixed-width UTC from its `COLUMNS`
map, emptied the cache tables instead of converting them, and dropped
`sync_change_message_update` around the messages rewrite so the sync counter
moved once per conversation, not per message (dry run on a production backup:
95k values in 1.5 s, every instant and ordering unchanged). It set an
app_settings flag `timestamp_storage` that the app read during the switch;
step 4 (Nov 7 2026) confirmed production held no naive values left, removed
the legacy reading and writing, and migration 0074 dropped the flag. 0072's
rollback writes the legacy formats back, which only code from before step 4
can read.

Two write-only columns (`blobs.created_at` in `files.db`,
`embeddings.created_at`) are written with `to_db` too. Timestamps inside JSON
values (kv_store entries, a research offer's `created_at`) are written with
`to_api` and read with `from_db`; the few naive ones left from before Oct 27
2026 (decided research offers) fail to parse, and their readers treat that as
no value.

- [utils/clock.py](../../src/utils/clock.py) gives aware time: `utc_now()`, `app_tz()`,
  `local_today()` and `to_local(dt)` (an instant as `APP_TIMEZONE` wall time, for
  display and prompts). It also gives the household's day boundaries in
  `APP_TIMEZONE`, returned as UTC instants: `local_date_start(day)`,
  `local_day_start(dt)`, `local_month_bounds(year, month)` (`[start, end)`) and
  `planner_cutoff(now)` (the most recent local 04:00).
  `to_api(dt)` serializes a value as fixed-width
  `YYYY-MM-DDTHH:MM:SS.ffffff+00:00`. Boundaries are built from a calendar date
  and resolved by zoneinfo, never with `replace(hour=...)` on a UTC value, so
  DST days come out 23 h and 25 h long. Tests move time through `clock._now`,
  not by patching `time.time`.
- [db/models/timestamps.py](../../src/db/models/timestamps.py) reads and writes stored
  values (`from_db_or_none` / `to_db_or_none` for nullable columns).
  `from_db(s)` reads `Z` and offset values and returns aware UTC; a naive
  value raises `ValueError`. `to_db(dt)` writes the stored format (it rejects a
  naive datetime). `normalize_cursor(ts)` puts a pagination cursor's timestamp
  into the stored format before it is compared as a string. Message cursors
  carry `to_api` timestamps (`+00:00`), so a client must URL-encode them
  (`URLSearchParams` does); the query schema rejects a cursor whose timestamp
  does not parse.
- The SQL function `app_local_date(ts)` returns a stored value's
  `APP_TIMEZONE` date (`YYYY-MM-DD`), for day buckets in queries (NULL for
  NULL or a value that does not parse). It is deterministic, so it can be used
  in an expression index. It is registered on every pooled connection through
  `ConnectionPool(on_connect=...)`. It is not registered on yoyo's migration
  connection: a migration that needs it must register it itself.

Settings: `APP_TIMEZONE` (default `Europe/Prague`) draws the day boundaries;
it is validated as an IANA name at startup.

---

## Database Indexes

The following indexes are defined to optimize common query patterns:

### Conversations Table

- `idx_conversations_user_id` - For filtering by user
- `idx_conversations_user_id_updated_at` - Composite index for the conversation listings (filter + sort)
- `idx_conversations_user_archived` - Composite index for archive filtering `(user_id, archived)`
- `idx_conversations_user_deleted` - Composite index for trash filtering `(user_id, deleted_at)`

### Messages Table

- `idx_messages_conversation_id` - For filtering by conversation
- `idx_messages_conversation_id_created_at` - Composite index for `get_messages()` (filter + sort)

### Artifacts Tables

- `idx_artifacts_conversation` - `count_conversation_artifacts()` and the conversation-delete trigger
- `idx_artifact_versions_message` - The message-delete trigger (`created_by_message_id`)

Foreign keys are not enforced, so [artifact](../features/artifacts.md) cleanup is by
SQLite triggers in [0065_add_artifacts.py](../../migrations/0065_add_artifacts.py):
`artifact_versions_message_delete`, `artifacts_version_delete` (recomputes
`latest_version`, drops an artifact with no versions) and `artifacts_conversation_delete`.

### Message Costs Table

- `idx_message_costs_message_id` - For cost lookups by message
- `idx_message_costs_conversation_id` - For conversation cost totals
- `idx_message_costs_user_id` - For user cost queries
- `idx_message_costs_created_at` - For date-based queries

---

## Slow Query Logging

In development/debug mode, the database tracks query execution time and logs warnings for slow queries.

### Configuration

- `SLOW_QUERY_THRESHOLD_MS`: Threshold in milliseconds (default: 100)
- Enabled when `LOG_LEVEL=DEBUG` or `FLASK_ENV=development`

### Log Output

```json
{
  "level": "WARNING",
  "message": "Slow query detected",
  "query_snippet": "SELECT * FROM conversations WHERE user_id = ? ORDER BY...",
  "params_snippet": "('user-123-abc',)",
  "elapsed_ms": 150.5,
  "threshold_ms": 100
}
```

### Security Considerations

- Query text is truncated to 200 characters
- Parameters are truncated to 100 characters (to avoid logging large base64 file data)

### Implementation

The query timing logic is centralized in [db_helpers.py](../../src/utils/db_helpers.py):
- `execute_with_timing()` - Executes queries with optional timing and logging
- `init_query_logging()` - Returns configuration tuple `(should_log, threshold_ms)`

Both [models/base.py](../../src/db/models/base.py) and [blob_store.py](../../src/db/blob_store.py) delegate to these shared helpers.
The blob store uses `log_prefix="Blob "` to distinguish its logs from main database logs.

---

## Query Plans (Dec 2026)

[test_query_plans.py](../../tests/integration/test_query_plans.py) runs `EXPLAIN QUERY PLAN`
on the queries every page load or sync makes and fails when one scans a whole table or
sorts without its index. A new hot query, or an index change, joins it.

- **Whole-table lists come from one query**, not one per row: the chat list reads each
  chat's last message with `get_last_messages()` rather than a query per chat.
- **A blob prefix is a key range** (`key >= prefix AND key < next`), not `LIKE 'prefix%'`:
  SQLite's `LIKE` ignores case, so it can't use the key's index and scans every blob.

## Database Connectivity Check

At startup, the application verifies database connectivity before starting the Flask app.

### Checks Performed

1. Parent directory exists
2. Parent directory is writable
3. Database file is readable/writable (if exists)
4. Can connect and execute `SELECT 1`

### Error Handling

- **Missing directory**: Clear message about missing directory
- **Permission errors**: Guidance on file/directory permissions
- **Database locked**: Indicates another process is using it
- **Disk I/O errors**: Suggests checking disk health

### Migration lock

Only the web app applies migrations: `create_app()` calls `db.migrate()` (`Database._init_db`),
and harnesses that build a fresh database construct `Database(path)` (the default,
`apply_migrations=True`). The process-wide `db` is built with `apply_migrations=False`, and
timers and scripts start with `skip_if_migrations_pending(job)`, which logs and skips the run
while the schema is behind the code (see [deployment.md](../deployment.md#deploying-and-rolling-back)).
A worker waits up to `MIGRATION_LOCK_TIMEOUT_SECONDS` (default 300) for another one's
migration. `_init_db` takes yoyo's migration lock (a `yoyo_lock` row) **only when a
migration is pending**, and re-checks under the lock. Before Oct 13 2026 it locked on every
start: a scheduler run that died while SQLite was busy left the row behind, and the next
deploy's workers crash-looped on `LockTimeout`. If that ever recurs (`yoyo_lock` holds a pid
that no longer runs, and `_yoyo_migration` has the newest migration), clear it with
`.venv/bin/yoyo break-lock --batch --database sqlite:///chatbot.db` and restart the service.

Migrations run while the old workers and the timers may still write.
[migration_backend.py](../../src/db/models/migration_backend.py) takes SQLite's write lock at
the start of every transaction (`BEGIN IMMEDIATE`), so a migration waits for another writer.
With yoyo's plain `BEGIN`, a write that landed between its read and its own write failed it at
once. On Dec 24 2026 that hit the record of a migration whose changes were already committed:
every restart ran it again, failed on `index already exists`, and the app was down for 10
minutes. A process killed at that point can still do the same, so write steps that can run
twice where SQLite allows it (`IF NOT EXISTS`, `IF EXISTS`).

### Key Files

- [models/helpers.py](../../src/db/models/helpers.py) - `check_database_connectivity()`
- [app.py](../../src/app.py) - Startup connectivity check in `main()`
- [config.py](../../src/config.py) - `SLOW_QUERY_THRESHOLD_MS` setting

---

## Database Vacuum

SQLite databases can accumulate unused space over time as data is deleted. The VACUUM command reclaims this space and optimizes the database file.

### Automatic Vacuum (systemd timer)

- Runs weekly on Sunday at 3:00 AM (with up to 1 hour random delay)
- Vacuums both `chatbot.db` (main database) and `files.db` (blob storage)
- Automatically enabled when running `make deploy`
- Check timer status: `systemctl --user list-timers`
- View vacuum logs: `journalctl --user -u moneypenny-vacuum`

### Manual Vacuum

```bash
make vacuum  # Run vacuum immediately
```

### What VACUUM Does

- Rebuilds the database file, reclaiming space from deleted rows
- Defragments the database for better read performance
- Requires exclusive access (no concurrent writes during vacuum)

### Key Files

- [vacuum_databases.py](../../scripts/vacuum_databases.py) - Python script that runs VACUUM on both databases
- [moneypenny-vacuum.service](../../systemd/moneypenny-vacuum.service) - Systemd service (oneshot)
- [moneypenny-vacuum.timer](../../systemd/moneypenny-vacuum.timer) - Systemd timer (weekly)

---

## Database Backup

Daily automated backups create timestamped snapshots of both SQLite databases, keeping the copies from the last 24 hours, at most 3 per database (every deploy that brings a migration takes one too; the newest copy always stays). Older copies live in the production host's daily full-disk images, which pick up each night's consistent copy, so a longer local history only duplicates them.

### Automatic Backup (systemd timer)

- Runs daily at 2:00 AM (with up to 30 min random delay)
- Backs up both `chatbot.db` (main database) and `files.db` (blob storage)
- Uses SQLite's online backup API for consistent snapshots even while the database is in use
- Compresses the chatbot.db copy with zstd (stdlib `compression.zstd`, level 3; files.db stays plain since Nov 17 2026 - mostly images, it compressed to 0.97), checks that it decompresses to the same bytes, then removes the plain copy; if compression fails the plain copy is kept and an error logged. The `Backup compressed` log line carries `plain_size_bytes`, `compressed_size_bytes` and `ratio`
- Automatically enabled when running `make deploy`
- Check timer status: `systemctl --user list-timers`
- View backup logs: `journalctl --user -u moneypenny-backup`

### Manual Backup

```bash
make backup       # Create backup immediately
make backup-list  # List existing backups with sizes and ages
```

### Backup Location

Backups are stored in `backups/{database_name}/` directories alongside the databases:
- `backups/chatbot.db/chatbot-20240101-120000.db.zst`
- `backups/files.db/files-20240101-120000.db` (plain: images and PDFs barely compress)

Plain `chatbot-*.db` copies from before Nov 2026 (or from a failed compression) are listed and cleaned up the same way.

### Restoring

```bash
.venv/bin/python scripts/backup_databases.py --decompress backups/chatbot.db/chatbot-<timestamp>.db.zst
```

writes `chatbot-<timestamp>.db` next to it and runs `PRAGMA integrity_check` (it refuses to overwrite an existing file, and removes its output if the backup is corrupt). Copy that file over the database with the service stopped. The `zstd -d` command does the same where it is installed.

### Retention

- Default: the last 24 hours on the clock (`--retention DAYS` changes the window), and at most `MAX_BACKUPS_PER_DATABASE` (3) copies per database
- The newest copy always stays, even past the window, so failed nights never leave a database without one
- Before Nov 10 2026 the age was counted in whole days and nothing capped the count: deploy backups piled up to 15 copies per database (~10 GB)
- Old backups are automatically cleaned up after each backup run

### Key Files

- [backup_databases.py](../../scripts/backup_databases.py) - Python script for backup and cleanup
- [moneypenny-backup.service](../../systemd/moneypenny-backup.service) - Systemd service (oneshot)
- [moneypenny-backup.timer](../../systemd/moneypenny-backup.timer) - Systemd timer (daily)

### Testing

- Unit tests: [test_backup.py](../../tests/unit/test_backup.py)

---

## Database Best Practices

When adding or modifying database code, follow these guidelines:

### Avoiding N+1 Queries

- Never query inside a loop - fetch all needed data in a single query
- Use JOINs or subqueries when you need related data
- If you need to load a list of items with counts/aggregates, use a single query with GROUP BY

```python
# BAD - N+1 pattern (1 query + N queries)
conversations = db.list_program_conversations("sports", user_id)
for conv in conversations:
    count = db.get_message_count(conv.id)  # N queries!

# GOOD - Single query with JOIN or subquery
conversations = db.list_conversations_with_message_count(user_id)  # 1 query
```

### When to Add Indexes

- Add indexes on columns used in WHERE clauses (e.g., `user_id`, `conversation_id`)
- Add composite indexes for queries that filter AND sort (e.g., `(user_id, updated_at DESC)`)
- Primary keys and UNIQUE constraints already have indexes
- Don't over-index - each index slows down INSERT/UPDATE operations

### Index Naming Convention

```sql
-- Single column: idx_{table}_{column}
CREATE INDEX idx_conversations_user_id ON conversations(user_id)

-- Composite: idx_{table}_{col1}_{col2}
CREATE INDEX idx_conversations_user_id_updated_at ON conversations(user_id, updated_at DESC)
```

### Query Patterns in This Codebase

- All queries go through `_execute_with_timing()` for automatic slow query detection
- Use parameterized queries (`?` placeholders) - never string concatenation for VALUES
- **Dynamic column names**: If you must build SQL with dynamic column names (e.g., for UPDATE statements), use a whitelist. See `_CONVERSATION_UPDATE_COLUMNS` in [models/conversation.py](../../src/db/models/conversation.py) for the pattern
- Keep queries in [models/](../../src/db/models/) - don't write SQL in routes
- Return dataclasses (`User`, `Conversation`, `Message`) from database methods

### Migration Guidelines

- Create new migration files in `migrations/` directory (numbered sequentially)
- Use `IF NOT EXISTS` / `IF EXISTS` for safe rollbacks
- Follow pattern from existing migrations (see [0005_add_cost_tracking.py](../../migrations/0005_add_cost_tracking.py))
- Test migrations on a copy of production data before deploying

## See Also

- [File Handling](../features/file-handling.md) - File storage and thumbnails
- [Cost Tracking](../features/cost-tracking.md) - Message costs table
- [Search](../features/search.md) - FTS5 search index
- [Artifacts](../features/artifacts.md) - Artifact tables and cleanup triggers
- [Logging](../logging.md) - Structured logging with request IDs
