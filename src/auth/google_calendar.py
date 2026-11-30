"""Google Calendar OAuth helpers."""

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

import httpx

from src.config import Config
from src.db.models import db
from src.utils.clock import utc_now
from src.utils.logging import get_logger

if TYPE_CHECKING:
    from src.db.models import User

logger = get_logger(__name__)

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_CALENDAR_SCOPES = " ".join(
    [
        "https://www.googleapis.com/auth/calendar",
        "https://www.googleapis.com/auth/userinfo.email",
    ]
)


class GoogleCalendarAuthError(Exception):
    """Raised when Google Calendar OAuth fails."""


class GoogleCalendarTokenRevokedError(GoogleCalendarAuthError):
    """Refresh token permanently revoked (invalid_grant)."""


class GoogleCalendarTransientError(GoogleCalendarAuthError):
    """Transient failure (network, rate limit, 5xx)."""


class GoogleCalendarApiError(Exception):
    """A Google Calendar API call failed.

    status_code is Google's HTTP status when it answered with an error, None
    when the request itself failed; timed_out marks a request timeout.
    """

    def __init__(
        self, message: str, *, status_code: int | None = None, timed_out: bool = False
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.timed_out = timed_out


def is_google_calendar_configured() -> bool:
    """Whether this deployment has Google Calendar OAuth credentials."""
    return bool(Config.GOOGLE_CALENDAR_CLIENT_ID and Config.GOOGLE_CALENDAR_CLIENT_SECRET)


def get_authorization_url(state: str) -> str:
    """Build the Google OAuth URL for Calendar access."""
    params = {
        "client_id": Config.GOOGLE_CALENDAR_CLIENT_ID,
        "redirect_uri": Config.GOOGLE_CALENDAR_REDIRECT_URI,
        "response_type": "code",
        "scope": GOOGLE_CALENDAR_SCOPES,
        "access_type": "offline",
        "include_granted_scopes": "true",
        "prompt": "consent",
        "state": state,
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def exchange_code_for_tokens(code: str) -> dict[str, Any]:
    """Exchange authorization code for tokens."""
    data = {
        "client_id": Config.GOOGLE_CALENDAR_CLIENT_ID,
        "client_secret": Config.GOOGLE_CALENDAR_CLIENT_SECRET,
        "code": code,
        "redirect_uri": Config.GOOGLE_CALENDAR_REDIRECT_URI,
        "grant_type": "authorization_code",
    }

    try:
        response = httpx.post(
            Config.GOOGLE_OAUTH_TOKEN_URL,
            data=data,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:  # pragma: no cover - network failure
        logger.exception("Google token exchange failed", extra={"error": str(exc)})
        raise GoogleCalendarAuthError("Failed to connect to Google") from exc

    if response.status_code != 200:
        logger.warning(
            "Google token exchange returned error",
            extra={"status_code": response.status_code, "body": response.text[:500]},
        )
        raise GoogleCalendarAuthError("Failed to exchange authorization code for tokens")

    token_data: dict[str, Any] = response.json()
    if "access_token" not in token_data:
        logger.error(
            "Google token response missing access_token", extra={"fields": sorted(token_data)}
        )
        raise GoogleCalendarAuthError("No access token returned by Google")

    return token_data


def refresh_access_token(refresh_token: str) -> dict[str, Any]:
    """Refresh Google Calendar access token."""
    data = {
        "client_id": Config.GOOGLE_CALENDAR_CLIENT_ID,
        "client_secret": Config.GOOGLE_CALENDAR_CLIENT_SECRET,
        "refresh_token": refresh_token,
        "grant_type": "refresh_token",
    }

    try:
        response = httpx.post(
            Config.GOOGLE_OAUTH_TOKEN_URL,
            data=data,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:  # pragma: no cover - network failure
        logger.exception("Google token refresh failed", extra={"error": str(exc)})
        raise GoogleCalendarTransientError("Failed to connect to Google for token refresh") from exc

    if response.status_code != 200:
        # Parse Google's error response to distinguish permanent vs transient failures
        error_code = ""
        try:
            error_body = response.json()
            error_code = error_body.get("error", "")
        except ValueError, AttributeError:
            error_body = response.text

        logger.warning(
            "Google token refresh returned error",
            extra={
                "status_code": response.status_code,
                "error_code": error_code,
                "body": response.text[:500],
            },
        )

        if error_code == "invalid_grant":
            raise GoogleCalendarTokenRevokedError(
                "Google refresh token has been revoked or expired. User must reconnect."
            )

        if response.status_code >= 500:
            raise GoogleCalendarTransientError(
                f"Google server error ({response.status_code}) during token refresh"
            )

        raise GoogleCalendarAuthError("Failed to refresh Google access token")

    token_data: dict[str, Any] = response.json()
    if "access_token" not in token_data:
        logger.error(
            "Google refresh response missing access_token", extra={"fields": sorted(token_data)}
        )
        raise GoogleCalendarAuthError("No access token returned during refresh")

    # Refresh responses typically do not include refresh_token; preserve existing
    token_data.setdefault("refresh_token", refresh_token)
    return token_data


def get_user_info(access_token: str) -> dict[str, Any]:
    """Fetch the Google user profile info (email)."""
    headers = {"Authorization": f"Bearer {access_token}"}
    try:
        response = httpx.get(
            Config.GOOGLE_USERINFO_URL,
            headers=headers,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
            follow_redirects=True,
        )
    except httpx.HTTPError as exc:  # pragma: no cover - network failure
        logger.exception("Google userinfo request failed", extra={"error": str(exc)})
        raise GoogleCalendarAuthError("Failed to fetch Google profile") from exc

    if response.status_code != 200:
        logger.warning(
            "Google userinfo returned error",
            extra={"status_code": response.status_code, "body": response.text[:500]},
        )
        raise GoogleCalendarAuthError("Failed to fetch Google profile")

    data: dict[str, Any] = response.json()
    return data


def compute_token_expiry(expires_in: Any) -> datetime:
    """Convert Google's expires_in to an absolute expiry, refreshing early."""
    try:
        seconds = int(expires_in)
    except TypeError, ValueError:
        seconds = 3600
    # Subtract one minute to refresh proactively
    seconds = max(60, seconds - 60)
    return utc_now() + timedelta(seconds=seconds)


def get_valid_access_token(user_id: str) -> str | None:
    """Return a valid calendar access token for the user, refreshing if needed.

    Shared by the calendar routes and the agent tool (previously two divergent
    copies of this logic).

    Returns None when calendar is not connected or no refresh token exists.
    Raises GoogleCalendarTokenRevokedError when the refresh token is permanently
    invalid and GoogleCalendarTransientError on transient failures (after one
    retry).

    Concurrency (R2): with multiple gunicorn workers two requests can refresh
    simultaneously. Refreshed tokens are stored with a compare-and-swap on the
    refresh token that was actually used - the loser's access token is still
    valid to RETURN, but storing it would overwrite the winner's (possibly
    rotated) refresh token with a stale one.
    """
    user = db.get_user_by_id(user_id)
    if not user or not user.google_calendar_access_token:
        return None

    # Token still comfortably valid (refresh within 10 minutes of expiry)
    expires_at = user.google_calendar_token_expires_at
    if expires_at and expires_at > utc_now() + timedelta(minutes=10):
        return str(user.google_calendar_access_token)

    refresh_token = user.google_calendar_refresh_token
    if not refresh_token:
        logger.warning(
            "Calendar token expiring and no refresh token available",
            extra={"user_id": user_id},
        )
        return None

    refreshed: dict[str, Any] | None = None
    for attempt in range(2):
        try:
            refreshed = refresh_access_token(refresh_token)
            break
        except GoogleCalendarTransientError as e:
            if attempt == 0:
                logger.info(
                    "Transient error refreshing calendar token, retrying",
                    extra={"user_id": user_id, "error": str(e)},
                )
                continue
            logger.warning(
                "Transient error refreshing calendar token after retry",
                extra={"user_id": user_id, "error": str(e)},
            )
            raise

    if refreshed is None:  # pragma: no cover - loop always breaks or raises
        return None

    access_token: str = refreshed["access_token"]
    new_refresh = refreshed.get("refresh_token", refresh_token)
    new_expires = compute_token_expiry(refreshed.get("expires_in"))

    stored = db.refresh_user_google_calendar_tokens(
        user_id,
        used_refresh_token=refresh_token,
        access_token=access_token,
        refresh_token=new_refresh,
        expires_at=new_expires,
    )
    if not stored:
        # Another worker refreshed concurrently and already stored newer
        # tokens - ours are still valid to use for this request
        logger.info(
            "Concurrent calendar token refresh detected - keeping the other writer's tokens",
            extra={"user_id": user_id},
        )

    return access_token


def get_valid_calendar_access_token(user: User) -> str | None:
    """Get a valid calendar access token, refreshing if needed.

    Thin wrapper over get_valid_access_token (concurrency-safe via
    compare-and-swap) for the calendar and planner routes, the planner tool
    and the chat turn setup.

    Returns None if calendar not connected or refresh fails permanently.
    Raises GoogleCalendarTokenRevokedError if the refresh token is permanently invalid.
    Raises GoogleCalendarTransientError on transient failures (after 1 retry).
    """
    try:
        return get_valid_access_token(user.id)
    except GoogleCalendarTokenRevokedError, GoogleCalendarTransientError:
        raise
    except GoogleCalendarAuthError as e:
        logger.error(  # noqa: TRY400 - handled auth failure; the caller asks to reconnect
            "Failed to refresh calendar token",
            extra={"user_id": user.id, "error": str(e)},
        )
        return None


def fetch_calendar_list(access_token: str) -> list[dict[str, Any]]:
    """Return the raw calendarList items of the user's Google account.

    Raises GoogleCalendarApiError on a timeout, a failed request or an error
    status from Google.
    """
    try:
        response = httpx.get(
            f"{Config.GOOGLE_CALENDAR_API_BASE_URL}/users/me/calendarList",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
            follow_redirects=True,
        )
        items: list[dict[str, Any]] = (
            response.json().get("items", []) if response.status_code < 400 else []
        )
    except httpx.TimeoutException as exc:
        raise GoogleCalendarApiError("Calendar list timed out", timed_out=True) from exc
    except Exception as exc:
        logger.exception("Failed to list calendars", extra={"error": str(exc)})
        raise GoogleCalendarApiError("Failed to list calendars") from exc

    if response.status_code >= 400:
        raise GoogleCalendarApiError("Calendar list API error", status_code=response.status_code)
    return items
