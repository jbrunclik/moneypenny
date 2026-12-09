"""A chat reply is priced and logged as the model that answered, not its slot.

Dec 9 2026: conversations store a slot ("fast", "balanced", "advanced") since
the provider switch, and the save priced the reply with it: message_costs.model
read "fast", and get_model_pricing priced the unknown name as Hydrogen - every
OpenAI turn and every Balanced/Advanced Gemini turn at the wrong rates.
"""

from __future__ import annotations

import logging
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.api.helpers.chat_save import save_message_to_db
from src.config import Config


def _priced_model(slot: str, provider: str, usage: dict[str, Any] | None = None) -> str:
    module = "src.api.helpers.chat_save"
    with (
        patch("src.services.model_provider.active_provider", return_value=provider),
        patch(f"{module}.db") as mock_db,
        patch(f"{module}._extract_stream_metadata", return_value=([], [], "en")),
        patch(f"{module}._collect_generated_files", return_value=([], [])),
        patch(f"{module}._research_for_turn", return_value=None),
        patch(f"{module}.resolve_title_update", return_value=None),
        patch(f"{module}.calculate_and_save_message_cost", return_value=0.0) as price,
        patch(f"{module}.extract_artifact_refs", return_value=[]),
        patch(f"{module}.build_tool_outputs", return_value=None),
    ):
        mock_db.add_message.return_value = MagicMock(id="m1")
        save_message_to_db("hello", [], [], usage or {}, "c1", "u1", slot, "hi", "r1", True)
    return str(price.call_args.args[3])


@pytest.mark.parametrize("provider", ["gemini", "openai"])
@pytest.mark.parametrize("slot", ["fast", "balanced", "advanced"])
def test_a_slot_is_priced_as_the_active_providers_model(slot: str, provider: str) -> None:
    assert _priced_model(slot, provider) == Config.MODEL_ROLES[provider][slot]


def test_a_fallback_still_names_the_model_that_answered() -> None:
    fast = Config.MODEL_ROLES["openai"]["fast"]
    assert _priced_model("advanced", "openai", {"model_fallback": fast}) == fast


def test_the_turn_line_names_the_resolved_model(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO):
        _priced_model("balanced", "openai")
    line = next(r for r in caplog.records if r.getMessage() == "Chat turn completed and saved")
    assert (line.model, line.provider) == (Config.MODEL_ROLES["openai"]["balanced"], "openai")
