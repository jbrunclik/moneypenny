import base64
import hashlib
import json
import sys
import uuid
from logging import Logger
from pathlib import Path
from urllib.parse import urlsplit

from apiflask import APIFlask
from flask import Response, g, render_template, request, send_from_directory
from werkzeug.middleware.proxy_fix import ProxyFix

from src.agent.dev_scheduler import start_dev_scheduler
from src.api.errors import APIError, ErrorCode, is_retryable
from src.api.rate_limiting import init_rate_limiting
from src.api.routes import register_blueprints
from src.config import Config
from src.db.models import check_database_connectivity, db
from src.services.announcements import post_pending_announcements
from src.utils.assets import collect_entry_css
from src.utils.logging import get_logger, set_request_id, setup_logging
from src.utils.malloc_trim import start_malloc_trimmer
from src.utils.memory_profile import install_memory_profiler

# The page's theme, set before anything paints: the app's own script runs too
# late for that, and a light page flashed dark first. Keys and attribute as in
# web/src/utils/theme.ts. The CSP allows exactly this text.
THEME_SCRIPT = (
    "try{var s=localStorage.getItem('ai-chatbot-color-scheme')}catch(e){}"
    "if(s==='light'||(s!=='dark'&&!matchMedia('(prefers-color-scheme: dark)').matches))"
    "document.documentElement.setAttribute('data-theme','light')"
)
_THEME_SCRIPT_HASH = base64.b64encode(hashlib.sha256(THEME_SCRIPT.encode()).digest()).decode()

# Production CSP (S10). Notes on the non-obvious sources:
# - script-src/frame-src/connect-src accounts.google.com: Google Identity Services
# - style-src 'unsafe-inline': KaTeX and the GSI client inject inline styles
# - img-src data:/blob:: thumbnails, generated images; googleusercontent: Google
#   profile photos. No other https: an external markdown image could carry
#   conversation data out (the markdown renderer turns those into links)
_CSP_POLICY = "; ".join(
    [
        "default-src 'self'",
        f"script-src 'self' 'sha256-{_THEME_SCRIPT_HASH}' https://accounts.google.com",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https://*.googleusercontent.com",
        "font-src 'self' data:",
        # blob:: video attachments play from object URLs (authenticated fetch)
        "media-src 'self' blob:",
        "connect-src 'self' https://accounts.google.com",
        # Push service worker registered from /sw.js
        "worker-src 'self'",
        # 'self': the sandboxed artifact frame (/artifact-frame)
        "frame-src https://accounts.google.com 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
    ]
)


# The artifact frame's own policy (docs/features/artifacts.md): an opaque-origin
# sandbox with scripts but no network, no forms, no navigation of the app, and
# only embeddable by the app itself. Inline scripts are the artifact's own code.
# {origin}: the app's own origin, named explicitly and NEVER as 'self'. In an
# opaque-origin sandbox WebKit matches nothing against 'self' for scripts, yet
# lets images from any origin through on it (Oct 11 2026 probe); an explicit
# origin is enforced correctly by WebKit and Chromium.
_FRAME_CSP_DIRECTIVES: tuple[tuple[str, str], ...] = (
    # allow-modals: an artifact's own Print button (window.print) - and so
    # alert/confirm - work; the opaque origin and no-network lock stay
    ("sandbox", "allow-scripts allow-modals"),
    ("default-src", "'none'"),
    ("script-src", "{origin} 'unsafe-inline'"),
    ("style-src", "{origin} 'unsafe-inline'"),
    ("img-src", "{origin} data: blob:"),
    ("font-src", "{origin} data:"),
    ("connect-src", "'none'"),
    ("form-action", "'none'"),
    ("base-uri", "'none'"),
    ("frame-ancestors", "'self'"),
)
# Dev mode loads the frame entry from the Vite dev server (with HMR)
_FRAME_CSP_DEV_EXTRAS = {
    "script-src": "http://localhost:5173",
    "style-src": "http://localhost:5173",
    "connect-src": "ws://localhost:5173",
}


_FRAME_ENTRY = "src/artifact/frame.ts"


