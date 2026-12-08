"""The README is the project's front page: what it states about the app must be true.

It drifted before - it named a Gemini model the app no longer used - so the
facts a test can check are checked: every slot's model on each provider, and
every screenshot it shows exists (they are visual-test baselines).
"""

import re
from pathlib import Path

from src.config import Config
from src.utils.model_roles import PROVIDERS, SLOTS

_ROOT = Path(__file__).parents[2]
_README = (_ROOT / "README.md").read_text()


def _slot_models() -> list[str]:
    return [Config.MODEL_ROLES[provider][slot] for provider in PROVIDERS for slot in SLOTS]


def test_names_every_slot_model_on_each_provider() -> None:
    missing = [model for model in _slot_models() if f"`{model}`" not in _README]
    assert missing == [], f"README.md does not name these models: {missing}"
    names = [Config.SLOT_INFO[slot]["short_name"] for slot in SLOTS]
    assert all(f'"{name}"' in _README for name in names), names


def test_its_images_exist() -> None:
    images = re.findall(r'<img src="([^"]+)"', _README)
    assert images, "the README shows no screenshots"
    missing = [path for path in images if not (_ROOT / path).is_file()]
    assert missing == [], f"README.md shows missing images: {missing}"


def test_the_checks_see_a_drift() -> None:
    """A model the README doesn't name fails the model check (T12)."""
    stale = _README.replace(f"`{_slot_models()[0]}`", "`gemini-0.0`")
    named = all(f"`{model}`" in stale for model in _slot_models())
    assert not named
