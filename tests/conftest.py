"""Shared pytest fixtures for Moneypenny tests."""

import hashlib
import os
import shutil
import tempfile
import threading
import time
from collections.abc import Callable, Generator
from contextlib import ExitStack
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest
from flask import Flask
from flask.testing import FlaskClient

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User

# Set test environment variables before importing app modules
os.environ["FLASK_ENV"] = "testing"
os.environ["GEMINI_API_KEY"] = "test-api-key"
os.environ["GOOGLE_CLIENT_ID"] = "test-client-id"
os.environ["JWT_SECRET_KEY"] = "test-secret-key-for-testing-only"
os.environ["ALLOWED_EMAILS"] = "test@example.com,allowed@example.com,other@example.com"
# The db.add_message embedding hook must never call the live embedding API
# from tests; hook tests opt back in via monkeypatch on Config.
os.environ["EMBEDDINGS_ENABLED"] = "false"
# The post-answer grounding check must never call the live API from tests;
# its own tests opt back in via monkeypatch on Config.
os.environ["GROUNDING_CHECK_ENABLED"] = "false"
# No live freshness-gate calls (src/agent/freshness.py); tests enable it explicitly
os.environ["FRESHNESS_GATE_ENABLED"] = "false"
# Off at its default, whatever the developer's .env says (on in production);
# facts tests opt in via monkeypatch on Config
os.environ["CONVERSATION_FACTS_ENABLED"] = "false"
# No live background memory review passes; its tests opt in via Config
os.environ["MEMORY_REVIEW_ENABLED"] = "false"
# Per-process counters: a shared sqlite:// file would leak hits between tests
# and xdist workers; the SQLite storage has its own tests
os.environ["RATE_LIMIT_STORAGE_URI"] = "memory://"
# Metered search providers must never be billed from tests (src/config.py
# loads the real .env); evals blank the same keys (evals/run.py)
for _key in ("BRAVE_SEARCH_API_KEY", "TAVILY_API_KEY", "EXA_API_KEY", "LINKUP_API_KEY"):
    os.environ[_key] = ""
# Nor the OpenAI provider (a local .env may hold Foundry credentials): tests
# that need it patch fake ones on Config
for _key in ("FOUNDRY_ENDPOINT", "FOUNDRY_API_KEY"):
    os.environ[_key] = ""
# The household's zone, whatever this machine's /etc/localtime (UTC on CI);
# the suite also runs under other TZ values to prove nothing reads the
# process timezone (make test-tz)
os.environ["APP_TIMEZONE"] = "Europe/Prague"
# The process-wide db and blob store open these: a scratch pair per test
# process, never the developer's chatbot.db. Code under test that reaches the
# global db without use_database() then fails here as it does on CI (a fresh
# checkout has no migrated chatbot.db) instead of writing to the real one
_SCRATCH_DIR = tempfile.mkdtemp(prefix="moneypenny-tests-")
os.environ["DATABASE_PATH"] = os.path.join(_SCRATCH_DIR, "global.db")
os.environ["BLOB_STORAGE_PATH"] = os.path.join(_SCRATCH_DIR, "global-files.db")


# -----------------------------------------------------------------------------
# Leaked background-thread guard
# -----------------------------------------------------------------------------

# A deep-research run started by a test and never drained keeps running after
# the test, and through the global `db` handle it then opens the NEXT test's
# fresh database (CI "database is locked" flake, Oct 2026 - also fixed at the
# source: Database init now sets WAL). Wait for such threads to end before the
# next test starts, and fail a test whose pipeline will not stop at all.
_LEAKY_THREAD_PREFIX = "deep-research"
_LEAKED_THREAD_WAIT_SECONDS = 5.0

# How long teardown waits for the write lock (see _fail_if_write_lock_held)
_WRITE_LOCK_WAIT_SECONDS = 5.0


