# Production Operations

The first install, zero-downtime updates, scheduled maintenance jobs, reverse
proxy configuration, and log management for a systemd-based deployment.

## First Install (systemd user service)

Production runs gunicorn under a systemd **user** service
([systemd/moneypenny.service](../systemd/moneypenny.service)):

```bash
# In .env
FLASK_ENV=production

make setup      # dependencies, including gunicorn
make deploy     # install the service and timers, start it

# Keep the user's services running after logout (SSH disconnects)
sudo loginctl enable-linger $USER

journalctl --user -u moneypenny -f
```

On start the service builds the frontend (`npm ci && npm run build`) only when
`static/assets` is empty - a normal update builds before reloading (below).

## Zero-Downtime Updates

| Command | Use when | Downtime |
|---------|----------|----------|
| `make reload` | Python code changes only | None |
| `make update` | Anything: pulls main, installs dependencies, backs up the databases, rebuilds the frontend, reloads, and waits for the new workers to pass the health gate | None |
| `make deploy` | First deployment or systemd unit changes | Brief (~5s) |

`reload` sends `SIGHUP` to gunicorn, which starts new workers and lets the old
ones finish their requests before they exit - no connection is dropped. An
`.env` change is the exception: it needs a full restart (next section).

## Python Interpreter (uv-managed, no apt)

