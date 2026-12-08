"""Admin-only slots (Config.ADMIN_ONLY_SLOTS, src/utils/model_access.py)."""

from unittest.mock import patch

import pytest

from src.config import Config
from src.utils.model_access import slot_allowed, slots_for, turn_slot

_ADMIN = "admin@example.com"
_FAMILY = "kid@example.com"


@pytest.fixture(autouse=True)
def _one_admin():
    with patch.object(Config, "ADMIN_EMAILS", ["Admin@Example.com"]):
        yield


def test_admins_may_use_every_slot() -> None:
    assert slots_for(_ADMIN) == ["fast", "balanced", "advanced"]
    assert slot_allowed(_ADMIN, "advanced")


def test_the_family_gets_fast_only() -> None:
    assert slots_for(_FAMILY) == ["fast"]
    assert not slot_allowed(_FAMILY, "advanced")
    assert not slot_allowed(_FAMILY, "balanced")


def test_unknown_slots_are_never_allowed() -> None:
    assert not slot_allowed(_ADMIN, "gemini-4-carbon")
    assert not slot_allowed(_ADMIN, "turbo")


def test_a_stored_admin_only_slot_runs_on_fast_for_the_family() -> None:
    assert turn_slot(_FAMILY, "advanced") == "fast"
    assert turn_slot(_FAMILY, "balanced") == "fast"
    assert turn_slot(_ADMIN, "advanced") == "advanced"


def test_stored_values_from_before_slots_map_to_their_slot() -> None:
    assert turn_slot(_ADMIN, "gemini-4-carbon") == "advanced"
    assert turn_slot(_ADMIN, "gemini-4-neon") == "balanced"
    assert turn_slot(_FAMILY, "gemini-4-carbon") == "fast"
    assert turn_slot(_FAMILY, None) == "fast"


def test_neon_thinks_at_medium() -> None:
    """Neon's API default out-thinks its own high (Nov 19 2026 probe)."""
    assert Config.MODELS["gemini-4-neon"]["thinking_level"] == "medium"
