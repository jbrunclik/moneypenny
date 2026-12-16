"""The provider switch (src/services/model_provider.py)."""

import logging

import pytest

from src.config import Config
from src.db import models
from src.services import model_provider
from src.services.model_provider import (
    ProviderUnavailableError,
    active_provider,
    available_providers,
    resolve,
    resolve_slot,
    set_active_provider,
)
from src.utils.model_roles import shown_model


@pytest.fixture(autouse=True)
def _use_test_db(test_database, monkeypatch):  # type: ignore[no-untyped-def]
    monkeypatch.setattr(models, "db", test_database)
    monkeypatch.setattr(Config, "GEMINI_API_KEY", "g")
    monkeypatch.setattr(Config, "FOUNDRY_ENDPOINT", "https://foundry.example/")
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "k")
    model_provider._warned_fallback.clear()


def test_defaults_to_gemini() -> None:
    assert active_provider() == "gemini"
    assert resolve("light") == "gemini-3.5-flash-lite"


def test_switch_takes_effect_on_the_next_resolution() -> None:
    set_active_provider("openai", by_user_id="admin-1")
    assert active_provider() == "openai"
    assert resolve("fast") == "gpt-6.1-terra"
    assert resolve_slot("gemini-4-carbon") == "gpt-6.3-astra"
    assert resolve("light", provider="gemini") == "gemini-3.5-flash-lite"


def test_replaced_advanced_model_still_shows_as_advanced() -> None:
    """Answers saved by GPT-6.2 Astra (until Dec 16 2026) keep the slot's name."""
    assert shown_model("gpt-6.2-astra") == "advanced"


def test_switch_without_credentials_is_refused(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "")
    assert available_providers() == ["gemini"]
    with pytest.raises(ProviderUnavailableError, match="FOUNDRY"):
        set_active_provider("openai", by_user_id="admin-1")
    assert active_provider() == "gemini"


def test_stored_provider_without_credentials_falls_back(monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    set_active_provider("openai", by_user_id="admin-1")
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "")
    with caplog.at_level(logging.WARNING):
        assert active_provider() == "gemini"
        assert active_provider() == "gemini"
    assert sum("unavailable" in r.getMessage() for r in caplog.records) == 1


def test_switch_is_logged(caplog) -> None:  # type: ignore[no-untyped-def]
    with caplog.at_level(logging.INFO):
        set_active_provider("openai", by_user_id="admin-1")
    record = next(r for r in caplog.records if r.getMessage() == "Model provider switched")
    assert (record.__dict__["from"], record.__dict__["to"]) == ("gemini", "openai")
    assert record.__dict__["user_id"] == "admin-1"
