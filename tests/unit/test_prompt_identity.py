"""The assistant introduces itself as Moneypenny on every profile and provider.

Dec 9 2026: with no name in the prompt, the OpenAI model answered "Jsem ChatGPT
od OpenAI" - which also gave the family's blind provider trial away.
"""

from __future__ import annotations

import pytest

from src.agent.prompts import get_static_prompt_for_profile


@pytest.mark.parametrize("profile", ["standard", "anonymous", "planning", "standing"])
def test_every_profile_names_the_assistant_and_keeps_the_model_private(profile: str) -> None:
    prompt = get_static_prompt_for_profile(profile)
    head = prompt[:600]
    assert "You are Moneypenny" in head
    assert "which model" in head.lower()
