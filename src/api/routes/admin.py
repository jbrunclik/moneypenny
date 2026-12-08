"""Admin page and spend status routes (S12)."""

from typing import Any, TypedDict

from apiflask import APIBlueprint

from src.api.errors import raise_validation_error
from src.api.helpers.admin_overview import build_overview, spend_status
from src.api.schemas.admin import (
    AdminOverviewResponse,
    ModelProviderRequest,
    ModelProviderResponse,
    SpendStatusResponse,
)
from src.api.validation import validate_request
from src.auth.admin import require_admin
from src.auth.jwt_auth import require_auth
from src.db.models import User
from src.services.model_provider import (
    ProviderUnavailableError,
    active_provider,
    available_providers,
    set_active_provider,
)
from src.utils.model_roles import Provider

api = APIBlueprint("admin", __name__, url_prefix="/api", tag="Admin")


@api.route("/admin/overview", methods=["GET"])
@api.output(AdminOverviewResponse)
@api.doc(responses=[401, 403])
@require_auth
@require_admin
def get_admin_overview(user: User) -> dict[str, Any]:
    """Spend, agent health, search quotas, response quality and system facts."""
    return build_overview()


@api.route("/users/me/spend-status", methods=["GET"])
@api.output(SpendStatusResponse)
@api.doc(responses=[401])
@require_auth
def get_spend_status(user: User) -> dict[str, Any]:
    """The signed-in user's spend today against the warning threshold."""
    return spend_status(user.id)


class _ProviderState(TypedDict):
    active: Provider
    available: list[Provider]


def _provider_state() -> _ProviderState:
    return {"active": active_provider(), "available": available_providers()}


@api.route("/admin/model-provider", methods=["GET"])
@api.output(ModelProviderResponse)
@api.doc(responses=[401, 403])
@require_auth
@require_admin
def get_model_provider(user: User) -> _ProviderState:
    """The provider serving every model role, and which ones have credentials."""
    return _provider_state()


@api.route("/admin/model-provider", methods=["PUT"])
@api.output(ModelProviderResponse)
@api.doc(responses=[400, 401, 403])
@require_auth
@require_admin
@validate_request(ModelProviderRequest)
def put_model_provider(user: User, data: ModelProviderRequest) -> _ProviderState:
    """Switch every model role to another provider from the next model call."""
    try:
        set_active_provider(data.provider, by_user_id=user.id)
    except ProviderUnavailableError as e:
        raise_validation_error(str(e), field="provider")
    return _provider_state()
