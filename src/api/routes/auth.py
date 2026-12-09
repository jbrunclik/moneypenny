"""Authentication routes: Google Sign-In, JWT token management.

This module handles user authentication via Google OAuth and JWT token operations.
"""

from typing import Any

from apiflask import APIBlueprint

from src.api.errors import (
    raise_auth_forbidden_error,
    raise_auth_invalid_error,
    raise_validation_error,
)
from src.api.rate_limiting import rate_limit_auth
from src.api.schemas.auth import (
    AuthResponse,
    ClientIdResponse,
    GoogleAuthRequest,
    TokenRefreshResponse,
    UserContainerResponse,
)
from src.api.validation import validate_request
from src.auth.admin import is_admin
from src.auth.google_auth import GoogleAuthError, is_email_allowed, verify_google_id_token
from src.auth.google_calendar import is_google_calendar_configured
from src.auth.jwt_auth import create_token, require_auth
from src.config import Config
from src.db.models import User, db
from src.utils.logging import get_logger

logger = get_logger(__name__)

auth = APIBlueprint("auth", __name__, url_prefix="/auth", tag="Auth")


# ============================================================================
# Auth Routes
# ============================================================================


@auth.route("/google", methods=["POST"])
@auth.output(AuthResponse, status_code=200)
@auth.doc(responses=[400, 401, 403, 429])
@rate_limit_auth
@validate_request(GoogleAuthRequest)
def google_auth(data: GoogleAuthRequest) -> tuple[dict[str, Any], int]:
    """Authenticate with Google ID token from Sign In with Google."""
    logger.info("Google authentication request")
    if Config.is_development():
        logger.warning("Authentication attempted in development mode")
        raise_validation_error("Authentication disabled in local mode")

    id_token = data.credential

    try:
        logger.debug("Verifying Google ID token")
        user_info = verify_google_id_token(id_token)
        email = user_info.get("email", "")
        logger.debug("Google token verified")
    except GoogleAuthError as e:
        # One line per failed sign-in, counted by the regular review (never the email)
        logger.warning("Sign-in failed", extra={"reason": "token_invalid", "error": str(e)[:120]})
        raise_auth_invalid_error(str(e))

    if not is_email_allowed(email):
        # The domain shows whether it was a stranger or a family address typo
        logger.warning(
            "Sign-in failed",
            extra={"reason": "not_allowed", "email_domain": email.rpartition("@")[2]},
        )
        raise_auth_forbidden_error("Email not authorized")

    # Create or get user
    logger.debug("Getting or creating user")
    user = db.get_or_create_user(
        email=email,
        name=user_info.get("name", email),
        picture=user_info.get("picture"),
    )
    # get_or_create_user keeps a stored row as is; pick up a changed photo/name
    user = db.refresh_google_profile(
        user, name=user_info.get("name", email), picture=user_info.get("picture")
    )

    # Generate JWT token
    token = create_token(user)
    logger.info("Google authentication successful", extra={"user_id": user.id})

    return {
        "token": token,
        "user": _user_payload(user),
    }, 200


def _user_payload(user: User) -> dict[str, str | bool | None]:
    """The user as sign-in and /auth/me return it."""
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "picture": user.picture,
        "is_admin": is_admin(user),
        # The stored tokens only, no outside calls: startup shows the planner
        # from these (Settings' status endpoints check the tokens themselves)
        "todoist_connected": bool(user.todoist_access_token),
        "calendar_connected": is_google_calendar_configured()
        and bool(user.google_calendar_access_token),
    }


@auth.route("/client-id", methods=["GET"])
@auth.output(ClientIdResponse)
def get_client_id() -> dict[str, str]:
    """Return Google Client ID for frontend initialization."""
    return {"client_id": Config.GOOGLE_CLIENT_ID}


@auth.route("/me")
@auth.output(UserContainerResponse)
@require_auth
def me(user: User) -> dict[str, dict[str, str | bool | None]]:
    """Get current user info."""
    return {"user": _user_payload(user)}


@auth.route("/refresh", methods=["POST"])
@auth.output(TokenRefreshResponse)
@require_auth
def refresh_token(user: User) -> dict[str, str]:
    """Refresh the JWT token.

    Returns a new token with extended expiration.
    The old token remains valid until its original expiration.
    """
    logger.info("Token refresh requested", extra={"user_id": user.id})
    token = create_token(user)
    logger.info("Token refreshed successfully", extra={"user_id": user.id})

    return {"token": token}
