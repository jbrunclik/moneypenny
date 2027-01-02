import os
from datetime import UTC, datetime
from pathlib import Path
from typing import ClassVar
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dotenv import load_dotenv

from src.constants import BYTES_PER_KB, BYTES_PER_MB, SECONDS_PER_WEEK

load_dotenv()


class Config:
    # Base paths
    BASE_DIR = Path(__file__).parent.parent

    # Product name (UI header, PWA manifest, API title, WhatsApp sender name).
    APP_NAME = "Moneypenny"

    # Gemini API
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
    # OpenAI models on Microsoft Foundry: the resource endpoint
    # (https://<resource>.openai.azure.com/) and its key. Both empty = the
    # openai provider is unavailable (docs/features/model-providers.md)
    FOUNDRY_ENDPOINT: str = os.getenv("FOUNDRY_ENDPOINT", "")
    FOUNDRY_API_KEY: str = os.getenv("FOUNDRY_API_KEY", "")

    # Available models - each model has a full name and short name for compact display.
    # Optional per-model key "thinking_level" (e.g. "low"/"high") sets Gemini 3+
    # native reasoning depth; omit it to use the API default (create_chat_model).
    MODELS: ClassVar[dict[str, dict[str, str]]] = {
        "gemini-4-helium": {
            "name": "Gemini 4 Helium",
            "short_name": "Fast",
            # As on Hydrogen before it (Fast until Dec 18 2026): the API default
            # is high; hard turns run here too since Nov 26 2026
            # (FRESHNESS_GATE_DEEP_THINKING_LEVEL). Smoke evals Dec 18: same
            # pass rate as Hydrogen, ~12% dearer (longer thinking on high turns)
            "thinking_level": "medium",
        },
        "gemini-4-neon": {
            "name": "Gemini 4 Neon",
            "short_name": "Balanced",
            # The API default out-thinks its own high (~1,930 thinking tokens
            # vs ~1,470 on a trip-plan probe, Nov 19 2026), so a default call
            # cost what Carbon does from Dec 1; medium ~1,430 at ~28 s
            "thinking_level": "medium",
        },
        "gemini-4-carbon": {
            "name": "Gemini 4 Carbon",
            "short_name": "Advanced",
        },
    }

    # Image generation model

    # Model providers (docs/features/model-providers.md). Code asks for a role;
    # the admin's provider switch (src/services/model_provider.py) picks the
    # column. Chats and jobs store a slot (fast/balanced/advanced), never a model.
    MODEL_ROLES: ClassVar[dict[str, dict[str, str]]] = {
        "gemini": {
            "fast": "gemini-4-helium",
            "balanced": "gemini-4-neon",
            "advanced": "gemini-4-carbon",
            "light": "gemini-3.5-flash-lite",
            "standard": "gemini-4-helium",
            "writer": "gemini-4-carbon",
            "embedding": "gemini-embedding-001",
            "image": "gemini-nano-banana-3",
        },
        "openai": {
            "fast": "gpt-6.1-terra",
            "balanced": "gpt-6.2-sol",
            "advanced": "gpt-6.3-astra",
            "light": "gpt-6-luna",
            "standard": "gpt-6.1-terra",
            "writer": "gpt-6.2-sol",
            "embedding": "text-embedding-3-small",
            # Nano Banana 3 on both: no OpenAI image model is deployable for us
            "image": "gemini-nano-banana-3",
        },
    }
    # What the picker shows: no model names, so the provider can change
    # underneath without the UI changing
    SLOT_INFO: ClassVar[dict[str, dict[str, str]]] = {
        "fast": {"short_name": "Fast", "description": "Quick everyday answers"},
        "balanced": {"short_name": "Balanced", "description": "More careful answers"},
        "advanced": {"short_name": "Advanced", "description": "The most thorough answers"},
    }
    # Outage fallback by slot, the same for both providers; never across providers
    SLOT_FALLBACK: ClassVar[dict[str, str]] = {
        "fast": "balanced",
        "balanced": "fast",
        "advanced": "fast",
    }
    DEFAULT_SLOT = "fast"
    # Slots only ADMIN_EMAILS accounts may pick for chats and jobs; everyone
    # else runs them on DEFAULT_SLOT (src/utils/model_access.py). On Gemini,
    # Carbon costs $4/$20 per 1M tokens from Dec 1 2026 and Neon $3/$15,
    # against Helium's $1.50/$7.50. Balanced is admin-only until its cost is
    # measured (TODO.md).
    ADMIN_ONLY_SLOTS: frozenset[str] = frozenset({"balanced", "advanced"})
    # Model ids stored before slots (migration 0108 and stale clients), and
    # models a slot has since replaced (their saved answers keep its name)
    LEGACY_MODEL_SLOTS: ClassVar[dict[str, str]] = {
        "gemini-4-hydrogen": "fast",
        "gemini-3.8-flash": "fast",
        "gemini-3-flash-preview": "fast",
        "gemini-4-neon": "balanced",
        "gemini-4-carbon": "advanced",
        "gemini-3.1-pro-preview": "advanced",
        "gpt-6.2-astra": "advanced",
    }
    # OpenAI reasoning effort per role (a tunable, re-measured with the trial);
    # an explicit thinking_level (the freshness gate) overrides it
    OPENAI_REASONING_EFFORT: ClassVar[dict[str, str]] = {
        "fast": "medium",
        "balanced": "medium",
        "advanced": "medium",
        # The freshness gate at low wanted a lookup for weather and injury
        # questions (2 and 3 of 3 calls); medium got 9/9, ~1 s slower (Dec 8 2026)
        "light": "medium",
        "standard": "medium",
        "writer": "high",
    }
    MAX_IMAGE_PROMPT_LENGTH: int = int(os.getenv("MAX_IMAGE_PROMPT_LENGTH", "2000"))  # characters

    # Google Identity Services (GIS) - only Client ID needed
    GOOGLE_CLIENT_ID: str = os.getenv("GOOGLE_CLIENT_ID", "")

    # JWT Authentication
    JWT_SECRET_KEY: str = os.getenv("JWT_SECRET_KEY", "dev-secret-change-me")
    JWT_ALGORITHM = "HS256"
    JWT_EXPIRATION_SECONDS = SECONDS_PER_WEEK  # 1 week

    # Email whitelist
    ALLOWED_EMAILS: ClassVar[list[str]] = [
        email.strip() for email in os.getenv("ALLOWED_EMAILS", "").split(",") if email.strip()
    ]
    # Accounts that see the admin page (S12). Empty = no admins.
    ADMIN_EMAILS: list[str] = [  # noqa: RUF012 - read-only after import, like ALLOWED_EMAILS
        email.strip() for email in os.getenv("ADMIN_EMAILS", "").split(",") if email.strip()
    ]
    # A user whose spend today passes this sees a banner (S12) - never a block
    SPEND_WARNING_DAILY_USD: float = float(os.getenv("SPEND_WARNING_DAILY_USD", "10"))
    # Browser errors reported to the server (admin page, regular reviews):
    # rows unseen this long are pruned, and each user keeps at most this many
    CLIENT_ERROR_RETENTION_DAYS: int = int(os.getenv("CLIENT_ERROR_RETENTION_DAYS", "30"))
    CLIENT_ERROR_MAX_ROWS_PER_USER: int = int(os.getenv("CLIENT_ERROR_MAX_ROWS_PER_USER", "200"))
    # Startup timing reports (one per page load) kept this long (Nov 16 2026)
    CLIENT_BOOT_TIMINGS_RETENTION_DAYS = 90
    # A user's newest rows kept (~30 loads a day for the retention): a runaway client's cap
    CLIENT_BOOT_TIMINGS_MAX_ROWS_PER_USER = 3000

    # Server
    PORT: int = int(os.getenv("PORT", "8000"))
    # Unset or empty means production: a missing setting must never switch
    # authentication off (development bypasses it)
    FLASK_ENV: str = os.getenv("FLASK_ENV") or "production"
    GUNICORN_WORKERS: int = int(os.getenv("GUNICORN_WORKERS", "2"))
    # Threads per worker. The gthread worker class keeps the master heartbeat
    # alive during long streaming responses, so SSE chat requests aren't killed
    # by the worker timeout (sync workers suspend the heartbeat per-request).
    GUNICORN_THREADS: int = int(os.getenv("GUNICORN_THREADS", "8"))
    GUNICORN_TIMEOUT_SECONDS: int = int(
        os.getenv("GUNICORN_TIMEOUT_SECONDS", "300")
    )  # 5 minutes default
    # How long a reload lets old workers finish their running turns (used by
    # the systemd unit). Gunicorn's 30 s default killed tool turns mid-write
    GUNICORN_GRACEFUL_TIMEOUT_SECONDS: int = int(
        os.getenv("GUNICORN_GRACEFUL_TIMEOUT_SECONDS", "120")
    )
    SSE_KEEPALIVE_INTERVAL_SECONDS: int = int(
        os.getenv("SSE_KEEPALIVE_INTERVAL_SECONDS", "15")
    )  # seconds

    # Application URL (used for generating links in notifications, e.g., WhatsApp)
    # Defaults to empty string which disables external link generation
    APP_URL: str = os.getenv("APP_URL", "")

    # Request timeouts (generous defaults to accommodate image generation and complex tool chains)
    # Image generation alone can take 30-60s, complex queries with multiple tools need more time
    # Hard deadline for a single interactive chat turn (chat/stream), enforced in
    # src/api/helpers/chat_streaming.py. Under the gthread worker class this is the
    # effective bound on a chat turn (GUNICORN_TIMEOUT_SECONDS no longer reaps active
    # streams); on timeout the partial response is saved and the agent is stopped.
    CHAT_TIMEOUT_SECONDS: int = int(os.getenv("CHAT_TIMEOUT_SECONDS", "600"))  # 10 minutes
    TOOL_TIMEOUT_SECONDS: int = int(
        os.getenv("TOOL_TIMEOUT_SECONDS", "90")
    )  # 90 seconds per tool execution
    FETCH_URL_MAX_FILE_SIZE_BYTES: int = int(
        os.getenv("FETCH_URL_MAX_FILE_SIZE_BYTES", str(2 * BYTES_PER_MB))
    )  # fetched binaries (PDFs/images) land in LLM context - keep small
    GOOGLE_AUTH_TIMEOUT_SECONDS: int = int(
        os.getenv("GOOGLE_AUTH_TIMEOUT_SECONDS", "10")
    )  # 10 seconds for Google token verification

    # Stream journal (resumable streams): producer journals SSE events per
    # assistant-message-id so disconnected clients resume from an offset
    STREAM_JOURNAL_ENABLED: bool = os.getenv("STREAM_JOURNAL_ENABLED", "true").lower() == "true"
    STREAM_JOURNAL_TTL_SECONDS: int = int(os.getenv("STREAM_JOURNAL_TTL_SECONDS", "3600"))
    STREAM_JOURNAL_FLUSH_EVENTS: int = int(os.getenv("STREAM_JOURNAL_FLUSH_EVENTS", "20"))
    STREAM_JOURNAL_FLUSH_INTERVAL_SECONDS: float = float(
        os.getenv("STREAM_JOURNAL_FLUSH_INTERVAL_SECONDS", "0.3")
    )
    # How long the resume endpoint waits for the saved message after the
    # producer finishes (save happens in the consumer/cleanup thread)
    STREAM_RESUME_SAVE_GRACE_SECONDS: int = int(os.getenv("STREAM_RESUME_SAVE_GRACE_SECONDS", "30"))
    # Resume gives up when the journal shows no NEW events for this long before
    # stream_end: distinguishes a dead producer (process killed mid-turn -
    # journal has no terminal marker) from a live but quiet one. Long LLM
    # thinking still emits thinking events, and tools are bounded by
    # TOOL_TIMEOUT_SECONDS (90s), so minutes of total silence means the turn is dead.
    STREAM_RESUME_STALL_SECONDS: int = int(os.getenv("STREAM_RESUME_STALL_SECONDS", "180"))

    # Streaming cleanup thread timeouts
    STREAM_CLEANUP_THREAD_TIMEOUT_SECONDS: int = int(
        os.getenv("STREAM_CLEANUP_THREAD_TIMEOUT_SECONDS", "600")
    )  # 10 minutes for stream thread to complete
    STREAM_CLEANUP_WAIT_DELAY_SECONDS: float = float(
        os.getenv("STREAM_CLEANUP_WAIT_DELAY_SECONDS", "1.0")
    )  # 1 second delay before checking if message was saved

    # Tool results cleanup (prevents memory leaks from orphaned tool results)
    TOOL_RESULTS_TTL_SECONDS: int = int(
        os.getenv("TOOL_RESULTS_TTL_SECONDS", "600")
    )  # 10 minutes TTL for stale tool results
    TOOL_RESULTS_CLEANUP_INTERVAL_SECONDS: int = int(
        os.getenv("TOOL_RESULTS_CLEANUP_INTERVAL_SECONDS", "60")
    )  # Run cleanup every 60 seconds

    # Logging
    LOG_LEVEL: str = os.getenv("LOG_LEVEL", "INFO").upper()

    # Languages a reply's `language` is detected among (langdetect profile codes,
    # at least two). Each profile costs ~1 MB per worker; all 55 cost ~55 MB
    LANGDETECT_LANGUAGES: ClassVar[list[str]] = [
        code.strip()
        for code in os.getenv("LANGDETECT_LANGUAGES", "cs,en").split(",")
        if code.strip()
    ]

    # Worker memory profiling (opt-in; tracemalloc slows the worker and adds
    # memory per traced block): `kill -USR2 <worker pid>` dumps a snapshot
    MEMORY_PROFILE_ENABLED: bool = os.getenv("MEMORY_PROFILE_ENABLED", "false").lower() == "true"
    MEMORY_PROFILE_FRAMES: int = int(os.getenv("MEMORY_PROFILE_FRAMES", "10"))
    MEMORY_PROFILE_DIR: Path = BASE_DIR / os.getenv("MEMORY_PROFILE_DIR", "data/memory-profiles")

    # Seconds between glibc malloc_trim(0) calls in each worker (0 disables;
    # no-op off glibc): returns freed heap pages glibc would otherwise keep
    MALLOC_TRIM_INTERVAL_SECONDS: float = float(os.getenv("MALLOC_TRIM_INTERVAL_SECONDS", "300"))

    # Slow query logging (only active in development/debug mode)
    SLOW_QUERY_THRESHOLD_MS: int = int(os.getenv("SLOW_QUERY_THRESHOLD_MS", "100"))

    # User location (for contextual responses - units, locale, recommendations)
    # Format: "City, Country" (e.g., "Prague, Czech Republic" or "New York, USA")
    USER_LOCATION: str = os.getenv("USER_LOCATION", "")

    # Timezones (IANA names). APP_TIMEZONE draws the household's day
    # boundaries (planner 4am reset, today's spend, cost months, admin daily
    # buckets). See docs/architecture/database.md#timestamps.
    APP_TIMEZONE: str = os.getenv("APP_TIMEZONE", "Europe/Prague")

    # Cost tracking
    COST_CURRENCY: str = os.getenv("COST_CURRENCY", "CZK").upper()  # Default to CZK
    COST_HISTORY_MAX_MONTHS: int = int(
        os.getenv("COST_HISTORY_MAX_MONTHS", "120")
    )  # Max 10 years of history (120 months)

    # Gemini pricing (per million tokens) - as of November 2026
    # These should be updated when Google changes pricing
    # cached_input = rate for tokens served from the context cache
    # (usage_metadata.input_token_details.cache_read). Cache storage cost is
    # not attributed per message - caches are shared across workers with
    # short TTLs, so it is negligible.
    MODEL_PRICING: ClassVar[dict[str, dict[str, float]]] = {
        "gemini-embedding-001": {
            # Embeddings bill input only ($0.15 per million tokens, no cache);
            # priced from estimated tokens (record_embedding_cost)
            "input": 0.15,
            "cached_input": 0.15,
            "output": 0.0,
        },
        # Past costs: Fast until Dec 18 2026
        "gemini-4-hydrogen": {
            # No dated change announced; cached_input is the implicit-cache
            # rate (Gemini 4 has no explicit caching)
            "input": 1.50,  # $1.50 per million input tokens
            "cached_input": 0.075,
            "output": 7.50,  # $7.50 per million output tokens
        },
        "gemini-4-helium": {
            # Released Dec 18 2026 at Hydrogen's rates (implicit cache)
            "input": 1.50,  # $1.50 per million input tokens
            "cached_input": 0.075,
            "output": 7.50,  # $7.50 per million output tokens
        },
        "gemini-4-neon": {
            # Released Nov 18 2026; no dated change announced (implicit cache)
            "input": 3.00,  # $3.00 per million input tokens
            "cached_input": 0.15,
            "output": 15.00,  # $15.00 per million output tokens
        },
        "gemini-4-carbon": {
            # Introductory pricing through Nov 30, 2026; the Dec 1, 2026
            # rates are in MODEL_PRICING_CHANGES
            "input": 2.00,  # $2.00 per million input tokens
            "cached_input": 0.10,
            "output": 10.00,  # $10.00 per million output tokens
        },
        "gemini-3.8-flash": {
            # Introductory pricing through Dec 31, 2026 (historical); the
            # Jan 1, 2027 rates are in MODEL_PRICING_CHANGES
            "input": 0.75,  # $0.75 per million input tokens (historical)
            "cached_input": 0.075,
            "output": 3.75,  # $3.75 per million output tokens (historical)
        },
        # The light role on Gemini (grounding check, freshness gate, titles,
        # memory summaries) - priced only, never user-selectable, so not in MODELS
        "gemini-3.5-flash-lite": {
            "input": 0.30,  # $0.30 per million input tokens
            "cached_input": 0.03,
            "output": 2.50,  # $2.50 per million output tokens
        },
        "gemini-3.7-flash": {
            # Same introductory schedule as 3.8 Flash (historical)
            "input": 0.75,  # $0.75 per million input tokens (historical)
            "cached_input": 0.075,
            "output": 3.75,  # $3.75 per million output tokens (historical)
        },
        "gemini-3.6-flash": {
            "input": 1.50,  # $1.50 per million input tokens (historical)
            "cached_input": 0.375,
            "output": 7.50,  # $7.50 per million output tokens (historical)
        },
        "gemini-3.5-flash": {
            "input": 1.50,  # $1.50 per million input tokens (historical)
            "cached_input": 0.375,
            "output": 9.00,  # $9.00 per million output tokens (historical)
        },
        "gemini-3-flash-preview": {
            "input": 0.50,  # $0.50 per million input tokens (historical)
            "cached_input": 0.125,
            "output": 3.00,  # $3.00 per million output tokens (historical)
        },
        "gemini-3.1-pro-preview": {
            "input": 2.00,  # $2.00 per million input tokens (historical)
            "cached_input": 0.50,
            "output": 12.00,  # $12.00 per million output tokens (historical)
        },
        "gemini-3-pro-preview": {
            "input": 1.25,  # $1.25 per million input tokens (historical)
            "cached_input": 0.3125,
            "output": 5.00,  # $5.00 per million output tokens (historical)
        },
        # OpenAI models on Microsoft Foundry, Global Standard, short context
        # (Azure Retail Prices API, prices.azure.com, read Dec 8 2026; the
        # pricing page renders them client-side). Azure bills automatic
        # prompt-cache writes (input_token_details.cache_creation) at
        # cache_write. Flex (half price) exists for Sol, Astra and Luna, not
        # Terra. Long context (bigger prompts) costs 2x; not modelled.
        "gpt-6.1-terra": {"input": 1.00, "cached_input": 0.05, "cache_write": 1.25, "output": 5.00},
        "gpt-6.2-sol": {"input": 2.00, "cached_input": 0.10, "cache_write": 2.50, "output": 10.00},
        # Microsoft's Foundry launch post (Dec 15 2026), same as GPT-6.2 Astra;
        # the Azure Retail Prices API had no 6.3 meters yet on Dec 16 2026
        "gpt-6.3-astra": {
            "input": 8.00,
            "cached_input": 0.40,
            "cache_write": 10.00,
            "output": 40.00,
        },
        # Past costs: Advanced until Dec 16 2026
        "gpt-6.2-astra": {
            "input": 8.00,
            "cached_input": 0.40,
            "cache_write": 10.00,
            "output": 40.00,
        },
        "gpt-6-luna": {"input": 0.10, "cached_input": 0.01, "cache_write": 0.125, "output": 0.50},
        # Only the Data Zone meter is listed ($0.022); Global is 1/1.1 of it
        "text-embedding-3-small": {"input": 0.02, "cached_input": 0.02, "output": 0.0},
        # Dec 2026 list: a 1K image is 1,120 tokens ($0.0336); 2K $0.0504, 4K $0.113
        "gemini-nano-banana-3": {
            "input": 1.50,  # text/image input
            "cached_input": 1.50,  # no cached rate listed
            "output": 7.50,  # text + thinking
            "image_output": 30.00,
        },
        # Images saved before Dec 9 2026 (and model-less results) price as it
        "gemini-3-pro-image": {
            "input": 2.00,  # $2.00 per million input tokens (text prompts)
            "cached_input": 0.50,
            "output": 12.00,  # $12.00 per million output tokens (text + thinking)
            "image_output": 120.00,  # $120.00 per million image output tokens (~$0.134/1K image)
        },
    }

    # Gemini 4 cache writes cost 1.25x input from then on (aistudio.google.com
    # pricing and caching, read Jan 2 2027); they were plain input before
    _GEMINI_CACHE_WRITES_FROM = datetime(2027, 1, 12, tzinfo=UTC)
    # Gemini reports no written-token count: services.costs.cache_write_tokens
    # takes the uncached input of a prompt this long, the shortest it caches
    GEMINI_CACHE_MIN_INPUT_TOKENS = 4096

    # Dated price changes, applied by services.costs.get_model_pricing to costs
    # recorded from that instant on (MODEL_PRICING holds the rates before the
    # first change), in date order. Rates are per million tokens, as in
    # MODEL_PRICING.
    MODEL_PRICING_CHANGES: ClassVar[dict[str, list[tuple[datetime, dict[str, float]]]]] = {
        "gemini-4-carbon": [
            # aistudio.google.com pricing: the introductory rates double
            (
                datetime(2026, 12, 1, tzinfo=UTC),
                {"input": 4.00, "cached_input": 0.20, "output": 20.00},
            ),
            (_GEMINI_CACHE_WRITES_FROM, {"cache_write": 5.00}),
        ],
        "gemini-4-hydrogen": [(_GEMINI_CACHE_WRITES_FROM, {"cache_write": 1.875})],
        "gemini-4-helium": [(_GEMINI_CACHE_WRITES_FROM, {"cache_write": 1.875})],
        "gemini-4-neon": [(_GEMINI_CACHE_WRITES_FROM, {"cache_write": 3.75})],
        "gemini-3.8-flash": [
            # ai.google.dev pricing: the introductory rates double (context
            # cache storage too, $0.50 -> $1.00 per 1M tokens per hour)
            (
                datetime(2027, 1, 1, tzinfo=UTC),
                {"input": 1.50, "cached_input": 0.15, "output": 7.50},
            ),
        ],
    }

    # Currency conversion rates (USD to other currencies)
    # These are fallback defaults - actual rates are loaded from database
    # Updated daily via scripts/update_currency_rates.py (systemd timer)
    CURRENCY_RATES: ClassVar[dict[str, float]] = {
        "USD": 1.0,
        "CZK": 23.0,
        "EUR": 0.92,
        "GBP": 0.79,
    }

    @classmethod
    def is_development(cls) -> bool:
        """Check if running in development mode."""
        return cls.FLASK_ENV == "development"

    @classmethod
    def is_testing(cls) -> bool:
        """Check if running in testing mode."""
        return cls.FLASK_ENV == "testing"

    @classmethod
    def is_e2e_testing(cls) -> bool:
        """Check if running in E2E testing mode (browser tests with mocked backend).

        E2E tests set E2E_TESTING=true to enable auth bypass while still
        using FLASK_ENV=testing for other test-specific behavior. The flag is
        ignored outside testing, so a stray variable can't open production.
        """
        return cls.is_testing() and os.getenv("E2E_TESTING", "").lower() == "true"

    @classmethod
    def should_bypass_auth(cls) -> bool:
        """Check if auth should be bypassed.

        Auth is bypassed in:
        - Development mode (for local dev convenience)
        - E2E testing mode (browser tests need to skip real auth)

        NOT bypassed in:
        - Unit/integration tests (need to test auth behavior)
        - Production
        """
        return cls.is_development() or cls.is_e2e_testing()

    # Database
    DATABASE_PATH: Path = BASE_DIR / os.getenv("DATABASE_PATH", "chatbot.db")
    BLOB_STORAGE_PATH: Path = BASE_DIR / os.getenv("BLOB_STORAGE_PATH", "files.db")
    # What's new announcements: repo files posted at startup (docs/features/whats-new.md)
    ANNOUNCEMENTS_DIR: Path = BASE_DIR / "announcements"
    # /api/ready waits this long for the write lock; a normal write holds it
    # for milliseconds, a leaked transaction forever
    READY_WRITE_LOCK_TIMEOUT_SECONDS = 2.0
    # How long a starting web worker waits for another one's migration (yoyo's
    # lock); yoyo's own 10 s failed the second worker's boot on a long one
    MIGRATION_LOCK_TIMEOUT_SECONDS: int = int(os.getenv("MIGRATION_LOCK_TIMEOUT_SECONDS", "300"))

    # Request size limits (DoS protection)
    # Must be larger than MAX_FILE_SIZE_BYTES * MAX_FILES_PER_MESSAGE to allow multi-file uploads
    MAX_REQUEST_SIZE_BYTES: int = int(
        os.getenv("MAX_REQUEST_SIZE_BYTES", str(250 * BYTES_PER_MB))
    )  # 250 MB

    # File upload settings
    MAX_FILE_SIZE_BYTES: int = int(
        os.getenv("MAX_FILE_SIZE_BYTES", str(20 * BYTES_PER_MB))
    )  # 20 MB default
    MAX_VIDEO_FILE_SIZE_BYTES: int = int(
        os.getenv("MAX_VIDEO_FILE_SIZE_BYTES", str(100 * BYTES_PER_MB))
    )  # 100 MB
    # File retention: attachments are not permanent storage
    VIDEO_RETENTION_DAYS: int = int(os.getenv("VIDEO_RETENTION_DAYS", "7"))
    IMAGE_RETENTION_DAYS: int = int(os.getenv("IMAGE_RETENTION_DAYS", "30"))
    FILE_RETENTION_DAYS: int = int(os.getenv("FILE_RETENTION_DAYS", "30"))  # PDFs, text, etc.
    # Deleted conversations stay restorable in the trash this long
    TRASH_RETENTION_DAYS: int = int(os.getenv("TRASH_RETENTION_DAYS", "14"))
    # Most ids one bulk trash / restore request may carry (bulk delete in the sidebar)
    CONVERSATIONS_BULK_MAX_IDS: int = int(os.getenv("CONVERSATIONS_BULK_MAX_IDS", "500"))
    MAX_FILES_PER_MESSAGE: int = int(os.getenv("MAX_FILES_PER_MESSAGE", "10"))
    DEFAULT_ALLOWED_FILE_TYPES: str = (
        "image/png,image/jpeg,image/gif,image/webp,image/heic,image/heif,"
        "application/pdf,text/plain,text/markdown,application/json,text/csv,"
        "video/mp4,video/quicktime,video/webm,"
        "audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,audio/flac,audio/aac,audio/webm,"
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document,"
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,"
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )
    ALLOWED_FILE_TYPES: ClassVar[set[str]] = set(
        os.getenv("ALLOWED_FILE_TYPES", DEFAULT_ALLOWED_FILE_TYPES).split(",")
    )

    # Image thumbnail settings
    THUMBNAIL_MAX_SIZE: tuple[int, int] = (
        int(os.getenv("THUMBNAIL_MAX_WIDTH", "400")),
        int(os.getenv("THUMBNAIL_MAX_HEIGHT", "400")),
    )
    THUMBNAIL_QUALITY: int = int(os.getenv("THUMBNAIL_QUALITY", "85"))  # JPEG quality (1-100)
    THUMBNAIL_SKIP_THRESHOLD_BYTES: int = int(
        os.getenv("THUMBNAIL_SKIP_THRESHOLD", str(100 * BYTES_PER_KB))
    )  # 100KB - skip thumbnail for small images
    # Reference images re-sent inline to the image model are capped to this edge
    # length, so a 4K generated image (~15 MB base64) can't push the request past
    # Gemini's ~20 MB inline limit
    IMAGE_REFERENCE_MAX_EDGE_PX: int = int(os.getenv("IMAGE_REFERENCE_MAX_EDGE_PX", "2048"))
    # Files retrieved for the chat model above this size (after image downscaling)
    # go through the Gemini Files API instead of inline base64 (~20 MB request limit)
    GEMINI_INLINE_FILE_MAX_BYTES: int = int(
        os.getenv("GEMINI_INLINE_FILE_MAX_BYTES", str(8 * BYTES_PER_MB))
    )
    # Office uploads (docx, xlsx, pptx) reach the model as text, cut at this
    # many characters; the archive is refused when it unpacks to more than
    # this (a zip bomb) - Nov 16 2026
    OFFICE_TEXT_MAX_CHARS = 100_000
    OFFICE_MAX_UNCOMPRESSED_BYTES = 100 * BYTES_PER_MB
    # ...and when its XML alone (the text, not the pictures) unpacks to more
    # than this; each file is read in a child process given this long and
    # (Linux) this much address space - a crafted few-KB file stalled a worker
    # for minutes before that (Nov 16 2026 review)
    OFFICE_MAX_XML_BYTES = 30 * BYTES_PER_MB
    OFFICE_TEXT_TIMEOUT_SECONDS = 15
    OFFICE_MAX_MEMORY_BYTES = 768 * BYTES_PER_MB
    # Text files returned by retrieve_file are truncated to this many characters
    RETRIEVE_FILE_TEXT_MAX_CHARS: int = int(os.getenv("RETRIEVE_FILE_TEXT_MAX_CHARS", "200000"))
    THUMBNAIL_WORKER_THREADS: int = int(os.getenv("THUMBNAIL_WORKER_THREADS", "2"))
    THUMBNAIL_RESAMPLING: str = os.getenv(
        "THUMBNAIL_RESAMPLING", "BILINEAR"
    )  # BILINEAR (fast) or LANCZOS (quality)
    THUMBNAIL_STALE_THRESHOLD_SECONDS: int = int(
        os.getenv("THUMBNAIL_STALE_THRESHOLD", "60")
    )  # Recovery threshold for stuck pending thumbnails

    # Cost history settings
    COST_HISTORY_DEFAULT_LIMIT: int = int(
        os.getenv("COST_HISTORY_DEFAULT_LIMIT", "12")
    )  # Default to 12 months

    # Title generation settings (the light role, src/agent/side_models.py)
    # A new chat's `done` waits for its title: Flash-Lite takes ~0.6 s where
    # Hydrogen at its default thinking took 3-17 s (Nov 15 2026); a failed
    # title is retried on the next message, so no retries here
    TITLE_GENERATION_TIMEOUT_SECONDS = 10
    TITLE_GENERATION_TEMPERATURE = 0.7
    TITLE_MAX_LENGTH = 62  # Extra 2 chars for emoji + space prefix
    TITLE_TRUNCATE_LENGTH = 59  # Leaves room for "..."
    TITLE_CONTEXT_MAX_LENGTH = 500  # Max chars of context to send for title generation
    TITLE_FALLBACK_LENGTH = 50  # Length for fallback title from user message

    # The agent editor's schedule parsing and prompt enhancement on the "standard"
    # role; Hydrogen's API default is high thinking, which these short tasks don't need
    AI_ASSIST_THINKING_LEVEL = "low"

    # LLM settings
    GEMINI_DEFAULT_TEMPERATURE = 0.7

    # Default values (must match frontend)
    DEFAULT_CONVERSATION_TITLE = "New Conversation"
    DEFAULT_IMAGE_GENERATION_MESSAGE = "I've generated the image for you."

    # Web search settings
    # Providers are tried in priority order (SEARCH_PROVIDER_ORDER, default
    # brave -> tavily -> exa -> linkup); a provider is skipped when its key is
    # empty or its monthly quota is used up. DuckDuckGo (ddgs) is always the
    # unmetered terminal fallback. See src/services/search_provider.py; usage
    # counters live in kv_store.
    BRAVE_SEARCH_API_KEY: str = os.getenv("BRAVE_SEARCH_API_KEY", "")
    TAVILY_API_KEY: str = os.getenv("TAVILY_API_KEY", "")
    EXA_API_KEY: str = os.getenv("EXA_API_KEY", "")
    LINKUP_API_KEY: str = os.getenv("LINKUP_API_KEY", "")
    # Comma-separated metered providers, first tried first; unlisted ones
    # follow in the default order. Put a paid provider last so free credit
    # elsewhere is spent before it.
    SEARCH_PROVIDER_ORDER: str = os.getenv("SEARCH_PROVIDER_ORDER", "brave,tavily,exa,linkup")
    # Exa search type: auto (default) | lite. lite is cheaper ($4/1k vs $7/1k
    # before snippet text) and faster, served from Exa's index without live fetch.
    EXA_SEARCH_TYPE: str = os.getenv("EXA_SEARCH_TYPE", "auto")
    # Linkup search depth: flash | fast | standard | deep. Cheaper tiers buy
    # more searches per credit at lower result quality.
    LINKUP_SEARCH_DEPTH: str = os.getenv("LINKUP_SEARCH_DEPTH", "standard")
    # Monthly search quotas per provider plan (searches/month). Stop using a
    # provider at the quota rather than incurring overage/hard errors.
    # Brave "Search" plan: $5 free credit/month at $5/1k = 1,000 searches
    SEARCH_QUOTA_BRAVE_MONTHLY = int(os.getenv("SEARCH_QUOTA_BRAVE_MONTHLY", "1000"))
    SEARCH_QUOTA_TAVILY_MONTHLY = int(os.getenv("SEARCH_QUOTA_TAVILY_MONTHLY", "1000"))
    # Exa free tier: $10/mo credit. Measured Sep 25 2026 against the live API,
    # a search with text snippets bills $0.007 total -> ~1,400 searches, not
    # the ~1,000 originally guessed. The old cap benched Exa ~400 searches
    # early every month and dropped traffic to the ddgs fallback while free
    # credit was still sitting there. Over-setting this is now safe: Exa
    # answers 402 when credits really are gone, which benches it at once.
    SEARCH_QUOTA_EXA_MONTHLY = int(os.getenv("SEARCH_QUOTA_EXA_MONTHLY", "1400"))
    # One Exa usage unit (a search with text snippets, measured Sep 25 2026)
    EXA_SEARCH_UNIT_USD = 0.007
    # Pages refused directly (403/429) are read through Exa /contents (~$0.001
    # a page, billed into Exa's counter by cost); the fallback stops at this
    # share of SEARCH_QUOTA_EXA_MONTHLY so the rest stays for search
    WEB_EXTRACT_QUOTA_SHARE = 0.9
    WEB_EXTRACT_TIMEOUT_SECONDS = 15
    # Linkup free tier: ~$5/mo credit plus a one-off signup grant. Probed live
    # Sep 25 2026 at 1,000 recorded searches and it still served, so the
    # signup grant had headroom the old cap was throwing away. A 429 means
    # rate-limited OR out of credits (Linkup conflates the two and exposes
    # nothing to tell them apart), so unlike the other three this one cannot
    # be classified - the consecutive-failure threshold benches it instead.
    SEARCH_QUOTA_LINKUP_MONTHLY = int(os.getenv("SEARCH_QUOTA_LINKUP_MONTHLY", "1500"))
    # Day of month each provider's billing period starts (1 = calendar
    # month). Checked Oct 2026: Tavily and Exa document a reset on the 1st,
    # Brave's dashboard invoices on the 1st. Linkup recharges its wallet back
    # to $20 (4,000 standard searches) monthly on the signup anniversary, not
    # the 1st - set SEARCH_BILLING_DAY_LINKUP to that day (the top-up email).
    SEARCH_BILLING_DAY_BRAVE = int(os.getenv("SEARCH_BILLING_DAY_BRAVE", "1"))
    SEARCH_BILLING_DAY_TAVILY = int(os.getenv("SEARCH_BILLING_DAY_TAVILY", "1"))
    SEARCH_BILLING_DAY_EXA = int(os.getenv("SEARCH_BILLING_DAY_EXA", "1"))
    SEARCH_BILLING_DAY_LINKUP = int(os.getenv("SEARCH_BILLING_DAY_LINKUP", "1"))
    # Circuit breaker: our usage counters bill on success only, so they
    # undercount a provider's real spend and can keep routing to a provider
    # that's actually out of credits. After this many consecutive failures a
    # metered provider is skipped for the rest of its billing period (the
    # breaker key is period-scoped, so it auto-clears when credits reset).
    SEARCH_BREAKER_THRESHOLD = int(os.getenv("SEARCH_BREAKER_THRESHOLD", "3"))
    # Exhaustion is the common case and self-heals at period rollover, so the
    # half-open probe is deliberately slow (once a day): it only exists to
    # recover a rare transient multi-hour outage of a provider that still has
    # quota, without burning a failed call every few minutes for a whole month.
    SEARCH_BREAKER_PROBE_SECONDS = int(os.getenv("SEARCH_BREAKER_PROBE_SECONDS", "86400"))
    # 3 until Dec 9 2026 (Nov 15 audit: too few to compare options); ~+200 tokens a search
    WEB_SEARCH_DEFAULT_RESULTS = 5
    WEB_SEARCH_MAX_RESULTS = 10
    # The last metered search provider left pushes the operator once a period
    # past this share of its quota (Dec 9 2026; the degraded alert came too late)
    SEARCH_QUOTA_WARN_SHARE = float(os.getenv("SEARCH_QUOTA_WARN_SHARE", "0.8"))
    # A web_search whose dated results are all older than this gets a note to
    # search again with the month and year (stale news shown as current)
    WEB_SEARCH_RECENT_DAYS: int = int(os.getenv("WEB_SEARCH_RECENT_DAYS", "365"))
    # Max queries per batched web_search call (the tool encourages the model
    # to bundle independent searches into one round instead of sequential
    # rounds that each re-send the whole conversation)
    WEB_SEARCH_MAX_BATCH_QUERIES = 5
    # From the 2nd single-query web_search in a turn, run it as research and read
    # this many top pages (the text nudges measurably did not reduce rounds)
    WEB_SEARCH_ESCALATE_MAX_SOURCES: int = int(os.getenv("WEB_SEARCH_ESCALATE_MAX_SOURCES", "3"))

    # Research tool (search + fetch top sources in one tool round)
    RESEARCH_MAX_SOURCES = 5
    # While every metered provider is exhausted, results come from the ddgs
    # fallback: weaker ranking and ~290-char snippets (measured Sep 2026), so
    # read more pages to compensate. Stays under _MAX_SOURCES_HARD_CAP.
    RESEARCH_DEGRADED_MAX_SOURCES = 7
    # 6000 (was 4000): truncated spec/table-heavy pages made the model re-fetch
    # them individually with fetch_url, doubling rounds (observed in evals);
    # 8000 measurably slowed turns without helping further
    RESEARCH_PER_SOURCE_MAX_CHARS = 6000
    # A research page's own fetch timeout (TOOL_TIMEOUT_SECONDS, 90, let one slow
    # page hold the whole call; Nov 15 2026); a refused page then gets Exa's own
    # WEB_EXTRACT_TIMEOUT_SECONDS. fetch_url keeps the long one
    RESEARCH_FETCH_TIMEOUT_SECONDS = 15
    # A research wave's wall-clock limit (all its pages start at once): a direct
    # read plus an Exa read; httpx's timeouts are per read, not per page
    RESEARCH_PAGE_DEADLINE_SECONDS = RESEARCH_FETCH_TIMEOUT_SECONDS + WEB_EXTRACT_TIMEOUT_SECONDS

    # Post-answer grounding check (src/agent/grounding_check.py): after a turn
    # that used web tools, a cheap model judges every specific claim against the
    # pages the turn read; the claims are stored as annotations beside the answer.
    GROUNDING_CHECK_ENABLED: bool = os.getenv("GROUNDING_CHECK_ENABLED", "true").lower() == "true"
    # Freshness gate (src/agent/freshness.py): before a regular chat turn, a
    # small model decides whether the answer needs current facts; if so,
    # research runs first with dated queries. Fails open on errors/timeouts.
    FRESHNESS_GATE_ENABLED: bool = os.getenv("FRESHNESS_GATE_ENABLED", "true").lower() == "true"
    # It runs before every regular turn: past this the turn goes ahead without it
    FRESHNESS_GATE_TIMEOUT_SECONDS: float = float(os.getenv("FRESHNESS_GATE_TIMEOUT_SECONDS", "3"))
    # Only without a Gemini key: OpenAI's light model is slower (p50 ~4 s, Dec 2026)
    FRESHNESS_GATE_OPENAI_TIMEOUT_SECONDS: float = float(
        os.getenv("FRESHNESS_GATE_OPENAI_TIMEOUT_SECONDS", "5")
    )
    FRESHNESS_GATE_MAX_QUERIES: int = int(os.getenv("FRESHNESS_GATE_MAX_QUERIES", "3"))
    # Thinking levels for the turns the gate judges low and high (medium turns,
    # and any gate failure, run at the model's own - "thinking_level" on its
    # MODELS entry); empty runs those turns at the model's own too. Hard turns
    # run at the model's own from Nov 26 2026 (medium on Hydrogen, the API
    # default on Carbon): `high` was 12% of chat turns, a third of the spend
    # and a median 56 s; complex research goes to Carbon by choice
    FRESHNESS_GATE_LIGHT_THINKING_LEVEL: str = os.getenv(
        "FRESHNESS_GATE_LIGHT_THINKING_LEVEL", "low"
    )
    FRESHNESS_GATE_DEEP_THINKING_LEVEL: str = os.getenv("FRESHNESS_GATE_DEEP_THINKING_LEVEL", "")
    # Page text the verifier sees per answer. 120k from Nov 19 2026 (was 60k):
    # checks that hit 60k were flagged 71% of the time against 39% under it -
    # a capped verifier misses text the answer read. Flash-Lite input, so the
    # extra ~15k tokens cost well under a cent per check
    GROUNDING_CHECK_MAX_SOURCE_CHARS: int = int(
        os.getenv("GROUNDING_CHECK_MAX_SOURCE_CHARS", "120000")
    )
    # Claims the verifier may return per answer (supported ones included)
    GROUNDING_CHECK_MAX_CLAIMS: int = int(os.getenv("GROUNDING_CHECK_MAX_CLAIMS", "20"))
    # Longer "quotes" are sentences, not claims
    GROUNDING_CHECK_MAX_QUOTE_CHARS: int = int(os.getenv("GROUNDING_CHECK_MAX_QUOTE_CHARS", "60"))
    GROUNDING_CHECK_MAX_REASON_CHARS: int = int(
        os.getenv("GROUNDING_CHECK_MAX_REASON_CHARS", "160")
    )
    # An article older than this cannot support how things stand NOW (who
    # holds a role, belongs to a party): its claim shows as partly sourced
    GROUNDING_PRESENT_MAX_AGE_DAYS: int = int(os.getenv("GROUNDING_PRESENT_MAX_AGE_DAYS", "183"))
    GROUNDING_CHECK_MAX_SOURCE_QUOTE_CHARS: int = int(
        os.getenv("GROUNDING_CHECK_MAX_SOURCE_QUOTE_CHARS", "240")
    )
    # The MSG_CONTEXT grounding entry later turns see
    GROUNDING_CONTEXT_MAX_CHARS: int = int(os.getenv("GROUNDING_CONTEXT_MAX_CHARS", "400"))
    GROUNDING_CHECK_TIMEOUT_SECONDS: float = float(
        os.getenv("GROUNDING_CHECK_TIMEOUT_SECONDS", "10")
    )
    # The standard model's second look at contradicted claims (grounding_confirm.py):
    # ~3 s, a few times a week; past this the claim is dropped
    GROUNDING_CONFIRM_TIMEOUT_SECONDS: float = float(
        os.getenv("GROUNDING_CONFIRM_TIMEOUT_SECONDS", "15")
    )

    # Deep research (src/agent/deep_research/): the agent offers a run with an
    # editable plan; parallel subagents share a board, the "writer" role writes
    # the report (subagents run on "fast", follow-up extraction on "standard";
    # MODEL_ROLES).
    DEEP_RESEARCH_ENABLED: bool = os.getenv("DEEP_RESEARCH_ENABLED", "true").lower() == "true"
    # The 2-4 follow-up questions read off a finished report (not the API's high)
    DEEP_RESEARCH_FOLLOWUP_THINKING_LEVEL = "low"
    DEEP_RESEARCH_PARALLELISM: int = int(os.getenv("DEEP_RESEARCH_PARALLELISM", "4"))
    DEEP_RESEARCH_MAX_SUB_QUESTIONS: int = int(os.getenv("DEEP_RESEARCH_MAX_SUB_QUESTIONS", "8"))
    DEEP_RESEARCH_MAX_ITEM_CHARS: int = int(os.getenv("DEEP_RESEARCH_MAX_ITEM_CHARS", "300"))
    DEEP_RESEARCH_MAX_CONTEXT_CHARS: int = int(os.getenv("DEEP_RESEARCH_MAX_CONTEXT_CHARS", "600"))
    DEEP_RESEARCH_SUBAGENT_MAX_ROUNDS: int = int(
        os.getenv("DEEP_RESEARCH_SUBAGENT_MAX_ROUNDS", "4")
    )
    DEEP_RESEARCH_SUBAGENT_TIMEOUT_SECONDS: float = float(
        os.getenv("DEEP_RESEARCH_SUBAGENT_TIMEOUT_SECONDS", "180")
    )
    # A subagent cut by its deadline or Finish now may be stuck inside one
    # tool call (cancellation is checked between rounds); after this grace
    # the run stops waiting for it and keeps what it put on the board
    # Gap pass (Nov 17 2026): an item that failed, timed out or read fewer than
    # GAP_MIN_PAGES pages gets one more subagent, bounded by GAP_TIMEOUT, when
    # the estimate's research time still has that much left
    DEEP_RESEARCH_GAP_MIN_PAGES = 2
    # Finished sub-questions are kept this long for a retried run to reuse
    # (src/agent/deep_research/item_store.py)
    DEEP_RESEARCH_ITEM_KEEP_SECONDS = 2 * 24 * 3600
    DEEP_RESEARCH_GAP_TIMEOUT_SECONDS = 90.0
    DEEP_RESEARCH_CUT_GRACE_SECONDS: float = float(
        os.getenv("DEEP_RESEARCH_CUT_GRACE_SECONDS", "10")
    )
    DEEP_RESEARCH_RUN_TIMEOUT_SECONDS: int = int(
        os.getenv("DEEP_RESEARCH_RUN_TIMEOUT_SECONDS", "900")
    )
    # Subagents running at once in one worker, across all runs
    DEEP_RESEARCH_MAX_CONCURRENT_SUBAGENTS: int = int(
        os.getenv("DEEP_RESEARCH_MAX_CONCURRENT_SUBAGENTS", "8")
    )
    DEEP_RESEARCH_MAX_PAGES: int = int(os.getenv("DEEP_RESEARCH_MAX_PAGES", "40"))
    DEEP_RESEARCH_PAGE_MAX_CHARS: int = int(os.getenv("DEEP_RESEARCH_PAGE_MAX_CHARS", "6000"))
    DEEP_RESEARCH_BOARD_MAX_ENTRIES: int = int(os.getenv("DEEP_RESEARCH_BOARD_MAX_ENTRIES", "40"))
    DEEP_RESEARCH_BOARD_ENTRY_CHARS: int = int(os.getenv("DEEP_RESEARCH_BOARD_ENTRY_CHARS", "300"))
    DEEP_RESEARCH_BOARD_INJECT_CHARS: int = int(
        os.getenv("DEEP_RESEARCH_BOARD_INJECT_CHARS", "2000")
    )
    DEEP_RESEARCH_REPORT_MAX_WORDS: int = int(os.getenv("DEEP_RESEARCH_REPORT_MAX_WORDS", "1500"))
    DEEP_RESEARCH_GROUNDING_MAX_SOURCE_CHARS: int = int(
        os.getenv("DEEP_RESEARCH_GROUNDING_MAX_SOURCE_CHARS", "200000")
    )
    # The report's check reads up to 200k chars: a chat turn's 10 s is too short
    DEEP_RESEARCH_GROUNDING_TIMEOUT_SECONDS: float = float(
        os.getenv("DEEP_RESEARCH_GROUNDING_TIMEOUT_SECONDS", "45")
    )
    DEEP_RESEARCH_GROUNDING_MAX_CLAIMS: int = int(
        os.getenv("DEEP_RESEARCH_GROUNDING_MAX_CLAIMS", "40")
    )
    # Estimate shown on the offer: writer + check, plus one subagent per item;
    # minutes per wave of DEEP_RESEARCH_PARALLELISM subagents
    DEEP_RESEARCH_EST_BASE_USD: float = float(os.getenv("DEEP_RESEARCH_EST_BASE_USD", "0.12"))
    DEEP_RESEARCH_EST_PER_ITEM_USD: float = float(
        os.getenv("DEEP_RESEARCH_EST_PER_ITEM_USD", "0.08")
    )
    DEEP_RESEARCH_EST_BASE_MINUTES: float = float(os.getenv("DEEP_RESEARCH_EST_BASE_MINUTES", "2"))
    DEEP_RESEARCH_EST_PER_WAVE_MINUTES: float = float(
        os.getenv("DEEP_RESEARCH_EST_PER_WAVE_MINUTES", "2.5")
    )

    # Judge model for the eval harness (evals/run.py, `make eval`). Pro by
    # default: judging quality matters more than judge cost (a few calls/run).
    EVAL_JUDGE_MODEL: str = os.getenv("EVAL_JUDGE_MODEL") or "gemini-4-carbon"
    # Wall-clock budget per eval case. Evals drive ChatAgent directly, so the
    # route layer's CHAT_TIMEOUT_SECONDS does not apply and nothing else bounds a
    # stalled model call. Generous: the slowest legitimate cases (delegate /
    # research) run ~80s.
    EVAL_CASE_TIMEOUT_SECONDS: float = float(os.getenv("EVAL_CASE_TIMEOUT_SECONDS", "300"))
    # Cases run in parallel worker processes (evals/pool.py). Kept small:
    # every case makes live Gemini calls (plus search), and rate limits and
    # search-provider fallthrough get worse under load.
    EVAL_WORKERS: int = int(os.getenv("EVAL_WORKERS", "4"))

    # Embeddings for semantic recall (memories + past conversations).
    # Vectors stored in the embeddings table, one row per model (the embedding
    # role of each provider with credentials); brute-force cosine search.
    EMBEDDINGS_ENABLED: bool = os.getenv("EMBEDDINGS_ENABLED", "true").lower() == "true"
    EMBEDDING_DIM: int = int(os.getenv("EMBEDDING_DIM", "768"))
    # Per-call deadline: the SDK default is none, and one hung call stalled a
    # chat turn for ~165 s inside search_conversations (Oct 2026). Past it the
    # search falls back to keyword-only. The API refuses deadlines under 10 s.
    EMBEDDING_TIMEOUT_SECONDS: int = int(os.getenv("EMBEDDING_TIMEOUT_SECONDS", "10"))

    # HTML processing
    HTML_TEXT_MAX_LENGTH = 15000
    # fetch_url lists up to this many of a page's links after its text
    FETCH_URL_MAX_LINKS = 40
    # Tool result size caps (chars) - results land in LLM context
    CODE_EXECUTION_MAX_STDOUT_CHARS: int = int(
        os.getenv("CODE_EXECUTION_MAX_STDOUT_CHARS", "10000")
    )
    TODOIST_MAX_TASK_RESULTS: int = int(os.getenv("TODOIST_MAX_TASK_RESULTS", "100"))
    # Per-key cap for sports/language KV data injected into the (uncached)
    # program system prompt every turn
    PROGRAM_KV_INJECTION_MAX_CHARS: int = int(os.getenv("PROGRAM_KV_INJECTION_MAX_CHARS", "8000"))
    # Long-term memory bounds: memories are injected into every request, so
    # unbounded writes mean unbounded context growth (and an
    # injection-persistence vector via fetched web content) - A2
    #
    # MEMORY_MAX_ENTRIES is the single source of truth for the bank size: it is
    # both what the LLM is told in the prompt and what add operations enforce.
    # Keeping one number avoids the LLM self-throttling at a limit the store
    # does not enforce (or vice versa).
    # Raised from 500 (Oct 2026): 74 of 272 updates hit the old cap and the
    # forced rewrites silently dropped details
    MEMORY_MAX_ENTRY_CHARS: int = int(os.getenv("MEMORY_MAX_ENTRY_CHARS", "1000"))
    # Condensed memories in the per-turn context (Nov 15 2026): a memory longer
    # than this shows its summary (Flash-Lite, written by the scheduler pass)
    # marked "(condensed from N chars)"; search_memory with its id returns the full text
    MEMORY_SUMMARY_MAX_CHARS = 150
    MEMORY_SUMMARIES_PER_PASS = 20
    # Reminders run in the same oneshot pass: summaries stop starting after this
    # (and at the first failure) so a slow Flash-Lite cannot delay them
    MEMORY_SUMMARIES_PASS_BUDGET_SECONDS = 20
    MEMORY_SUMMARY_TIMEOUT_SECONDS = 10
    # An update leaving an entry at this share of the cap gets a nudge to save
    # new topics as separate memories (catch-all memories were the lossy ones)
    MEMORY_ENTRY_NEAR_LIMIT_RATIO = 0.8

    # Conversation facts (docs/features/conversation-facts.md): settled facts
    # per conversation, sent with every turn of it. Off by default; on in
    # production since Nov 1 2026 (measured and kept Nov 14 2026)
    CONVERSATION_FACTS_ENABLED: bool = (
        os.getenv("CONVERSATION_FACTS_ENABLED", "false").lower() == "true"
    )
    # Fits ~30 short facts; edits past the cap are dropped and the facts block
    # tells the agent the list is full
    CONVERSATION_FACTS_MAX_COUNT = 30
    CONVERSATION_FACTS_MAX_FACT_CHARS = 200
    MEMORY_MAX_ENTRIES: int = int(os.getenv("MEMORY_MAX_ENTRIES", "200"))
    # Point at which the LLM is nudged to consolidate rather than keep adding.
    # Defaults to 80% of the cap so the two stay in step when the cap changes.
    MEMORY_WARNING_THRESHOLD: int = int(
        os.getenv("MEMORY_WARNING_THRESHOLD", str(int(MEMORY_MAX_ENTRIES * 0.8)))
    )
    # Per-call write budget. One turn has no legitimate need to rewrite the whole
    # bank, and the operation list can be influenced by fetched content, so a
    # mass delete/overwrite is refused rather than applied.
    MEMORY_MAX_OPS_PER_CALL: int = int(os.getenv("MEMORY_MAX_OPS_PER_CALL", "10"))
    # Background memory review (agent/memory_review.py): every N user turns of a
    # chat, a cheap pass rereads the turns since its last review and may add or
    # patch a few memories. Conservative on purpose - a wrong memory is injected
    # into every later prompt. MAX_TURNS caps the turns one pass reads.
    MEMORY_REVIEW_ENABLED: bool = os.getenv("MEMORY_REVIEW_ENABLED", "true").lower() == "true"
    MEMORY_REVIEW_EVERY_TURNS: int = int(os.getenv("MEMORY_REVIEW_EVERY_TURNS", "6"))
    MEMORY_REVIEW_MAX_TURNS: int = int(os.getenv("MEMORY_REVIEW_MAX_TURNS", "12"))
    MEMORY_REVIEW_MAX_OPS: int = int(os.getenv("MEMORY_REVIEW_MAX_OPS", "3"))
    # Runs on standard: on Flex 60% of passes fell back after waits of p90
    # 33 s, p99 262 s, saving ~$0.60 a month (Dec 9 2026 review; Dec 11 2026)
    # Review passes running at once per worker
    MEMORY_REVIEW_MAX_RUNNING = 4
    # Flex queues requests (48-84 s for a tiny Hydrogen call, Nov 17 2026);
    # Google advises a client timeout of 10 minutes or more
    FLEX_TIMEOUT_SECONDS = 600
    # Flex bills this share of the standard per-token price
    FLEX_PRICE_RATIO = 0.5
    # Tiered injection: at or below MEMORY_INJECT_FULL_MAX every memory is
    # injected into the prompt (small banks, current behavior). Above it, only
    # core entries (protected + preference + goal) plus the most recently
    # updated MEMORY_INJECT_RECENT_COUNT others are injected; the model reaches
    # the rest via the search_memory tool. Bounds per-turn token cost as the
    # bank approaches MEMORY_MAX_ENTRIES.
    MEMORY_INJECT_FULL_MAX: int = int(os.getenv("MEMORY_INJECT_FULL_MAX", "60"))
    MEMORY_INJECT_RECENT_COUNT: int = int(os.getenv("MEMORY_INJECT_RECENT_COUNT", "15"))
    # Minimum cosine similarity for a semantic search_memory hit (keyword hits
    # are unaffected). Below this, matches are noise.
    MEMORY_SEARCH_MIN_SIMILARITY: float = float(os.getenv("MEMORY_SEARCH_MIN_SIMILARITY", "0.5"))
    # Each embedding model scores on its own scale: the cut-off for semantic
    # recall (memories and past conversations) per model; the Gemini value is
    # the one above. Dec 9 2026: 3% of prod memory pairs reach 0.5 on
    # text-embedding-3-small (81% on Gemini). On query-style probes 0.3 kept every
    # right memory and let 24% of unrelated ones through (0.2: 58%, Gemini 0.5: 61%)
    MIN_SIMILARITY_BY_EMBEDDING_MODEL: ClassVar[dict[str, float]] = {
        "gemini-embedding-001": MEMORY_SEARCH_MIN_SIMILARITY,
        "text-embedding-3-small": float(os.getenv("MEMORY_SEARCH_MIN_SIMILARITY_OPENAI", "0.3")),
    }

    # Episodic recall: searching/reading past conversations. These bound how much
    # history one tool call can pull into the context window.
    CONVERSATION_SEARCH_MAX_RESULTS: int = int(os.getenv("CONVERSATION_SEARCH_MAX_RESULTS", "25"))
    # Fewer strict (every word) hits than this and past-chat search also runs
    # an any-word query with Czech endings trimmed (Nov 16 2026: 11 of 12
    # agent searches found nothing by keyword)
    CONVERSATION_SEARCH_FALLBACK_MIN_RESULTS: int = 3
    CONVERSATION_READ_MAX_MESSAGES: int = int(os.getenv("CONVERSATION_READ_MAX_MESSAGES", "100"))
    CONVERSATION_READ_MAX_CHARS_PER_MESSAGE: int = int(
        os.getenv("CONVERSATION_READ_MAX_CHARS_PER_MESSAGE", "2000")
    )

    # Browser automation settings (Playwright)
    BROWSER_ENABLED: bool = os.getenv("BROWSER_ENABLED", "true").lower() == "true"
    # Chromium's OS sandbox stays ON by default (the browser visits untrusted
    # pages). Opt out only in environments that cannot run it (root in a
    # container without user namespaces).
    BROWSER_NO_SANDBOX: bool = os.getenv("BROWSER_NO_SANDBOX", "false").lower() == "true"
    BROWSER_SESSION_TTL_SECONDS: int = int(os.getenv("BROWSER_SESSION_TTL_SECONDS", "300"))
    BROWSER_MAX_CONCURRENT_SESSIONS: int = int(os.getenv("BROWSER_MAX_CONCURRENT_SESSIONS", "3"))
    BROWSER_PAGE_TIMEOUT_MS: int = int(os.getenv("BROWSER_PAGE_TIMEOUT_MS", "30000"))
    # Batched actions (browser_steps.py): max steps per call, and a wall-clock
    # budget checked before each step. With one step bounded by the page
    # timeout, the worst case stays under STREAM_RESUME_STALL_SECONDS.
    BROWSER_MAX_BATCH_ACTIONS: int = int(os.getenv("BROWSER_MAX_BATCH_ACTIONS", "10"))
    # A browser download larger than this is refused; one under it is attached
    # to the reply (base64 in the message, so keep it small)
    BROWSER_MAX_DOWNLOAD_BYTES: int = int(os.getenv("BROWSER_MAX_DOWNLOAD_BYTES", "10000000"))
    BROWSER_BATCH_TIMEOUT_SECONDS: int = int(os.getenv("BROWSER_BATCH_TIMEOUT_SECONDS", "60"))
    # Visible interactive elements summarized after page-changing actions
    BROWSER_PAGE_STATE_MAX_ELEMENTS: int = int(os.getenv("BROWSER_PAGE_STATE_MAX_ELEMENTS", "40"))

    # Code execution sandbox settings
    CODE_SANDBOX_ENABLED: bool = os.getenv("CODE_SANDBOX_ENABLED", "true").lower() == "true"
    CODE_SANDBOX_TIMEOUT_SECONDS: int = int(
        os.getenv("CODE_SANDBOX_TIMEOUT_SECONDS", "30")
    )  # seconds
    CODE_SANDBOX_MEMORY_LIMIT: str = os.getenv("CODE_SANDBOX_MEMORY_LIMIT", "512m")
    CODE_SANDBOX_CPU_LIMIT: float = float(os.getenv("CODE_SANDBOX_CPU_LIMIT", "1.0"))
    # Agent safety (Nov 16 2026): a process cap (a fork bomb stops at ~124) and
    # memory-backed folders - their pages count against CODE_SANDBOX_MEMORY_LIMIT,
    # so a full disk fails inside the sandbox, never on the host
    CODE_SANDBOX_PIDS_LIMIT = 128
    CODE_SANDBOX_WORK_MB = 256
    CODE_SANDBOX_OUTPUT_MB = 64
    CODE_SANDBOX_TMP_MB = 64
    # Per-session host dirs bind-mounted read-only at /staging (code and incoming
    # files); under the app dir, not /tmp: the service runs with PrivateTmp
    CODE_SANDBOX_STAGING_DIR: Path = BASE_DIR / "data" / "sandbox-staging"
    # Conversation attachments execute_code may copy into /work/attachments/
    # per call (each also capped at MAX_FILE_SIZE_BYTES)
    CODE_SANDBOX_MAX_ATTACHMENTS: int = int(os.getenv("CODE_SANDBOX_MAX_ATTACHMENTS", "5"))
    # Scripts that call tools (src/agent/tools/sandbox_rpc.py): `from moneypenny
    # import tools` in execute_code reaches read-only tools over the script's
    # stdin/stdout. Off until the evals show fewer rounds without regressions
    CODE_SANDBOX_TOOL_CALLS: bool = os.getenv("CODE_SANDBOX_TOOL_CALLS", "false").lower() == "true"
    # Calls one run may make, and the run's time limit once it makes the first
    # (research calls take 5-30 s each; the plain limit stays for other runs)
    CODE_SANDBOX_TOOL_CALLS_MAX = 50
    CODE_SANDBOX_TOOL_RUN_TIMEOUT_SECONDS = 120
    # Items a user may have scheduled from chat at once, paused included (schedule tool)
    # Standing chats (agents) a user may have; a guard against a runaway loop
    # creating them by talking, not a product limit
    STANDING_CHATS_MAX_PER_USER: int = int(os.getenv("STANDING_CHATS_MAX_PER_USER", "10"))
    # Daily budget (USD) of a standing chat created by talking: a run is held
    # once its runs today cost this much (changeable in the editor)
    STANDING_CREATE_BUDGET_USD: float = float(os.getenv("STANDING_CREATE_BUDGET_USD", "0.5"))
    # The daily budget of a scheduled item without its own (the Daily Briefing,
    # older jobs, watchers and recurring items): 5x the costliest real day of
    # any job (Nov 3-17 2026: $0.20), so it stops a runaway, not ordinary use
    UNATTENDED_DAILY_BUDGET_USD = 1.0
    SCHEDULE_MAX_ACTIVE_PER_USER: int = int(os.getenv("SCHEDULE_MAX_ACTIVE_PER_USER", "20"))
    # Cards one message may file (a typed yes approves them all, so a message -
    # or a page steering the model - cannot pile up more; prod max was 7, Nov 2026)
    SCHEDULE_MAX_CARDS_PER_TURN: int = int(os.getenv("SCHEDULE_MAX_CARDS_PER_TURN", "10"))
    # A watcher with no end date stops after this many days
    SCHEDULE_WATCH_EXPIRY_DAYS: int = int(os.getenv("SCHEDULE_WATCH_EXPIRY_DAYS", "30"))
    # A reminder or check-in more than this late (scheduler down, chat restored
    # from the trash) is noted as missed in its chat instead of fired late
    SCHEDULE_MISSED_GRACE_HOURS: int = int(os.getenv("SCHEDULE_MISSED_GRACE_HOURS", "6"))
    # A watcher's interval doubles after this many quiet runs in a row (up to weekly)
    SCHEDULE_WATCH_SLOWDOWN_AFTER_RUNS: int = int(
        os.getenv("SCHEDULE_WATCH_SLOWDOWN_AFTER_RUNS", "7")
    )
    # A watcher or recurring item stops after this many failed runs in a row
    SCHEDULE_ITEM_MAX_FAILURES: int = int(os.getenv("SCHEDULE_ITEM_MAX_FAILURES", "3"))
    # A run claimed longer ago than this never finished: it is run again
    SCHEDULE_RUN_STALE_MINUTES: int = int(os.getenv("SCHEDULE_RUN_STALE_MINUTES", "30"))
    # The scheduler pass must end by this (systemd kills it at 300 s). Each
    # model run's time budget is the time left minus the finish margin (one
    # more tool round and the tools-off final reply), capped at
    # TURN_TIME_BUDGET_SECONDS; a run with less than the minimum waits for
    # the next pass
    SCHEDULE_TICK_DEADLINE_SECONDS: int = int(os.getenv("SCHEDULE_TICK_DEADLINE_SECONDS", "270"))
    SCHEDULE_RUN_FINISH_MARGIN_SECONDS: int = int(
        os.getenv("SCHEDULE_RUN_FINISH_MARGIN_SECONDS", "90")
    )
    SCHEDULE_MIN_RUN_SECONDS: int = int(os.getenv("SCHEDULE_MIN_RUN_SECONDS", "60"))
    # Docker image for sandbox (custom image with pre-installed fonts and
    # libraries - see docker/code-sandbox/Dockerfile). The sandbox runs with
    # networking disabled, so every library must be baked into the image;
    # runtime pip installs cannot work.
    CODE_SANDBOX_IMAGE: str = os.getenv("CODE_SANDBOX_IMAGE", "moneypenny-sandbox:local")
    # Per-conversation session reuse (sandbox_sessions.py): container + /work
    # filesystem persist across execute_code calls; pool is per gunicorn worker
    CODE_SANDBOX_MAX_SESSIONS: int = int(os.getenv("CODE_SANDBOX_MAX_SESSIONS", "2"))
    CODE_SANDBOX_SESSION_TTL_SECONDS: int = int(
        os.getenv("CODE_SANDBOX_SESSION_TTL_SECONDS", "900")
    )

    # Inline artifacts (docs/features/artifacts.md): sandboxed HTML/JS the agent
    # shows under its reply
    ARTIFACTS_ENABLED: bool = os.getenv("ARTIFACTS_ENABLED", "true").lower() == "true"
    # One version's HTML - the model writes it, so it is output tokens per edit
    ARTIFACT_MAX_BYTES: int = int(os.getenv("ARTIFACT_MAX_BYTES", "200000"))
    # State an artifact saves through the bridge (ticked items, scores)
    ARTIFACT_STATE_MAX_BYTES: int = int(os.getenv("ARTIFACT_STATE_MAX_BYTES", "50000"))
    # Past this, the agent must update an existing artifact instead
    ARTIFACT_MAX_PER_CONVERSATION: int = int(os.getenv("ARTIFACT_MAX_PER_CONVERSATION", "30"))

    # Autonomous agent settings
    # Timeout for considering an execution "stuck" (used for locking)
    # Executions running longer than this are swept as zombies (marked failed)
    AGENT_EXECUTION_TIMEOUT_MINUTES: int = int(os.getenv("AGENT_EXECUTION_TIMEOUT_MINUTES", "10"))
    # Time-to-live for approval requests in hours (default: 24 hours)
    # Expired approvals are automatically ignored and cleaned up
    AGENT_APPROVAL_TTL_HOURS: int = int(os.getenv("AGENT_APPROVAL_TTL_HOURS", "24"))
    # Maximum agent-to-agent trigger chain length (S5). Cycles are already
    # blocked; this bounds DISTINCT-agent chains (A->B->C->...) so a
    # misconfigured fleet cannot fan out unbounded LLM runs.
    AGENT_MAX_TRIGGER_DEPTH: int = int(os.getenv("AGENT_MAX_TRIGGER_DEPTH", "3"))

    # Regular (non-agent) conversation compaction: bounds the history sent to the
    # LLM on long chats by replacing older turns with a running summary, keeping
    # recent turns verbatim. Non-destructive — the full history stays in the DB
    # for display; only what is sent to the model is compacted.
    CONVERSATION_COMPACTION_ENABLED: bool = (
        os.getenv("CONVERSATION_COMPACTION_ENABLED", "true").lower() == "true"
    )
    # Message count above which compaction kicks in
    CONVERSATION_COMPACTION_THRESHOLD: int = int(
        os.getenv("CONVERSATION_COMPACTION_THRESHOLD", "30")
    )
    # Number of recent messages always kept verbatim (never summarized)
    CONVERSATION_COMPACTION_KEEP_RECENT: int = int(
        os.getenv("CONVERSATION_COMPACTION_KEEP_RECENT", "12")
    )
    # Re-summarize only after the un-summarized middle grows by this many messages,
    # so a summarization LLM call fires roughly every N turns rather than every turn
    CONVERSATION_COMPACTION_RESUMMARIZE_BATCH: int = int(
        os.getenv("CONVERSATION_COMPACTION_RESUMMARIZE_BATCH", "10")
    )
    # Estimated history tokens above which compaction also triggers, regardless
    # of message count - a few huge messages can blow the context long before
    # 30 messages accumulate (June 2026 audit: sports conversations carried
    # p50 211k input tokens per turn). 0 disables the token trigger.
    CONVERSATION_COMPACTION_TOKEN_THRESHOLD: int = int(
        os.getenv("CONVERSATION_COMPACTION_TOKEN_THRESHOLD", "60000")
    )
    # Segmented summary budget (see src/agent/compaction_segments.py): each
    # batch of messages is summarized once into a segment of about this many
    # words; adjacent segments are merged only once the total exceeds the cap.
    # The whole summary is re-sent every compacted turn, so the cap is the
    # per-turn cost knob (~1.4 tokens per word).
    CONVERSATION_COMPACTION_SEGMENT_WORDS: int = int(
        os.getenv("CONVERSATION_COMPACTION_SEGMENT_WORDS", "250")
    )
    CONVERSATION_COMPACTION_SUMMARY_MAX_WORDS: int = int(
        os.getenv("CONVERSATION_COMPACTION_SUMMARY_MAX_WORDS", "2500")
    )

    # Graph recursion limit: max graph steps per request (navigate+screenshot+click = multiple steps)
    # Browser automation needs more headroom than simple tool calls. A floor:
    # get_graph_config raises it so the turn's round backstop always fires first
    AGENT_RECURSION_LIMIT: int = int(os.getenv("AGENT_RECURSION_LIMIT", "50"))

    # Compiled-graph LRU cache: the chat graph is a pure function of its build
    # signature (model, tools, thinking level, ...), so it is compiled once per
    # signature and reused instead of rebuilt on every request. The cache is
    # bounded as a backstop.
    AGENT_GRAPH_CACHE_SIZE: int = int(os.getenv("AGENT_GRAPH_CACHE_SIZE", "64"))

    # Graph self-correction: max consecutive tool error retries before giving up
    AGENT_MAX_TOOL_RETRIES: int = int(os.getenv("AGENT_MAX_TOOL_RETRIES", "2"))

    # Server-side Stop: how often the running turn checks for a stop request
    # (kv flag written by POST /chat/stop, possibly on another worker)
    CANCEL_POLL_INTERVAL_SECONDS: float = float(os.getenv("CANCEL_POLL_INTERVAL_SECONDS", "0.5"))

    # Program self-tuning: the coach proposes changes to its quick actions and instructions.
    # An expired (ignored) suggestion card may be filed again once, this many days later
    SETUP_REOFFER_AFTER_DAYS: int = int(os.getenv("SETUP_REOFFER_AFTER_DAYS", "3"))
    # Declined suggestions remembered per program (newest kept)
    SETUP_DECLINED_MAX: int = int(os.getenv("SETUP_DECLINED_MAX", "50"))
    # The Quick actions sheet's Review: one structured call over the setup and
    # the program chat's latest messages (each cut), at most this many suggestions
    PROGRAM_REVIEW_MESSAGES: int = int(os.getenv("PROGRAM_REVIEW_MESSAGES", "40"))
    PROGRAM_REVIEW_MESSAGE_CHARS: int = int(os.getenv("PROGRAM_REVIEW_MESSAGE_CHARS", "600"))
    PROGRAM_REVIEW_MAX_SUGGESTIONS: int = int(os.getenv("PROGRAM_REVIEW_MAX_SUGGESTIONS", "8"))
    PROGRAM_REVIEW_TIMEOUT_SECONDS: float = float(os.getenv("PROGRAM_REVIEW_TIMEOUT_SECONDS", "60"))
    # High on purpose (Hydrogen's API default): on Nov 16 2026 the instructions
    # review at low left out the new text its suggestion needs in 5 of 6 runs (each
    # then dropped as invalid), medium was no faster or cheaper; this review shares
    # that schema of optional per-kind fields
    PROGRAM_REVIEW_THINKING_LEVEL = "high"

    # Custom instructions (Settings -> AI Instructions): the longest text a user
    # may keep; it rides in every chat's system prompt
    CUSTOM_INSTRUCTIONS_MAX_CHARS: int = int(os.getenv("CUSTOM_INSTRUCTIONS_MAX_CHARS", "8000"))
    # Settings' instructions Review: one structured call over the instructions,
    # the memory bank and the user's latest messages in ordinary chats (each with
    # an excerpt of the reply it answered), at most this many suggestions
    INSTRUCTIONS_REVIEW_THINKING_LEVEL = "high"  # not lower: see PROGRAM_REVIEW_THINKING_LEVEL
    INSTRUCTIONS_REVIEW_MESSAGES: int = int(os.getenv("INSTRUCTIONS_REVIEW_MESSAGES", "60"))
    INSTRUCTIONS_REVIEW_MESSAGE_CHARS: int = int(
        os.getenv("INSTRUCTIONS_REVIEW_MESSAGE_CHARS", "600")
    )
    INSTRUCTIONS_REVIEW_REPLY_CHARS: int = int(os.getenv("INSTRUCTIONS_REVIEW_REPLY_CHARS", "300"))
    INSTRUCTIONS_REVIEW_MAX_SUGGESTIONS: int = int(
        os.getenv("INSTRUCTIONS_REVIEW_MAX_SUGGESTIONS", "8")
    )

    # Turn budgets (docs/architecture/agent-graph.md): a turn stops on its
    # running cost, its time, a loop or the round backstop - whichever comes
    # first - and ends with one tools-off answer. Replaced the 6-round cap after
    # the Nov 9 2026 eval A/B (judge 4.67 vs 4.50, cost +22%).
    # Running cost of the turn's model calls, in USD (typical turns: $0.02-0.05),
    # without the first call's reading of the conversation
    TURN_COST_LIMIT_USD: float = float(os.getenv("TURN_COST_LIMIT_USD", "0.40"))
    # Wall-clock budget of the tool loop (well under CHAT_TIMEOUT_SECONDS)
    TURN_TIME_BUDGET_SECONDS: float = float(os.getenv("TURN_TIME_BUDGET_SECONDS", "240"))
    # The one "wrap up now" notice, at this share of the time budget
    TURN_WRAP_UP_FRACTION: float = float(os.getenv("TURN_WRAP_UP_FRACTION", "0.8"))
    # Backstop against runaways only (a deep-research subagent keeps its own cap)
    TURN_MAX_TOOL_ROUNDS: int = int(os.getenv("TURN_MAX_TOOL_ROUNDS", "20"))
    # One batching hint on the tool result after this round, no pressure to
    # finish (the Nov 9 2026 A/B: without it the model drip-fed lookups); 0 = off
    TURN_BATCHING_HINT_ROUND: int = int(os.getenv("TURN_BATCHING_HINT_ROUND", "3"))
    # An identical call that failed this many times is blocked from then on
    TURN_LOOP_BLOCK_AFTER: int = int(os.getenv("TURN_LOOP_BLOCK_AFTER", "2"))
    # A byte-identical repeat result at least this long gets an "unchanged" note
    TURN_DUPLICATE_RESULT_MIN_CHARS: int = int(os.getenv("TURN_DUPLICATE_RESULT_MIN_CHARS", "2000"))

    # Within one turn, every ToolMessage is re-sent to the LLM on each loop
    # iteration. Once the model has consumed a result (one chat call after the
    # tool ran), older results are aged: multimodal content (fetched PDFs/
    # images, screenshots - easily 30K+ tokens each) becomes a stub, and long
    # text results are truncated to this many chars. 0 disables aging.
    AGENT_AGED_TOOL_RESULT_MAX_CHARS: int = int(
        os.getenv("AGENT_AGED_TOOL_RESULT_MAX_CHARS", "2000")
    )
    # Consumed results are aged only while the turn's tool results exceed this
    # many chars (a file or image counts as 20,000), oldest first: a briefing's
    # calendar, a task list or a file compared with a second one stay whole,
    # research loops are still trimmed (Dec 9 2026). 0 ages every consumed result.
    AGENT_TOOL_RESULTS_BUDGET_CHARS: int = int(
        os.getenv("AGENT_TOOL_RESULTS_BUDGET_CHARS", "60000")
    )

    # How long a restored Garmin Connect session is reused before being rebuilt.
    # Rebuilding costs two extra HTTP round trips to Garmin (profile + settings
    # are re-fetched on every login), so a per-call rebuild dominated the
    # latency of any turn that read several Garmin endpoints. A reconnect
    # invalidates cached sessions immediately regardless of this TTL, because
    # every lookup fingerprints the stored token.
    GARMIN_SESSION_TTL_SECONDS: int = int(os.getenv("GARMIN_SESSION_TTL_SECONDS", "900"))

    # Gunicorn worker recycling: restart workers after N requests to prevent memory leaks
    GUNICORN_MAX_REQUESTS: int = int(os.getenv("GUNICORN_MAX_REQUESTS", "1000"))
    GUNICORN_MAX_REQUESTS_JITTER: int = int(os.getenv("GUNICORN_MAX_REQUESTS_JITTER", "50"))

    # Transient failure retry settings
    # Maximum retries for transient failures (network errors, rate limits)
    AGENT_MAX_RETRIES: int = int(os.getenv("AGENT_MAX_RETRIES", "3"))
    # Retries inside the Gemini SDK per chat-model call. Its default backoff
    # spent ~40 s on a model that was down (Aug 27 2026), times every
    # AGENT_MAX_RETRIES attempt; with_retry handles transient errors anyway.
    AGENT_MODEL_SDK_MAX_RETRIES: int = int(os.getenv("AGENT_MODEL_SDK_MAX_RETRIES", "1"))
    # Longest silence a Gemini call may have (S5). The SDK applies it per read,
    # so a streamed answer is never cut while chunks arrive; it ends stalls
    # (Oct 2026: a 561 s turn produced 318 tokens). The slowest real call -
    # a 14k-token answer - took 114 s, the grounding verifier at most 9 s.
    GEMINI_REQUEST_TIMEOUT_SECONDS: float = float(
        os.getenv("GEMINI_REQUEST_TIMEOUT_SECONDS", "180")
    )
    # Initial retry delay in seconds (doubles with each retry)
    AGENT_RETRY_BASE_DELAY_SECONDS: float = float(
        os.getenv("AGENT_RETRY_BASE_DELAY_SECONDS", "1.0")
    )
    # Maximum retry delay cap in seconds
    AGENT_RETRY_MAX_DELAY_SECONDS: float = float(os.getenv("AGENT_RETRY_MAX_DELAY_SECONDS", "30.0"))

    # History enrichment: gap threshold for "session resumed" markers (hours)
    HISTORY_SESSION_GAP_HOURS: int = int(os.getenv("HISTORY_SESSION_GAP_HOURS", "4"))

    # Memory defragmentation settings
    # Automated nightly job consolidates and cleans up memories using LLM
    MEMORY_DEFRAG_THRESHOLD: int = int(
        os.getenv("MEMORY_DEFRAG_THRESHOLD", "30")
    )  # Only defrag users with >= this many memories
    # The nightly defrag waits on nobody: Gemini's half-price Flex tier
    # (src/agent/flex.py; Carbon on Flex answered in 5-9 s, Nov 17 2026)
    MEMORY_DEFRAG_FLEX = True
    # Deletes are soft: rows stay for this long so a bad defrag run or an
    # unwanted LLM delete can be recovered before the nightly purge.
    MEMORY_SOFT_DELETE_RETENTION_DAYS: int = int(
        os.getenv("MEMORY_SOFT_DELETE_RETENTION_DAYS", "7")
    )
    # Saved documents (document memory, Nov 24 2026): a per-user library the
    # chat context lists every turn, so both caps bound the per-turn cost and
    # the storage. A deleted (or expired) document is restorable this long.
    DOCUMENTS_MAX_ENTRIES: int = int(os.getenv("DOCUMENTS_MAX_ENTRIES", "50"))
    DOCUMENTS_MAX_TOTAL_BYTES: int = int(
        os.getenv("DOCUMENTS_MAX_TOTAL_BYTES", str(200 * BYTES_PER_MB))
    )
    DOCUMENTS_SOFT_DELETE_RETENTION_DAYS: int = int(
        os.getenv("DOCUMENTS_SOFT_DELETE_RETENTION_DAYS", "30")
    )
    DOCUMENT_TITLE_MAX_CHARS: int = int(os.getenv("DOCUMENT_TITLE_MAX_CHARS", "80"))
    DOCUMENT_SUMMARY_MAX_CHARS: int = int(os.getenv("DOCUMENT_SUMMARY_MAX_CHARS", "300"))
    DOCUMENT_USE_FOR_MAX_CHARS: int = int(os.getenv("DOCUMENT_USE_FOR_MAX_CHARS", "200"))
    DOCUMENTS_MAX_OPS_PER_CALL: int = int(os.getenv("DOCUMENTS_MAX_OPS_PER_CALL", "5"))

    # Topic notes (docs/features/topic-notes.md): looked up on demand, never
    # listed in the prompt, so the caps bound one opened note, not every turn
    NOTES_MAX_ENTRIES: int = int(os.getenv("NOTES_MAX_ENTRIES", "300"))
    NOTES_SOFT_DELETE_RETENTION_DAYS: int = int(os.getenv("NOTES_SOFT_DELETE_RETENTION_DAYS", "30"))
    NOTES_MAX_OPS_PER_CALL: int = int(os.getenv("NOTES_MAX_OPS_PER_CALL", "5"))
    NOTES_SEARCH_MAX_RESULTS: int = int(os.getenv("NOTES_SEARCH_MAX_RESULTS", "8"))
    NOTE_TITLE_MAX_CHARS: int = int(os.getenv("NOTE_TITLE_MAX_CHARS", "80"))
    NOTE_BODY_MAX_CHARS: int = int(os.getenv("NOTE_BODY_MAX_CHARS", "4000"))
    NOTE_DECISION_MAX_CHARS: int = int(os.getenv("NOTE_DECISION_MAX_CHARS", "500"))
    NOTE_MAX_DECISIONS: int = int(os.getenv("NOTE_MAX_DECISIONS", "50"))
    # Current facts shown with an opened note: memories, and one program value's length
    NOTE_MAX_MEMORIES: int = int(os.getenv("NOTE_MAX_MEMORIES", "8"))
    NOTE_FACT_MAX_CHARS: int = int(os.getenv("NOTE_FACT_MAX_CHARS", "1500"))
    NOTE_FACTS_MAX_CHARS: int = int(os.getenv("NOTE_FACTS_MAX_CHARS", "12000"))
    # How long a new chat's first turn waits for the line naming its note
    NOTE_HINT_TIMEOUT_SECONDS: float = float(os.getenv("NOTE_HINT_TIMEOUT_SECONDS", "1.5"))
    # The similarity from which a first message is about a note, per embedding
    # model (no entry: no line). Dec 23 2026, 20 notes against 59 chat titles:
    # 0.65 kept 22 of 25 right ones and named a wrong note in 2 of 34 other
    # chats (0.6: 23 and 11, 0.7: 16 and 0)
    NOTE_HINT_SIMILARITY: ClassVar[dict[str, float]] = {
        "gemini-embedding-001": float(os.getenv("NOTE_HINT_MIN_SIMILARITY", "0.65")),
    }

    # Projects (Nov 2026): folders of chats with their own instructions, memory
    # and documents. A project chat's turn carries all of the project's memory
    # and documents (no tiering), so the caps bound its per-turn cost; the
    # instructions cap is half the personal one, since long blocks get ignored.
    PROJECTS_MAX_PER_USER: int = int(os.getenv("PROJECTS_MAX_PER_USER", "30"))
    PROJECT_NAME_MAX_CHARS: int = int(os.getenv("PROJECT_NAME_MAX_CHARS", "60"))
    PROJECT_INSTRUCTIONS_MAX_CHARS: int = int(os.getenv("PROJECT_INSTRUCTIONS_MAX_CHARS", "4000"))
    PROJECT_MEMORY_MAX_ENTRIES: int = int(os.getenv("PROJECT_MEMORY_MAX_ENTRIES", "60"))
    PROJECT_DOCUMENTS_MAX_ENTRIES: int = int(os.getenv("PROJECT_DOCUMENTS_MAX_ENTRIES", "20"))
    PROJECT_MAX_OPS_PER_CALL: int = int(os.getenv("PROJECT_MAX_OPS_PER_CALL", "5"))

    # Memories created or updated this recently are read-only to the defrag
    # job: it was deleting fresh "remember this" writes within days.
    MEMORY_DEFRAG_GRACE_DAYS: int = int(os.getenv("MEMORY_DEFRAG_GRACE_DAYS", "14"))

    # Pagination settings
    # Client requests appropriate size based on viewport; these are server-side limits
    CONVERSATIONS_DEFAULT_PAGE_SIZE: int = int(os.getenv("CONVERSATIONS_DEFAULT_PAGE_SIZE", "30"))
    CONVERSATIONS_MAX_PAGE_SIZE: int = int(os.getenv("CONVERSATIONS_MAX_PAGE_SIZE", "100"))
    MESSAGES_DEFAULT_PAGE_SIZE: int = int(os.getenv("MESSAGES_DEFAULT_PAGE_SIZE", "50"))
    MESSAGES_MAX_PAGE_SIZE: int = int(os.getenv("MESSAGES_MAX_PAGE_SIZE", "200"))
    # Cross-device sync: changed conversations per cursor-sync response (the
    # client pages on while has_more); bounds a device back from a long sleep
    SYNC_CHANGES_PAGE_SIZE: int = int(os.getenv("SYNC_CHANGES_PAGE_SIZE", "500"))

    # Search settings
    SEARCH_MAX_QUERY_LENGTH: int = int(os.getenv("SEARCH_MAX_QUERY_LENGTH", "200"))
    SEARCH_MAX_LIMIT: int = int(os.getenv("SEARCH_MAX_LIMIT", "50"))

    # Todoist integration
    TODOIST_CLIENT_ID: str = os.getenv("TODOIST_CLIENT_ID", "")
    TODOIST_CLIENT_SECRET: str = os.getenv("TODOIST_CLIENT_SECRET", "")
    TODOIST_REDIRECT_URI: str = os.getenv(
        "TODOIST_REDIRECT_URI", "http://localhost:5173/auth/todoist/callback"
    )
    TODOIST_API_TIMEOUT_SECONDS: int = int(
        os.getenv("TODOIST_API_TIMEOUT_SECONDS", "10")
    )  # seconds
    TODOIST_API_BASE_URL: str = "https://api.todoist.com/api/v1"

    # Google Calendar Integration
    GOOGLE_CALENDAR_CLIENT_ID: str = os.getenv("GOOGLE_CALENDAR_CLIENT_ID", "")
    GOOGLE_CALENDAR_CLIENT_SECRET: str = os.getenv("GOOGLE_CALENDAR_CLIENT_SECRET", "")
    GOOGLE_CALENDAR_REDIRECT_URI: str = os.getenv(
        "GOOGLE_CALENDAR_REDIRECT_URI", "http://localhost:5173"
    )
    GOOGLE_CALENDAR_API_TIMEOUT_SECONDS: int = int(
        os.getenv("GOOGLE_CALENDAR_API_TIMEOUT_SECONDS", "10")
    )
    # A longer list_events range comes without event details. A week and a day:
    # a week across a clock change, or named by its two end dates, stays whole
    GOOGLE_CALENDAR_DETAILED_MAX_DAYS = 8
    GOOGLE_CALENDAR_API_BASE_URL: str = "https://www.googleapis.com/calendar/v3"
    GOOGLE_OAUTH_TOKEN_URL: str = "https://oauth2.googleapis.com/token"  # noqa: S105 - URL, not a secret
    GOOGLE_USERINFO_URL: str = "https://www.googleapis.com/oauth2/v2/userinfo"

    # Planner Dashboard Caching
    DASHBOARD_CACHE_TTL_SECONDS: int = int(
        os.getenv("DASHBOARD_CACHE_TTL_SECONDS", "300")
    )  # 5 minutes

    # Weather Integration (Yr.no)
    WEATHER_LOCATION: str = os.getenv(
        "WEATHER_LOCATION", ""
    )  # Format: "lat,lon" (e.g., "50.0755,14.4378" for Prague)
    WEATHER_CACHE_TTL_SECONDS: int = int(
        os.getenv("WEATHER_CACHE_TTL_SECONDS", "21600")
    )  # 6 hours (weather doesn't change that often)
    WEATHER_API_TIMEOUT_SECONDS: int = int(
        os.getenv("WEATHER_API_TIMEOUT_SECONDS", "10")
    )  # seconds
    APP_VERSION: str = os.getenv("APP_VERSION", "1.0.0")  # For User-Agent header
    CONTACT_EMAIL: str = os.getenv(
        "CONTACT_EMAIL", "admin@example.com"
    )  # For User-Agent header (Yr.no requirement)

    # Places & Routing (Mapy.com REST API)
    MAPY_CZ_API_KEY: str = os.getenv("MAPY_CZ_API_KEY", "")
    MAPY_API_TIMEOUT_SECONDS: int = int(os.getenv("MAPY_API_TIMEOUT_SECONDS", "10"))  # seconds

    # WhatsApp Cloud API Integration (for autonomous agents)
    # User phone numbers are stored per-user in the database, not here
    WHATSAPP_PHONE_NUMBER_ID: str = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")
    WHATSAPP_ACCESS_TOKEN: str = os.getenv("WHATSAPP_ACCESS_TOKEN", "")
    WHATSAPP_TEMPLATE_NAME: str = os.getenv(
        "WHATSAPP_TEMPLATE_NAME", ""
    )  # Required for first contact
    WHATSAPP_API_TIMEOUT_SECONDS: int = int(
        os.getenv("WHATSAPP_API_TIMEOUT_SECONDS", "10")
    )  # seconds
    WHATSAPP_MAX_MESSAGE_LENGTH: int = int(
        os.getenv("WHATSAPP_MAX_MESSAGE_LENGTH", "1024")
    )  # WhatsApp template body variable limit (1024 chars per variable)
    # Graph API versions expire ~2 years after release (v18.0 ended Jan 26 2026)
    WHATSAPP_API_VERSION: str = "v25.0"
    WHATSAPP_API_BASE_URL: str = "https://graph.facebook.com"

    # Garmin Connect Integration (no API keys needed — uses garth session tokens)
    GARMIN_API_TIMEOUT_SECONDS: int = int(os.getenv("GARMIN_API_TIMEOUT_SECONDS", "15"))

    # Rouvy Integration (no API keys — headless login captures a session cookie,
    # reused for httpx CRUD; password stored encrypted for auto-refresh).
    ROUVY_ACCOUNT_URL: str = os.getenv("ROUVY_ACCOUNT_URL", "https://account.rouvy.com")
    ROUVY_RIDERS_URL: str = os.getenv("ROUVY_RIDERS_URL", "https://riders.rouvy.com")
    ROUVY_LOGIN_TIMEOUT_MS: int = int(os.getenv("ROUVY_LOGIN_TIMEOUT_MS", "45000"))
    ROUVY_HTTP_TIMEOUT_SECONDS: int = int(os.getenv("ROUVY_HTTP_TIMEOUT_SECONDS", "30"))

    # Encryption at rest for OAuth/Garmin tokens (Fernet). Generate with:
    # make token-key. Unset = tokens stored in plaintext (see
    # src/utils/token_crypto.py for the safe rollout order).
    TOKEN_ENCRYPTION_KEY: str = os.getenv("TOKEN_ENCRYPTION_KEY", "")

    # Web Push notifications (VAPID). Generate keys with: make push-keys
    # Push is enabled only when both keys are set.
    VAPID_PRIVATE_KEY: str = os.getenv("VAPID_PRIVATE_KEY", "")
    VAPID_PUBLIC_KEY: str = os.getenv("VAPID_PUBLIC_KEY", "")
    # Contact for the push service (VAPID sub claim), mailto: added automatically
    VAPID_CLAIMS_EMAIL: str = os.getenv("VAPID_CLAIMS_EMAIL", "")
    PUSH_SEND_TIMEOUT_SECONDS: int = int(os.getenv("PUSH_SEND_TIMEOUT_SECONDS", "10"))  # seconds

    @classmethod
    def push_enabled(cls) -> bool:
        """Web push is available when a VAPID key pair is configured."""
        return bool(cls.VAPID_PRIVATE_KEY and cls.VAPID_PUBLIC_KEY)

    # Number of reverse proxies in front of the app whose X-Forwarded-*
    # headers can be trusted (ProxyFix). With 0, forwarded headers are
    # ignored - required when the app is exposed directly, otherwise
    # clients could spoof their IP for rate limiting. Prod runs behind
    # one TLS-terminating proxy, hence the default of 1.
    TRUSTED_PROXY_COUNT: int = int(os.getenv("TRUSTED_PROXY_COUNT", "1"))

    # Rate limiting settings
    # Enable/disable rate limiting (disabled in development by default)
    RATE_LIMITING_ENABLED: bool = os.getenv("RATE_LIMITING_ENABLED", "true").lower() == "true"
    # Storage backend: "sqlite://" (counters shared by all workers in
    # RATE_LIMIT_DB_PATH), "memory://" (per worker, reset on reload), or
    # "redis://"/"memcached://"
    RATE_LIMIT_STORAGE_URI: str = os.getenv("RATE_LIMIT_STORAGE_URI", "sqlite://")
    # Rate-limit counters for sqlite:// - its own file, so counter writes never
    # wait on the main database's write lock (relative to the project root)
    RATE_LIMIT_DB_PATH: Path = BASE_DIR / os.getenv("RATE_LIMIT_DB_PATH", "ratelimits.db")

    # Default rate limits (format: "count per period" e.g., "100 per hour", "10 per minute")
    # These apply to authenticated endpoints by default
    RATE_LIMIT_DEFAULT: str = os.getenv("RATE_LIMIT_DEFAULT", "200 per minute")

    # Specific endpoint rate limits (stricter for sensitive/expensive operations)
    # Authentication - stricter to prevent brute force
    RATE_LIMIT_AUTH: str = os.getenv("RATE_LIMIT_AUTH", "10 per minute")
    # Chat endpoints - moderate to prevent runaway clients while allowing normal use
    RATE_LIMIT_CHAT: str = os.getenv("RATE_LIMIT_CHAT", "30 per minute")
    # Conversation list/get - generous for normal browsing
    RATE_LIMIT_CONVERSATIONS: str = os.getenv("RATE_LIMIT_CONVERSATIONS", "60 per minute")
    # File downloads - generous but capped to prevent abuse
    RATE_LIMIT_FILES: str = os.getenv("RATE_LIMIT_FILES", "120 per minute")

    @classmethod
    def _langdetect_language_errors(cls) -> list[str]:
        from langdetect.detector_factory import PROFILES_DIRECTORY  # noqa: PLC0415 - only validation needs it

        if len(cls.LANGDETECT_LANGUAGES) < 2:
            return ["LANGDETECT_LANGUAGES needs at least two language codes (e.g. cs,en)"]
        unknown = [
            code
            for code in cls.LANGDETECT_LANGUAGES
            if not (Path(PROFILES_DIRECTORY) / code).is_file()
        ]
        if unknown:
            return [
                f"LANGDETECT_LANGUAGES has codes with no langdetect profile: {', '.join(unknown)}"
            ]
        return []

    @classmethod
    def _token_encryption_key_errors(cls) -> list[str]:
        """Without a valid key, OAuth tokens and the Rouvy password are stored in plaintext."""
        from cryptography.fernet import Fernet  # noqa: PLC0415 - only validation needs it

        hint = "Generate one with: make token-key"
        if not cls.TOKEN_ENCRYPTION_KEY:
            return [f"TOKEN_ENCRYPTION_KEY is required in production. {hint}"]
        try:
            Fernet(cls.TOKEN_ENCRYPTION_KEY.encode())
        except ValueError:
            return [f"TOKEN_ENCRYPTION_KEY is not a valid Fernet key. {hint}"]
        return []

    @classmethod
    def _production_auth_errors(cls) -> list[str]:
        """Auth settings production can't run without (development skips auth)."""
        errors: list[str] = []
        if not cls.GOOGLE_CLIENT_ID:
            errors.append(
                "GOOGLE_CLIENT_ID is required in production. "
                "Set up OAuth at https://console.cloud.google.com/apis/credentials "
                "or set FLASK_ENV=development to skip authentication"
            )
        if not cls.ALLOWED_EMAILS:
            errors.append(
                "ALLOWED_EMAILS is required in production. "
                "Set a comma-separated list of allowed email addresses "
                "or set FLASK_ENV=development to skip authentication"
            )
        errors.extend(cls._jwt_secret_errors())
        return errors

    @classmethod
    def _jwt_secret_errors(cls) -> list[str]:
        if cls.JWT_SECRET_KEY == "dev-secret-change-me":  # noqa: S105 - detecting the placeholder
            return [
                "JWT_SECRET_KEY must be set to a secure random value in production. "
                'Generate one with: python -c "import secrets; print(secrets.token_hex(32))"'
            ]
        if len(cls.JWT_SECRET_KEY) < 32:
            return [
                f"JWT_SECRET_KEY must be at least 32 characters for security (got {len(cls.JWT_SECRET_KEY)}). "
                'Generate a secure key with: python -c "import secrets; print(secrets.token_hex(32))"'
            ]
        return []

    @classmethod
    def retention_errors(cls) -> list[str]:
        """Retention windows below one day: every attachment, trashed chat or
        deleted memory would count as expired at once (codebase review, Dec 18 2026)."""
        names = (
            "VIDEO_RETENTION_DAYS",
            "IMAGE_RETENTION_DAYS",
            "FILE_RETENTION_DAYS",
            "TRASH_RETENTION_DAYS",
            "MEMORY_SOFT_DELETE_RETENTION_DAYS",
            "DOCUMENTS_SOFT_DELETE_RETENTION_DAYS",
            "NOTES_SOFT_DELETE_RETENTION_DAYS",
        )
        return [
            f"{name} must be at least 1 day, got {getattr(cls, name)}"
            for name in names
            if getattr(cls, name) < 1
        ]

    @classmethod
    def _upload_limit_errors(cls) -> list[str]:
        errors: list[str] = []
        if cls.MAX_FILE_SIZE_BYTES < 1:
            errors.append(f"MAX_FILE_SIZE_BYTES must be positive, got {cls.MAX_FILE_SIZE_BYTES}")

        if cls.MAX_VIDEO_FILE_SIZE_BYTES < 1:
            errors.append(
                f"MAX_VIDEO_FILE_SIZE_BYTES must be positive, got {cls.MAX_VIDEO_FILE_SIZE_BYTES}"
            )

        # Base64 inflates ~4/3; at least one max-size video must fit in a request,
        # or Werkzeug rejects with a bare 413 before friendly validation runs
        if cls.MAX_REQUEST_SIZE_BYTES < cls.MAX_VIDEO_FILE_SIZE_BYTES * 1.4:
            errors.append(
                f"MAX_REQUEST_SIZE_BYTES ({cls.MAX_REQUEST_SIZE_BYTES}) must be at least 1.4x "
                f"MAX_VIDEO_FILE_SIZE_BYTES ({cls.MAX_VIDEO_FILE_SIZE_BYTES}) to fit a base64-encoded video"
            )

        if cls.MAX_FILES_PER_MESSAGE < 1:
            errors.append(
                f"MAX_FILES_PER_MESSAGE must be at least 1, got {cls.MAX_FILES_PER_MESSAGE}"
            )
        return errors

    @classmethod
    def _enum_setting_errors(cls) -> list[str]:
        """Settings that must name one of a fixed set of values."""
        errors: list[str] = []
        if cls.COST_CURRENCY not in cls.CURRENCY_RATES:
            valid_currencies = ", ".join(sorted(cls.CURRENCY_RATES.keys()))
            errors.append(
                f"COST_CURRENCY '{cls.COST_CURRENCY}' is not supported. "
                f"Valid currencies: {valid_currencies}"
            )

        valid_log_levels = {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}
        if cls.LOG_LEVEL not in valid_log_levels:
            errors.append(
                f"LOG_LEVEL '{cls.LOG_LEVEL}' is not valid. "
                f"Valid levels: {', '.join(sorted(valid_log_levels))}"
            )
        return errors

    @classmethod
    def _timezone_errors(cls) -> list[str]:
        """APP_TIMEZONE must name a zone in the IANA database."""
        try:
            ZoneInfo(cls.APP_TIMEZONE)
        except ZoneInfoNotFoundError, ValueError:
            return [
                f"APP_TIMEZONE '{cls.APP_TIMEZONE}' is not a valid IANA timezone "
                "(e.g. 'Europe/Prague', 'UTC')"
            ]
        return []

    @classmethod
    def provider_credentials_ok(cls, provider: str) -> bool:
        """Whether a model provider has complete credentials. An empty key is
        never passed to an SDK (it would fall back to ambient credentials)."""
        if provider == "gemini":
            return bool(cls.GEMINI_API_KEY)
        if provider == "openai":
            return cls.FOUNDRY_ENDPOINT.startswith("https://") and bool(cls.FOUNDRY_API_KEY)
        return False

    @classmethod
    def validate(cls) -> list[str]:
        """Validate required configuration. Returns list of errors with clear guidance."""
        errors: list[str] = []

        # Always required: credentials for at least one model provider
        if not any(cls.provider_credentials_ok(p) for p in ("gemini", "openai")):
            errors.append(
                "No model provider configured: set GEMINI_API_KEY (https://ai.google.dev/) "
                "or FOUNDRY_ENDPOINT (https://...) and FOUNDRY_API_KEY in .env"
            )

        if not cls.is_development():
            errors.extend(cls._production_auth_errors())
            errors.extend(cls._token_encryption_key_errors())

        errors.extend(cls._langdetect_language_errors())

        if cls.PORT < 1 or cls.PORT > 65535:
            errors.append(f"PORT must be between 1 and 65535, got {cls.PORT}")

        errors.extend(cls._upload_limit_errors())
        errors.extend(cls.retention_errors())
        errors.extend(cls._enum_setting_errors())
        errors.extend(cls._timezone_errors())
        return errors