def _public_origin() -> str | None:
    """scheme://host[:port] of Config.APP_URL, or None when it is not set."""
    parsed = urlsplit(Config.APP_URL)
    return f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else None


def build_frame_csp(dev_mode: bool, origin: str) -> str:
    """The artifact frame's Content-Security-Policy (`origin`: the app's)."""
    parts = []
    for name, template in _FRAME_CSP_DIRECTIVES:
        value = template.format(origin=origin)
        extra = _FRAME_CSP_DEV_EXTRAS.get(name) if dev_mode else None
        if extra:
            value = extra if value == "'none'" else f"{value} {extra}"
        parts.append(f"{name} {value}")
    return "; ".join(parts)


def apply_proxy_fix(app: APIFlask) -> None:
    """Wrap the WSGI app with ProxyFix for TRUSTED_PROXY_COUNT proxies."""
    if Config.TRUSTED_PROXY_COUNT <= 0:
        return

    app.wsgi_app = ProxyFix(  # type: ignore[method-assign]
        app.wsgi_app,
        x_for=Config.TRUSTED_PROXY_COUNT,
        x_proto=Config.TRUSTED_PROXY_COUNT,
        x_host=Config.TRUSTED_PROXY_COUNT,
    )


def _register_request_logging(app: APIFlask, logger: Logger) -> None:
    """Give every request an id and log requests and responses."""

    # Request ID middleware - must be before blueprints
    @app.before_request
    def add_request_id() -> None:
        """Generate and store request ID for correlation."""
        request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
        set_request_id(request_id)
        g.request_id = request_id

    # Log all requests
    @app.before_request
    def log_request() -> None:
        """Log incoming requests."""
        logger.info(
            "Incoming request",
            extra={
                "method": request.method,
                "path": request.path,
                "remote_addr": request.remote_addr,
                "user_agent": request.headers.get("User-Agent", ""),
            },
        )

    # Log responses
    @app.after_request
    def log_response(response: Response) -> Response:
        """Log outgoing responses."""
        logger.info(
            "Outgoing response",
            extra={
                "method": request.method,
                "path": request.path,
                "status_code": response.status_code,
                "content_length": response.content_length,
            },
        )
        return response


