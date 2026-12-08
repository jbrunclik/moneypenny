"""Role/slot lookups (src/utils/model_roles.py)."""

import pytest

from src.config import Config
from src.utils.model_roles import SLOTS, fallback_slot, provider_of, provider_or_none, slot_for


def test_slot_for_maps_legacy_ids_and_defaults() -> None:
    assert slot_for("gemini-4-hydrogen") == "fast"
    assert slot_for("gemini-4-neon") == "balanced"
    assert slot_for("gemini-4-carbon") == "advanced"
    assert slot_for("balanced") == "balanced"
    assert slot_for(None) == "fast"
    assert slot_for("nope") == "fast"


def test_fallback_is_by_slot() -> None:
    assert fallback_slot("fast") == "balanced"
    assert fallback_slot("balanced") == "fast"
    assert fallback_slot("advanced") == "fast"


def test_provider_of_knows_every_role_model() -> None:
    for provider, roles in Config.MODEL_ROLES.items():
        for role, model in roles.items():
            # Images run on Gemini's Nano Banana 3 for both providers
            assert provider_of(model) == ("gemini" if role == "image" else provider)
    with pytest.raises(KeyError):
        provider_of("unknown-model")


def test_every_role_is_mapped_for_both_providers_and_priced() -> None:
    assert Config.MODEL_ROLES["gemini"].keys() == Config.MODEL_ROLES["openai"].keys()
    for roles in Config.MODEL_ROLES.values():
        for model in roles.values():
            assert model in Config.MODEL_PRICING


def test_slots_have_neutral_copy() -> None:
    assert SLOTS == ("fast", "balanced", "advanced")
    for slot in SLOTS:
        info = Config.SLOT_INFO[slot]
        text = (info["short_name"] + info["description"]).lower()
        assert "gemini" not in text and "gpt" not in text


def test_provider_or_none_names_a_role_model_and_shrugs_at_others() -> None:
    assert provider_or_none(Config.MODEL_ROLES["openai"]["fast"]) == "openai"
    assert provider_or_none("retired-model") is None
