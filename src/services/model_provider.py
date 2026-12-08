"""The model-provider switch: which provider (Gemini or OpenAI) serves every role.

The admin flips it on the admin page. It is stored in kv_store and read on
every resolution, uncached: one primary-key read, and both gunicorn workers see
a flip on their next model call (a per-process cache would leave one on the old
provider).
"""

from src.config import Config
from src.db import models
from src.services.gemini_file_cache import SYSTEM_KV_USER_ID
from src.utils.logging import get_logger
from src.utils.model_roles import PROVIDERS, Provider, Role, slot_for

logger = get_logger(__name__)

NAMESPACE = "model_provider"
KEY = "active"
DEFAULT_PROVIDER: Provider = "gemini"
# Stored providers already warned about as unavailable (once per process)
# per-worker: only dedupes a warning; each worker warning once is fine
_warned_fallback: set[str] = set()


class ProviderUnavailableError(ValueError):
    """The provider has no complete credentials."""


def available_providers() -> list[Provider]:
    """Providers with complete credentials, in PROVIDERS order."""
    return [p for p in PROVIDERS if Config.provider_credentials_ok(p)]


def active_provider() -> Provider:
    """The provider serving every role now. A stored provider whose
    credentials were removed yields to an available one."""
    stored = models.db.kv_get(SYSTEM_KV_USER_ID, NAMESPACE, KEY) or DEFAULT_PROVIDER
    provider: Provider = stored if stored in PROVIDERS else DEFAULT_PROVIDER
    available = available_providers()
    if provider in available or not available:
        return provider
    if provider not in _warned_fallback:
        _warned_fallback.add(provider)
        logger.warning(
            "Stored model provider unavailable, using another",
            extra={"stored": provider, "using": available[0]},
        )
    return available[0]


def set_active_provider(provider: Provider, *, by_user_id: str) -> None:
    """Switch every role to `provider` from the next model call."""
    if not Config.provider_credentials_ok(provider):
        env = "GEMINI_API_KEY" if provider == "gemini" else "FOUNDRY_ENDPOINT / FOUNDRY_API_KEY"
        raise ProviderUnavailableError(f"{provider} has no credentials ({env} in .env)")
    previous = active_provider()
    models.db.kv_set(SYSTEM_KV_USER_ID, NAMESPACE, KEY, provider)
    logger.info(
        "Model provider switched",
        extra={"from": previous, "to": provider, "user_id": by_user_id},
    )


def resolve(role: Role, provider: Provider | None = None) -> str:
    """The model id serving `role` on `provider` (default: the active one)."""
    return Config.MODEL_ROLES[provider or active_provider()][role]


def resolve_slot(slot_or_id: str | None) -> str:
    """The model id for a stored slot, a legacy model id, or nothing."""
    return resolve(slot_for(slot_or_id))
