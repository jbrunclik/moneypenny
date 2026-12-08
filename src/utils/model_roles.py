"""Roles, slots and providers: the pure lookups behind the model-provider switch.

The switch itself (which provider is active) lives in
src/services/model_provider.py; this module only knows the tables in Config.
"""

from typing import Literal, cast

from src.config import Config

Provider = Literal["gemini", "openai"]
Role = Literal["fast", "balanced", "advanced", "light", "standard", "writer", "embedding", "image"]
Slot = Literal["fast", "balanced", "advanced"]

PROVIDERS: tuple[Provider, ...] = ("gemini", "openai")
SLOTS: tuple[Slot, ...] = ("fast", "balanced", "advanced")


def provider_of(model_id: str) -> Provider:
    """The provider serving a model id (KeyError for a model in no role)."""
    for provider in PROVIDERS:
        if model_id in Config.MODEL_ROLES[provider].values():
            return provider
    raise KeyError(model_id)


def provider_or_none(model_id: str) -> Provider | None:
    """provider_of for logs: None for a model in no role (an old row)."""
    try:
        return provider_of(model_id)
    except KeyError:
        return None


def slot_of_model(model_id: str) -> Slot | None:
    """The slot a chat model serves on its provider (or served before slots),
    or None for a model that is no slot's."""
    for roles in Config.MODEL_ROLES.values():
        for slot in SLOTS:
            if roles[slot] == model_id:
                return slot
    return cast("Slot | None", Config.LEGACY_MODEL_SLOTS.get(model_id))


def shown_model(model_id: str) -> str:
    """What the client is told answered: the model's slot (the picker's name
    for it), or the id of a model that is no slot's."""
    return slot_of_model(model_id) or model_id


def slot_for(value: str | None) -> Slot:
    """The slot for a stored or requested value: a slot, a legacy model id, or
    nothing (the default slot)."""
    if value in SLOTS:
        return value
    return cast(Slot, Config.LEGACY_MODEL_SLOTS.get(value or "", Config.DEFAULT_SLOT))


def requested_slot(value: str | None) -> Slot | None:
    """A request's model as the slot to store: a slot, or a model id from a
    client older than slots. ValueError for anything else."""
    if value is None:
        return None
    if value not in SLOTS and value not in Config.LEGACY_MODEL_SLOTS:
        raise ValueError(f"Invalid model. Choose from: {list(SLOTS)}")
    return slot_for(value)


def fallback_slot(slot: Slot) -> Slot:
    """The slot a turn retries on when its model is down."""
    return cast(Slot, Config.SLOT_FALLBACK[slot])


def embedding_models_to_write() -> list[str]:
    """The embedding model of every provider with credentials: a write embeds
    with each, so a switch finds its vectors already there. (Here, not beside
    the switch in src/services/model_provider.py: the db layer's message
    hook writes embeddings itself.)"""
    return [
        Config.MODEL_ROLES[p]["embedding"] for p in PROVIDERS if Config.provider_credentials_ok(p)
    ]