Prod Python is a project-managed standalone CPython installed via
[uv](https://docs.astral.sh/uv/) — no root, no custom apt repos, pinned by
`.python-version` in the repo root:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh   # one-time, user-local
~/.local/bin/uv python install 3.14
~/.local/bin/uv venv .venv --seed --python 3.14   # --seed keeps pip (Makefile uses it)
.venv/bin/pip install -r requirements.txt
systemctl --user restart moneypenny
```

Python dependencies are **locked**: `requirements.txt` pins every runtime
package (generated from the ranges in `requirements.in` by `make lock`, Oct
2026), so `make update`'s `pip install -r requirements.txt` installs exactly
what CI tested. Development and test tools live in `requirements-dev.txt`
(from `requirements-dev.in`, constrained to the runtime pins): the laptop and
CI install both, production only the runtime lock. Before the lock, the ranges re-resolved on every install and the
host, CI and laptop drifted apart.

Upgrading Python later = the same steps with a new version (keep the old
venv as `.venv-<ver>-bak` until the new one proves healthy). The systemd
unit references `.venv/bin/gunicorn`, so no unit changes are needed.
Migrated Aug 24 2026 (3.13.5 system Python → uv CPython 3.14.2, aligning
with `requires-python >= 3.14`).

## .env Changes Require a Full Restart (Not Reload)

The systemd unit loads `.env` via `EnvironmentFile=`, which is read only at
service **start**. `systemctl --user reload` (what `make update` uses) sends
HUP - gunicorn re-forks workers but the master's environment stays frozen,
and `load_dotenv()` does not override variables systemd already set. So
`.env` edits silently do nothing until:

```bash
systemctl --user restart moneypenny
```

(Aug 2026 incident: ALLOWED_FILE_TYPES additions were invisible through
several deploys; uploads kept failing with the stale allow-list until a
restart. Verify what the live process actually sees with:
`cat /proc/$(systemctl --user show moneypenny -p MainPID --value)/environ | tr '\0' '\n' | grep VAR_NAME`.)

## Deploying and Rolling Back

Releases go through `scripts/ship.py` ([releasing.md](releasing.md)), which
runs `make update SHA=<full sha>` on the production host. With `SHA`, exactly
that commit is deployed, even when `main` has moved on; a commit that isn't on
`origin/main` or is older than the running one is refused. Without it,
the newest `main` is.

What `make update` does (S11 in [conventions.md](conventions.md)):

1. Takes a lock (`flock .deploy.lock`): a second deploy while one runs fails
   at once. A quick double deploy once stranded a half-applied migration and
   crash-looped the app (Aug 22 2026).
2. Records the rollback target and fetches `main`. `.deploy/healthy-sha` is
   the commit that last passed the health gate (after a deploy or a
   rollback); `.deploy/previous-sha`, the commit `make rollback` returns to,
   moves to the running commit only when that is the healthy one. A deploy
   that failed its gate - even twice in a row - never becomes the rollback
   target (Dec 18 2026; before, every attempt overwrote it).
3. Backs up both databases (`scripts/backup_databases.py`) when the fetched
   commit brings new migrations - **before** any new code reaches the checkout.
   Timers run from the same checkout, and migrations can't be undone by a
   rollback. A failed backup stops the deploy before anything changes.
   Then rehearses them: the new commit's code, unpacked beside the checkout,
   migrates a copy of the live database (`_rehearse`,
   `scripts/rehearse_migrations.py`; the files store it sees is an empty one).
   A failure stops the deploy with the old version still running. Added after
   the Dec 24 2026 outage. It runs with the packages already installed, so a
   new package the database code imports must ship before the migration, and it
   can't show what a busy database does
   ([Migration lock](architecture/database.md#migration-lock)).
4. Fast-forwards to the fetched commit (not a fresh pull, so nothing newer
   arrives without a backup), then installs `requirements.txt` (runtime only)
   and the matching Chromium.
5. Builds into `static/assets.new` and copies it over `static/assets` without
   deleting anything, reloads, and waits for the new workers to pass the
   health gate (`scripts/deploy_health_gate.py`, polling `/api/ready`, which
   also fails while something holds the database's write lock). Only then are the chunks
   that just the previous build used removed.

**Only the web app applies migrations** (`create_app` calls `db.migrate()`
when a new worker starts). The process-wide `db` is opened with
`apply_migrations=False`, so the timers and scripts never do: while migrations
are pending (between the deploy's fast-forward and the new workers' start)
each one logs `Migrations pending, skipping` and exits 0, and runs normally on
its next tick. Before Oct 26 2026 the per-minute agent-scheduler timer could
apply a new migration with the freshly pulled code, before the backup existed.
The first new worker migrates while the others wait for yoyo's lock for up to
`MIGRATION_LOCK_TIMEOUT_SECONDS` (default 300; yoyo's own 10 s failed their
boot on a long migration). The health gate waits 120 s, so a migration that
takes longer needs a larger `--timeout` too.

`make rollback` returns the code to the commit in `.deploy/previous-sha` (the
last healthy release before the current one)
(detached HEAD; the next `make update` goes back to `main`), rebuilds and
reloads under the same lock. It does not touch the databases. When the bad
deploy ran migrations, stop the service, restore both databases from the
backup taken just before it (`make backup-list`; decompress
`backups/chatbot.db/chatbot-<timestamp>.db.zst` with
`scripts/backup_databases.py --decompress <file>`, then copy the resulting `.db`
and the plain `backups/files.db/files-<timestamp>.db` over `chatbot.db` and
`files.db`), then roll back and start it again.

### Pages Loaded Before a Deploy

A page loaded before a deploy (an installed PWA resumed from the background, a
tab left open) references the previous build's hashed chunks. Since Oct 25
2026 those survive until the new workers are healthy, but a page that stays
open across a deploy still loses them afterwards, and its first lazy import
(PDF viewer, settings, agent editor) 404s. Vite reports that as a
`vite:preloadError` event; [web/src/core/stale-chunks.ts](../web/src/core/stale-chunks.ts)
reloads the page once (the composer draft is persisted), and a second failure
within `STALE_CHUNK_RELOAD_GUARD_MS` surfaces the error instead of looping.
A chunk whose loader handles its own failure (KaTeX, Nov 30 2026) is loaded
through `markOptionalChunkLoad` in
[web/src/utils/optional-chunks.ts](../web/src/utils/optional-chunks.ts); while
one is in flight a `vite:preloadError` is logged, not reloaded, so a page
mid-reply does not jump.
(Oct 14 2026: PDF attachments did nothing on click after the previous
evening's deploy.)

## Profiling Worker Memory

Check a worker's memory with `grep -E '^(Pss|SwapPss):' /proc/<pid>/smaps_rollup`
and add the two (PSS counts pages shared with the master once, unlike RSS; the
host swaps, and Pss alone hid most of a 424 MB worker on Oct 14 2026). To find what a growing worker
accumulates, trace it with tracemalloc (`src/utils/memory_profile.py`):

1. Set `MEMORY_PROFILE_ENABLED=true` in `.env` and **restart** (see above).
   Each worker traces from its start; expect it to be slower and larger while
   on.
2. Soon after the restart, and again after hours of real use, dump a snapshot
   of the same worker: `kill -USR2 <worker pid>` (a worker, not the master -
   the master ignores the profiler). Snapshots land in `MEMORY_PROFILE_DIR`
   as `<pid>-<timestamp>.tracemalloc`; each dump logs a `Memory snapshot
   written` line with `traced_bytes` and `pss_bytes`.
3. Diff them: `.venv/bin/python scripts/memory_profile_diff.py OLD NEW`
   (`--group-by traceback` shows the call chain).
4. Compare the two log lines first: if `pss_bytes` grew much more than
   `traced_bytes`, the growth is outside the Python allocator (C extensions,
   fragmentation) and the diff will not explain it.
5. Turn the flag off and restart when done.

Snapshots are pickles - loading one runs its code - so the directory is
`0700` and files `0600`. Only diff snapshots this service wrote.

Workers are recycled after `GUNICORN_MAX_REQUESTS` requests (about every
6-7 hours of normal polling traffic), so both snapshots must come from the
same pid - check it is still alive before the second dump.

**Inspecting a live worker without a restart** (Python 3.14): write a script
that writes its findings to a file, then
`.venv/bin/python -c 'import sys; sys.remote_exec(<pid>, "<script>")'`. It
runs in the worker's main thread at its next safe point. `sys._debugmallocstats()`
(it prints to fd 2 - redirect that into the file) shows CPython's arenas
against the bytes in live blocks, and `gc.get_objects()` gives counts by
type. The unit has `PrivateTmp=yes`, so the script and its output go in the
home directory, not `/tmp`. Pick workers with
`pgrep -P $(pgrep -o -f "bin/gunicorn --bind")`; a plain `pgrep -f` also
matches the shell running the command. Print type names and counts only -
the heap holds conversation text. (Oct 14 2026: this found parsed web pages
left as cyclic garbage - see `src/agent/tools/html_soup.py`.)

**glibc keeps freed memory.** Large short-lived buffers (page HTML, LLM
payloads, TLS/gRPC buffers) are freed back to glibc, not to the OS, and its
fragmented heap only shrinks from the top - so PSS sits at the worker's
high-water mark. Each worker therefore calls `malloc_trim(0)` every
`MALLOC_TRIM_INTERVAL_SECONDS` (`src/utils/malloc_trim.py`). To tell retained
garbage from live data, compare `mallinfo2()` in-use against free bytes
(ctypes) before and after one `malloc_trim(0)`: Oct 15 2026, two 13h workers
went from 296/387 MB to 246/299 MB with only 2-3 MB of large strings live.

**Lazy one-time loads count too.** Live Python objects that grow but are not
garbage are often a library loading data on first use: compare
`sorted(sys.modules)` from the worker (via `remote_exec`) with a fresh
`create_app()`, then measure the extra imports with tracemalloc locally. Oct 15
2026: htmldate's prose date search loaded dateparser's ~200 languages (~30 MB
per worker); `page_date.py` now reads dates from markup only.

**Cyclic garbage can hold native memory.** Busy workers almost never run a
full collection on their own (`gc.get_stats()` shows the gen-2 count), so a
cycle that owns a C buffer keeps it for hours. To see what the garbage is,
collect with `gc.set_debug(gc.DEBUG_SAVEALL)` and count `gc.garbage` by type,
an hour or more after the last full collection. Oct 16 2026: httpx clients
(made per page fetch and per search call) each held an SSLContext with its own
CA bundle (~0.8 MB); they now share one (`src/utils/tls.py`) - pass
`verify=shared_ssl_context()` to any new short-lived httpx client.
The same holds for Gemini: a `ChatGoogleGenerativeAI` or `genai.Client` built
per call kept ~0.8 MB each (three CA-bundle loads). Side calls use
`chat_model(...)` and `shared_genai_client()` from `src/agent/gemini_clients.py`;
the agent graph caches its own model with the compiled graph.

## Database Vacuum

A weekly systemd timer is automatically configured to run VACUUM on both SQLite databases (main database and blob storage). This reclaims disk space from deleted records and optimizes database performance.

```bash
# Check timer status
systemctl --user list-timers

# View vacuum logs
journalctl --user -u moneypenny-vacuum

# Run vacuum manually
make vacuum
```

## Currency Rate Updates

A daily systemd timer updates currency exchange rates from a free API (no API key required). Rates are stored in the database and used for cost display without requiring an app restart.

```bash
# View currency update logs
journalctl --user -u moneypenny-currency

# Run update manually
make update-currency
```

## Database Backup

A daily systemd timer creates timestamped snapshots of both SQLite databases (main database and blob storage), keeping the copies from the last 24 hours, at most 3 per database (every deploy that brings a migration takes one too; the newest copy always stays). Older copies live in the production host's daily full-disk images, which pick up each night's consistent copy, so a longer local history only duplicates them. Backups use SQLite's online backup API for consistent snapshots even while the database is in use.

```bash
# Check timer status
systemctl --user list-timers

# View backup logs
journalctl --user -u moneypenny-backup

# Create backup manually
make backup

# List existing backups
make backup-list
```

Backups are stored zstd-compressed in `backups/{database_name}/` directories alongside the databases, named with a timestamp: `chatbot-20240101-120000.db.zst` (files.db copies stay plain `.db`). To restore one, `.venv/bin/python scripts/backup_databases.py --decompress <file>` writes the `.db` next to it and runs an integrity check ([Database backup](architecture/database.md#restoring)).

## Memory Defragmentation

A nightly systemd timer consolidates and cleans up user memories using an LLM: it merges
related memories, removes duplicates, drops stale entries, and purges soft-deleted memories
whose recovery window has passed.

The job is deliberately conservative. It asks the model for a schema-validated plan rather
than parsing prose, it refuses a plan that would leave the user with *more* memories than it
started with, it skips memories marked protected, and its deletes are soft - so a bad run is
recoverable until the retention window expires.

```bash
# View defrag logs
journalctl --user -u moneypenny-memory-defrag

# Run defragmentation manually
make defrag-memories

# Preview changes without applying (dry run)
.venv/bin/python scripts/defragment_memories.py --dry-run
```

(`make defrag-memories -- --dry-run` drops the flag and runs for real.)

Only users with `MEMORY_DEFRAG_THRESHOLD` memories or more are processed (default: 30).

## Reverse Proxy (nginx)

**Do not add security headers in nginx that the app already sets.** The Flask
app sends `Permissions-Policy`, CSP, and the other security headers itself
(`src/app.py`). If nginx *also* adds a `Permissions-Policy` header (common in
site hardening templates), browsers receive both and apply the **intersection**
of the policies - a template default of `geolocation=()` silently kills the
app's device-location feature in every browser, with only a console
"permissions policy" violation as the clue. This happened in production
(Aug 2026): the app's `geolocation=(self)` was intersected away by an nginx
`add_header Permissions-Policy "geolocation=(), ..."` line. If a shared
hardening template must stay, carve out this vhost: geolocation and microphone
need `(self)` (device location and voice input).

If running behind nginx, ensure timeouts and compression are configured:

```nginx
location / {
    proxy_pass http://127.0.0.1:8000;

    # Standard proxy headers
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # Timeouts - must match or exceed GUNICORN_TIMEOUT_SECONDS
    proxy_connect_timeout 60s;
    proxy_send_timeout 300s;    # Match GUNICORN_TIMEOUT_SECONDS
    proxy_read_timeout 300s;    # Match GUNICORN_TIMEOUT_SECONDS

    # Disable buffering for streaming responses
    proxy_buffering off;

    # Gzip compression (add to http or server block)
    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_types text/plain text/css text/javascript application/javascript application/json application/xml text/xml;
    gzip_comp_level 6;
}
```

**Note on gzip**: The gzip directives can also be placed in the `http` or `server` block to apply globally. The `gzip_vary on` directive ensures proper caching behavior with CDNs. Compression is skipped for already-compressed formats (images, PDFs) and responses smaller than `gzip_min_length`.

The app uses SSE keepalive heartbeats (configurable via `SSE_KEEPALIVE_INTERVAL_SECONDS`) to prevent proxy timeouts during LLM "thinking" phases. For very long operations, increase both `GUNICORN_TIMEOUT_SECONDS` and nginx timeouts.

## Log Rotation and Disk Space

The systemd service file includes log rate limiting to prevent disk space issues, especially when using `LOG_LEVEL=DEBUG`. The default settings allow ~333 log messages per second.

**Service-level limits** (configured in `moneypenny.service`):
- `LogRateLimitIntervalSec=30`: Time window for rate limiting
- `LogRateLimitBurst=10000`: Maximum messages per interval

**Global journald limits** (optional, requires root):

To configure system-wide journald limits, create or edit `/etc/systemd/journald.conf.d/moneypenny.conf`:

```ini
[Journal]
# Maximum disk space for journal (default: 10% of filesystem)
SystemMaxUse=1G

# Maximum disk space for persistent journal
SystemKeepFree=500M

# Maximum age of journal entries (older entries are deleted)
MaxRetentionSec=7day

# Maximum number of journal files to keep
MaxFiles=10
```

`SystemMaxUse` is shared by every account on the host, and journald deletes the oldest files first, whoever wrote them. A 500M cap on a host where another account logs heavily kept only ~2 days of Moneypenny's logs (it writes ~25 MB a day), too little for the multi-week log reviews. Size the cap for the whole host.

After modifying journald configuration:
```bash
sudo systemctl restart systemd-journald
```

**Viewing log sizes:**
```bash
# Check journal disk usage
journalctl --user --disk-usage

# Check service-specific log size
journalctl --user -u moneypenny --disk-usage

# Clean old logs (keeps last 7 days)
journalctl --user --vacuum-time=7d
```

**Monitoring log volume:**
When running with `LOG_LEVEL=DEBUG`, monitor disk usage regularly:
```bash
# Watch journal size
watch -n 60 'journalctl --user --disk-usage'
```