@pytest.fixture(autouse=True)
def no_leaked_deep_research_threads() -> Generator[None]:
    """Let a test's deep-research threads finish before the next test runs."""
    yield
    deadline = time.monotonic() + _LEAKED_THREAD_WAIT_SECONDS
    for thread in threading.enumerate():
        if thread.name.startswith(_LEAKY_THREAD_PREFIX):
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
    leaked = [
        t.name
        for t in threading.enumerate()
        if t.name.startswith(_LEAKY_THREAD_PREFIX) and t.is_alive()
    ]
    if leaked:
        pytest.fail(f"test left deep-research threads running: {leaked}", pytrace=False)


@pytest.fixture(autouse=True)
def fresh_gemini_clients() -> Generator[None]:
    """Each test builds its own Gemini clients: a model cached by an earlier
    test (possibly a patched mock) must not answer for this one."""
    from src.agent import gemini_clients

    gemini_clients.clear_cached_clients()
    yield
    gemini_clients.clear_cached_clients()


@pytest.fixture(autouse=True)
def reset_turn_contextvars() -> Generator[None]:
    """Clear the turn contextvars a test leaves set on the main thread.

    Production runs a turn's producer (which calls TurnContext.apply()) on a
    fresh thread whose context dies with it; tests that call it directly
    leave e.g. the request id set, so a later test's web_search counted as
    a repeat search and escalated to research - depending on which tests
    shared an xdist worker.
    """
    yield
    from src.agent.tool_results import set_current_request_id
    from src.agent.tools import (
        set_conversation_context,
        set_current_message_files,
        set_location_context,
    )

    set_current_request_id(None)
    set_current_message_files(None)
    set_conversation_context(None, None)
    set_location_context(None)


@pytest.fixture(autouse=True)
def close_pooled_sandbox_sessions() -> Generator[None]:
    """Remove a test's pooled sandbox containers when it ends, not at exit.

    The pool otherwise closes them only via atexit, which a killed run skips -
    leaving idle containers behind (the pool start also reaps such orphans).
    """
    yield
    from src.agent.tools import sandbox_sessions

    pool = sandbox_sessions._pool.peek()
    if pool is not None:
        pool.close_all()


# The chat turn's background threads (src/api/helpers/chat_streaming.py)
_TURN_THREAD_NAMES = ("chat-stream", "chat-save")


@pytest.fixture
def join_turn_threads() -> Callable[[], None]:
    """A function that waits for the chat turn's stream and save threads to
    finish: after it returns, the reply is saved. Fails if they outlive the
    timeout."""

    def join(timeout_s: float = 10.0) -> None:
        deadline = time.monotonic() + timeout_s
        threads = [t for t in threading.enumerate() if t.name in _TURN_THREAD_NAMES]
        for thread in threads:
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
        alive = [t.name for t in threads if t.is_alive()]
        assert not alive, f"chat turn threads still running after {timeout_s}s: {alive}"

    return join


@pytest.fixture(autouse=True)
def strictly_increasing_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """utc_now never repeats (tests/fake_clock.py): rows written back to back
    get distinct, ordered timestamps without a test sleeping between them. A
    test that needs a fixed time patches ``src.utils.clock._now`` itself."""
    from src.utils import clock
    from tests.fake_clock import strictly_increasing_now

    monkeypatch.setattr(clock, "_now", strictly_increasing_now())


# -----------------------------------------------------------------------------
# Global cleanup fixture
# -----------------------------------------------------------------------------


@pytest.fixture(scope="session", autouse=True)
def migrated_global_database() -> None:
    """Give the process-wide db (the scratch DATABASE_PATH above) its schema
    once per test process. Code under test that reaches it then behaves the
    same in every worker and order - on CI it had a schema only once some
    test happened to build the app, so early tests failed with "no such
    table" (Oct 2026). Tests that need their own data use test_database and
    use_database()."""
    from src.db.models import db

    db.migrate()