def _register_security_headers(app: APIFlask) -> None:
    """Add the security headers (and the production CSP) to every response."""

    # Security headers (S10). No CORS headers are set anywhere on purpose:
    # the API is same-origin only, and the browser's default policy blocks
    # cross-origin reads without Access-Control-Allow-Origin.
    @app.after_request
    def add_security_headers(response: Response) -> Response:
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        # geolocation=(self): the app reads device location for location sharing
        headers.setdefault("Permissions-Policy", "camera=(), geolocation=(self), microphone=(self)")
        # same-origin-allow-popups keeps the Google sign-in popup flow working
        headers.setdefault("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
        # HSTS only over TLS (directly or behind the reverse proxy)
        if request.is_secure or request.headers.get("X-Forwarded-Proto") == "https":
            headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        # The sandboxed artifact frame has an opaque ("null") origin, so its
        # module script and fonts are cross-origin CORS fetches. Built assets
        # are public, hashed bundle files (no user data, no credentials).
        if request.path.startswith("/static/assets/"):
            headers["Access-Control-Allow-Origin"] = "*"
        # CSP only outside dev mode - the Vite dev server needs localhost
        # scripts and HMR websockets that the production policy forbids
        if not Config.is_development():
            headers.setdefault("Content-Security-Policy", _CSP_POLICY)
        return response


def _register_error_processor(app: APIFlask) -> None:
    """Return every HTTP error in the API's standard error format."""

    # Custom error processor to return our standardized error format
    # APIFlask calls this for all HTTPError exceptions (including APIError)
    @app.error_processor
    def custom_error_processor(error):  # type: ignore[no-untyped-def]
        """Process errors and return our custom error format.

        For APIError (our custom class), the error data is in extra_data.
        For standard HTTPError, we wrap the message in our format.
        """
        if isinstance(error, APIError):
            # Our custom error - extra_data already has the correct format
            return error.extra_data, error.status_code, error.headers or {}

        # Standard HTTPError - wrap in our format
        # Map status codes to appropriate error codes
        status_to_code = {
            400: ErrorCode.VALIDATION_ERROR,
            401: ErrorCode.AUTH_REQUIRED,
            403: ErrorCode.AUTH_FORBIDDEN,
            404: ErrorCode.NOT_FOUND,
            413: ErrorCode.PAYLOAD_TOO_LARGE,
            429: ErrorCode.RATE_LIMITED,
            500: ErrorCode.SERVER_ERROR,
            502: ErrorCode.EXTERNAL_SERVICE_ERROR,
            503: ErrorCode.SERVICE_UNAVAILABLE,
            504: ErrorCode.TIMEOUT,
        }
        code = status_to_code.get(error.status_code, ErrorCode.SERVER_ERROR)

        return (
            {
                "error": {
                    "code": code.value,
                    "message": error.message or "An error occurred",
                    "retryable": is_retryable(code),
                }
            },
            error.status_code,
            error.headers or {},
        )


def _load_vite_manifest(app: APIFlask, logger: Logger) -> dict[str, dict[str, str | list[str]]]:
    """The production build's Vite manifest, or {} when there is none (dev, unbuilt)."""
    # Load Vite manifest for production builds
    vite_manifest: dict[str, dict[str, str | list[str]]] = {}
    manifest_path = Path(app.static_folder or "static") / "assets" / ".vite" / "manifest.json"
    if manifest_path.exists():
        try:
            with open(manifest_path) as f:
                vite_manifest = json.load(f)
        except (json.JSONDecodeError, OSError) as e:
            logger.error(  # noqa: TRY400 - the error names what is wrong with the file
                "Failed to load Vite manifest",
                extra={"path": str(manifest_path), "error": str(e)},
            )
    return vite_manifest


def app_version_from_manifest(vite_manifest: dict[str, dict[str, str | list[str]]]) -> str | None:
    """The app version: the main JS bundle's whole hash from the manifest.

    "assets/main-y-VVsbiY.js" -> "y-VVsbiY". The hash may hold "-" anywhere -
    splitting on the last one gave "" for main-QL6ZQxq-.js (Nov 11 2026) and
    switched the clients' stale-bundle checks off.
    """
    js_file = str(vite_manifest.get("src/main.ts", {}).get("file", "")) if vite_manifest else ""
    name = js_file.rsplit("/", 1)[-1]
    if not (name.startswith("main-") and name.endswith(".js")):
        return None
    return name.removeprefix("main-").removesuffix(".js") or None


def _register_page_routes(
    app: APIFlask,
    logger: Logger,
    vite_manifest: dict[str, dict[str, str | list[str]]],
    app_version: str | None,
) -> None:
    """The HTML pages, the service worker and static files."""
    _register_app_shell(app, logger, vite_manifest, app_version)
    _register_artifact_frame(app, logger, vite_manifest)

    @app.route("/privacy")
    def privacy_policy() -> str:
        return render_template("privacy.html")

    # Serve static files
    @app.route("/<path:path>")
    def static_files(path: str) -> Response:
        return send_from_directory(app.static_folder or "static", path)


def _register_app_shell(
    app: APIFlask,
    logger: Logger,
    vite_manifest: dict[str, dict[str, str | list[str]]],
    app_version: str | None,
) -> None:
    """The app's page and its push service worker."""

    @app.route("/")
    def index() -> Response | tuple[str, int]:
        logger.debug("Rendering index page")
        js_file: str | None = None
        css_files: list[str] = []

        # In development mode, always use Vite dev server (ignore manifest)
        dev_mode = Config.is_development()

        if not dev_mode:
            # Production: require manifest and use hashed filenames
            if not vite_manifest:
                logger.error("Vite manifest not found in production mode")
                return "Frontend not built. Run 'make build' first.", 500
            main_entry = vite_manifest.get("src/main.ts", {})
            js_file = str(main_entry.get("file")) if main_entry.get("file") else None
            css_files = collect_entry_css(vite_manifest, "src/main.ts")
            logger.debug(
                "Loaded production assets",
                extra={"js_file": js_file, "css_files": css_files, "app_version": app_version},
            )

        # no-cache, NOT immutable: without an explicit Cache-Control, iOS
        # Safari heuristically caches the HTML and keeps referencing OLD
        # hashed bundles for hours after a deploy (bit us repeatedly during
        # mobile-fix iteration, Aug 2026). Assets themselves are hashed and
        # safe to cache; the HTML that names them must always revalidate.
        response = Response(
            render_template(
                "index.html",
                js_file=js_file,
                css_files=css_files,
                dev_mode=dev_mode,
                app_version=app_version,
                theme_script=THEME_SCRIPT,
            )
        )
        response.headers["Cache-Control"] = "no-cache"
        return response

    @app.route("/sw.js")
    def service_worker() -> Response:
        """Serve the push service worker from the site root.

        A service worker's max scope is its URL's directory - served from
        /static/assets/ it could never control "/", so it gets its own
        root-level route. The file is copied verbatim from web/public/ by
        the Vite build.
        """
        response = send_from_directory(app.static_folder or "static", "assets/sw.js")
        response.headers["Content-Type"] = "text/javascript"
        # The worker is tiny; let browsers re-check it on each load so
        # updates roll out immediately
        response.headers["Cache-Control"] = "no-cache"
        return response


def _register_artifact_frame(
    app: APIFlask, logger: Logger, vite_manifest: dict[str, dict[str, str | list[str]]]
) -> None:
    """The sandboxed page artifacts render in."""

    @app.route("/artifact-frame")
    def artifact_frame() -> Response:
        """The sandboxed page every artifact renders in (same for all of them).

        The chat posts the artifact's HTML in after load; the page itself never
        fetches user data. Its CSP and X-Frame-Options replace the app-wide ones
        (set before add_security_headers, whose setdefault keeps them).
        """
        dev_mode = Config.is_development()
        entry = vite_manifest.get(_FRAME_ENTRY, {})
        js_file = str(entry["file"]) if entry.get("file") else None
        if dev_mode or js_file:
            body = render_template(
                "artifact-frame.html",
                # Starts in the app's theme so the empty frame matches it
                light=request.args.get("theme") == "light",
                dev_mode=dev_mode,
                js_file=js_file,
                css_files=collect_entry_css(vite_manifest, _FRAME_ENTRY),
            )
            response = Response(body)
        else:
            logger.error("Artifact frame entry missing from the Vite manifest")
            response = Response("Frontend not built. Run 'make build' first.", status=500)
        # The configured public origin; else (dev, tests) the request's, which
        # ProxyFix makes the public scheme and host behind the proxy
        origin = _public_origin() or f"{request.scheme}://{request.host}"
        response.headers["Content-Security-Policy"] = build_frame_csp(dev_mode, origin)
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Cache-Control"] = "no-cache"
        return response


def _prepare_process(logger: Logger, *, apply_migrations: bool) -> None:
    """Check the configuration, migrate, and start the per-process helpers."""
    # gunicorn starts the app here, never through main(): refuse to serve with
    # a configuration that main() would reject (e.g. a placeholder JWT secret)
    if not Config.is_testing():
        errors = Config.validate()
        if errors:
            logger.error("Configuration validation failed", extra={"errors": errors})
            raise RuntimeError("Configuration errors: " + "; ".join(errors))
    if apply_migrations:
        db.migrate()
        # Never under FLASK_ENV=testing: `make openapi` (in `make lint`) creates
        # the app with migrations on, against the local database
        if not Config.is_testing():
            _post_announcements(logger)
    # Opt-in; runs per gunicorn worker (no --preload), after its signal reset
    install_memory_profiler()
    start_malloc_trimmer()


def _post_announcements(logger: Logger) -> None:
    """What's new: post announcements not posted yet (once per user however
    many workers start; never stops a start)."""
    try:
        post_pending_announcements()
    except Exception:
        logger.warning("Posting announcements failed", exc_info=True)


def _new_api_app() -> APIFlask:
    """The APIFlask app with its request limits, template globals and proxy fix."""
    # The docs UI and spec map the whole API for anyone who asks: served in
    # development and tests only (app.spec still works for `make openapi`)
    serve_docs = Config.is_development() or Config.is_testing()
    app = APIFlask(
        __name__,
        static_folder="../static",
        static_url_path="/static",
        template_folder="templates",
        title=f"{Config.APP_NAME} API",
        version="1.0.0",
        spec_path="/api/openapi.json" if serve_docs else None,
        docs_path="/api/docs" if serve_docs else None,
        docs_ui="swagger-ui",  # Use 'redoc' for ReDoc
    )
    # Note: APIFlask's @api.output() decorator auto-serializes responses.
    # Error responses are returned as Flask Response objects to bypass this serialization.
    # See errors.py for details.

    # Set max request size to prevent DoS attacks
    app.config["MAX_CONTENT_LENGTH"] = Config.MAX_REQUEST_SIZE_BYTES

    # Expose the product name to all Jinja templates (index, privacy).
    @app.context_processor
    def inject_app_name() -> dict[str, str]:
        return {"app_name": Config.APP_NAME}

    # Honor X-Forwarded-* from the trusted reverse proxy so remote_addr is
    # the real client IP (rate limiting keys on it) and is_secure reflects
    # the TLS termination (HSTS). With TRUSTED_PROXY_COUNT=0 forwarded
    # headers are ignored entirely - they would be client-spoofable.
    apply_proxy_fix(app)
    return app


def create_app(*, apply_migrations: bool = True) -> APIFlask:
    """Create and configure the Flask application.

    ``apply_migrations``: bring the database schema up to date first. Only the
    web app does (gunicorn and ``make run``); the agent-scheduler timer and the
    test harnesses, which own their databases' schema, pass False.
    """
    # Setup structured logging first
    setup_logging()
    logger = get_logger(__name__)
    logger.info(
        "Flask app created",
        extra={
            "environment": Config.FLASK_ENV,
            "log_level": Config.LOG_LEVEL,
        },
    )
    _prepare_process(logger, apply_migrations=apply_migrations)
    app = _new_api_app()

    _register_request_logging(app, logger)
    _register_security_headers(app)

    # Initialize rate limiting before registering blueprints
    # This ensures the limiter is available when routes are registered
    init_rate_limiting(app)

    # Register all blueprints from routes module
    register_blueprints(app)

    _register_error_processor(app)

    vite_manifest = _load_vite_manifest(app, logger)
    app_version = app_version_from_manifest(vite_manifest)
    # Store version in app config for access by routes
    app.config["APP_VERSION"] = app_version

    _register_page_routes(app, logger, vite_manifest, app_version)

    # Start dev scheduler in development mode
    if Config.is_development():
        start_dev_scheduler()

    return app


def main() -> None:
    """Main entry point."""
    # Setup logging early
    setup_logging()
    logger = get_logger(__name__)

    # Validate configuration
    errors = Config.validate()
    if errors:
        logger.error("Configuration validation failed", extra={"errors": errors})
        print("Configuration errors:")  # noqa: T201 - startup failure: shown on the terminal before exiting
        for error in errors:
            print(f"  - {error}")  # noqa: T201 - startup failure: shown on the terminal before exiting
        sys.exit(1)

    # Check database connectivity before starting app
    db_ok, db_error = check_database_connectivity()
    if not db_ok:
        logger.error("Database connectivity check failed", extra={"error": db_error})
        print(f"Database error: {db_error}")  # noqa: T201 - startup failure: shown on the terminal before exiting
        sys.exit(1)

    logger.info("Database connectivity verified", extra={"db_path": str(Config.DATABASE_PATH)})

    app = create_app()
    logger.info(
        "Starting app",
        extra={
            "app_name": Config.APP_NAME,
            "port": Config.PORT,
            "environment": Config.FLASK_ENV,
            "model_slots": list(Config.SLOT_INFO),
            "log_level": Config.LOG_LEVEL,
        },
    )
    app.run(host="0.0.0.0", port=Config.PORT, debug=Config.is_development())  # noqa: S104 - dev server; prod runs gunicorn behind a proxy


if __name__ == "__main__":
    main()