@pytest.fixture(scope="session", autouse=True)
def cleanup_global_connections() -> Generator[None]:
    """Clean up global database connections after all tests complete.

    The global `db` instance in src.db.models and `_blob_store` in src.db.blob_store
    create connection pools at import time. This fixture ensures they are properly
    closed to avoid "too many open files" errors during test runs.
    """
    yield
    # Import here to avoid side effects during fixture setup
    from src.db import blob_store as blob_store_module
    from src.db import models as models_module

    # Close global database connection pool
    if hasattr(models_module, "db"):
        models_module.db.close()

    # Close global blob store connection pool if it was initialized
    blob_store = blob_store_module._blob_store.peek()
    if blob_store is not None:
        blob_store.close()
        blob_store_module._blob_store.reset()


# -----------------------------------------------------------------------------
# Database fixtures
# -----------------------------------------------------------------------------


@pytest.fixture(scope="session")
def temp_db_dir() -> Generator[Path]:
    """Create a temporary directory for test databases."""
    with tempfile.TemporaryDirectory() as tmpdir:
        yield Path(tmpdir)


def _test_file_stem(request: pytest.FixtureRequest) -> str:
    """A file name unique to this test.

    The node name alone isn't: two tests with the same name in different
    classes or modules shared one database (Oct 25 2026), so the later one
    saw the earlier one's rows. The node id is unique; its hash keeps it short.
    """
    readable = request.node.name.replace("[", "_").replace("]", "_").replace("/", "_")[:60]
    digest = hashlib.sha1(request.node.nodeid.encode(), usedforsecurity=False).hexdigest()[:12]
    return f"{readable}-{digest}"


def _fail_if_write_lock_held(db_path: Path) -> None:
    """Fail a test whose code left a write uncommitted.

    The pooled connection outlives the request, so a write without
    `conn.commit()` kept the write lock and broke every other write in
    production (Oct 25 2026). The wait lets a background thread finish a
    write still in flight; a leaked transaction never lets go.
    """
    from src.db.models import check_database_writable

    if not db_path.exists():
        return
    writable, error = check_database_writable(db_path, timeout_s=_WRITE_LOCK_WAIT_SECONDS)
    if not writable:
        pytest.fail(f"{db_path.name}: {error} - a write is missing conn.commit()")


@pytest.fixture
def test_db_path(temp_db_dir: Path, request: pytest.FixtureRequest) -> Path:
    """Create unique database path for each test."""
    return temp_db_dir / f"{_test_file_stem(request)}.db"


@pytest.fixture
def test_blob_path(temp_db_dir: Path, request: pytest.FixtureRequest) -> Path:
    """Create unique blob store path for each test."""
    return temp_db_dir / f"{_test_file_stem(request)}_blobs.db"


@pytest.fixture(scope="session")
def migrated_template(temp_db_dir: Path) -> Path:
    """One fully migrated database per test process, copied for every test.

    Running all migrations on a fresh file took ~1 s per test (Nov 2026) -
    most of the backend suite's time; a copy takes a few ms. The WAL is
    checkpointed into the file first, so the copy holds the whole schema.
    """
    from src.db.models import Database

    path = temp_db_dir / "_migrated_template.db"
    template = Database(db_path=path)
    with template._pool.get_connection() as conn:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    template.close()
    return path


@pytest.fixture
def test_database(test_db_path: Path, migrated_template: Path) -> Generator[Database]:
    """Create isolated test database for each test (a copy of the migrated template)."""
    from src.db.models import Database

    shutil.copyfile(migrated_template, test_db_path)
    db = Database(db_path=test_db_path)
    yield db
    _fail_if_write_lock_held(test_db_path)
    # Close connection pool to release resources
    db.close()


@pytest.fixture
def test_blob_store(test_blob_path: Path):
    """Create isolated blob store for each test.

    get_blob_store() reads the module global, so patching it reaches every
    caller (models, routes, tools).
    """
    from src.db import blob_store as blob_store_module
    from src.db.blob_store import BlobStore

    blob_store = BlobStore(db_path=test_blob_path)

    with blob_store_module._blob_store.override(blob_store):
        yield blob_store
    _fail_if_write_lock_held(test_blob_path)
    # Close connection pool to release resources
    blob_store.close()


# -----------------------------------------------------------------------------
# Flask app fixtures
# -----------------------------------------------------------------------------


@pytest.fixture
def app(test_database: Database, test_blob_store) -> Generator[Flask]:
    """Create Flask test application with isolated database and blob store.

    Uses test_database and test_blob_store fixtures to ensure same instances
    are shared between app routes and test fixtures like test_user.
    """
    with ExitStack() as stack:
        # One swap reaches every module that imported the global db
        from src.db import blob_store as blob_store_module
        from src.db.models import use_database

        stack.enter_context(use_database(test_database))
        # get_blob_store() reads this global, so every caller sees the test store
        stack.enter_context(blob_store_module._blob_store.override(test_blob_store))

        from src.app import create_app

        flask_app = create_app(apply_migrations=False)  # test_database is migrated
        flask_app.config["TESTING"] = True
        yield flask_app


@pytest.fixture
def client(app: Flask) -> FlaskClient:
    """Create Flask test client."""
    return app.test_client()


# -----------------------------------------------------------------------------
# User and auth fixtures
# -----------------------------------------------------------------------------


@pytest.fixture
def test_user(test_database: Database) -> User:
    """Create test user in database."""
    return test_database.get_or_create_user(
        email="test@example.com",
        name="Test User",
        picture="https://example.com/picture.jpg",
    )


@pytest.fixture
def auth_token(test_user: User) -> str:
    """Generate valid JWT token for test user."""
    from src.auth.jwt_auth import create_token

    return create_token(test_user)


@pytest.fixture
def auth_headers(auth_token: str) -> dict[str, str]:
    """Auth headers for authenticated requests."""
    return {"Authorization": f"Bearer {auth_token}"}


# -----------------------------------------------------------------------------
# Conversation fixtures
# -----------------------------------------------------------------------------


@pytest.fixture
def test_conversation(test_database: Database, test_user: User) -> Conversation:
    """Create test conversation."""
    return test_database.create_conversation(
        user_id=test_user.id,
        title="Test Conversation",
        model="gemini-4-hydrogen",
    )


@pytest.fixture
def test_agent(test_database: Database, test_user: User):
    """Create test agent."""

    return test_database.create_standing_chat(
        user_id=test_user.id,
        name="Test Agent",
        description="A test agent for integration tests",
        instructions="You are a helpful test agent.",
        schedule="0 9 * * *",
        timezone="UTC",
        grants=["web_search"],
        enabled=True,
    )


# -----------------------------------------------------------------------------
# Mock fixtures for external services
# -----------------------------------------------------------------------------


@pytest.fixture
def mock_gemini_llm() -> Generator[MagicMock]:
    """Mock ChatGoogleGenerativeAI to avoid real API calls."""
    with patch("src.agent.chat_model.ChatGoogleGenerativeAI") as mock:
        mock_instance = MagicMock()
        mock_instance.invoke.return_value = MagicMock(
            content="Test response from LLM",
            tool_calls=[],
            usage_metadata={"input_tokens": 100, "output_tokens": 50},
        )
        mock.return_value = mock_instance
        yield mock


@pytest.fixture
def mock_genai_client() -> Generator[MagicMock]:
    """Mock genai.Client for image generation."""
    with patch("src.agent.tools.genai.Client") as mock:
        yield mock


@pytest.fixture
def mock_ddgs() -> Generator[MagicMock]:
    """Mock DuckDuckGo search."""
    with patch("src.agent.tools.DDGS") as mock:
        mock_instance = MagicMock()
        mock_instance.__enter__ = MagicMock(return_value=mock_instance)
        mock_instance.__exit__ = MagicMock(return_value=False)
        mock_instance.text.return_value = [
            {
                "title": "Test Result",
                "href": "https://example.com",
                "body": "Test snippet",
            }
        ]
        mock.return_value = mock_instance
        yield mock


@pytest.fixture
def mock_httpx() -> Generator[MagicMock]:
    """Mock httpx for URL fetching."""
    with patch("src.agent.tools.httpx.Client") as mock:
        mock_instance = MagicMock()
        mock_instance.__enter__ = MagicMock(return_value=mock_instance)
        mock_instance.__exit__ = MagicMock(return_value=False)
        mock_response = MagicMock()
        mock_response.status_code = 200
        mock_response.text = "<html><body><p>Test content</p></body></html>"
        mock_response.headers = {"content-type": "text/html"}
        mock_response.raise_for_status = MagicMock()
        mock_instance.get.return_value = mock_response
        mock.return_value = mock_instance
        yield mock


@pytest.fixture
def mock_google_tokeninfo() -> Generator[MagicMock]:
    """Mock Google tokeninfo endpoint."""
    with patch("src.auth.google_auth.httpx.get") as mock:
        mock_response = MagicMock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "aud": "test-client-id",
            "email": "test@example.com",
            "name": "Test User",
            "picture": "https://example.com/pic.jpg",
            "email_verified": "true",
        }
        mock.return_value = mock_response
        yield mock


# -----------------------------------------------------------------------------
# Image fixtures
# -----------------------------------------------------------------------------


@pytest.fixture
def sample_png_base64() -> str:
    """Create a simple test PNG image."""
    from tests.fixtures.images import create_test_png

    return create_test_png(100, 100, "red")


@pytest.fixture
def large_png_base64() -> str:
    """Create a large test PNG image (1000x1000)."""
    from tests.fixtures.images import create_test_png

    return create_test_png(1000, 1000, "blue")


@pytest.fixture
def sample_file(sample_png_base64: str) -> dict[str, Any]:
    """Sample file attachment."""
    return {
        "name": "test.png",
        "type": "image/png",
        "data": sample_png_base64,
    }


# -----------------------------------------------------------------------------
# OpenAPI validation fixtures
# -----------------------------------------------------------------------------


@pytest.fixture
def openapi_spec(app: Flask) -> dict[str, Any]:
    """Get the OpenAPI spec from the app.

    Uses APIFlask's app.spec property to get the full OpenAPI specification.
    This can be used for response validation in tests.
    """
    return app.spec  # type: ignore[attr-defined]


@pytest.fixture
def openapi_client(client: FlaskClient, app: Flask) -> Generator[FlaskClient]:
    """Create a test client with response validation enabled via APIFlask.

    APIFlask validates responses against OpenAPI schemas when VALIDATION_MODE
    is set to "response". This fixture ensures validation is enabled during tests.

    Note: For tests that need explicit schema validation against the spec,
    use the openapi_spec fixture directly. APIFlask's built-in validation
    handles nested schema references correctly during actual requests.

    Usage:
        def test_endpoint(openapi_client):
            response = openapi_client.get("/api/conversations")
            # Response is automatically validated by APIFlask
            assert response.status_code == 200
    """
    # Ensure response validation is enabled for tests
    original_mode = app.config.get("VALIDATION_MODE")
    app.config["VALIDATION_MODE"] = "response"

    yield client

    # Restore original mode
    app.config["VALIDATION_MODE"] = original_mode


@pytest.fixture
def make_run_card(test_database: Database) -> Callable[..., Any]:
    """A pending run card (an unattended run waiting on the user's yes) for
    a job: make_run_card(job, summary=..., message_id=...)."""
    import uuid
    from datetime import timedelta

    from src.db.models import Proposal
    from src.utils.clock import utc_now

    def make(
        job: Any, summary: str = "Todoist: add task", message_id: str | None = None
    ) -> Proposal:
        payload: dict[str, object] = {
            "tool": "todoist",
            "args": {"operation": "add_task"},
            "signature": "s",
        }
        return test_database.create_proposal(
            Proposal(
                id=str(uuid.uuid4()),
                user_id=job.user_id,
                conversation_id=job.conversation_id or "",
                message_id=message_id,
                request_id="",
                kind="agent_action",
                summary=summary,
                details={},
                options=[{"label": "Approve", "description": "", "payload": payload}],
                state="pending",
                chosen=None,
                result=None,
                resolved_by=None,
                reported=False,
                created_at=utc_now(),
                resolved_at=None,
                origin="run",
                job_id=job.id,
                expires_at=utc_now() + timedelta(hours=24),
            )
        )

    return make
