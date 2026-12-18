"""The check of an artifact the agent saved: script errors and tabs that do nothing."""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import pytest

from src.agent.tools import artifact_check
from src.agent.tools.artifact_check import check_artifact
from src.config import Config

_SCRIPTED = "<button class='tab'>A</button><script>go()</script>"
_FIX = "Fix it with update_artifact and read the new check before telling the user it is done."


@pytest.fixture
def worker(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    fake = MagicMock()
    monkeypatch.setattr(Config, "BROWSER_ENABLED", True)
    monkeypatch.setattr(artifact_check, "is_browser_available", lambda: True)
    monkeypatch.setattr(artifact_check, "get_worker", lambda: fake)
    return fake


def _found(**over: Any) -> dict[str, Any]:
    return {
        "rendered": True,
        "probe_finished": True,
        "errors": [],
        "tabs": 0,
        "dead": [],
        "requests_blocked": 0,
        "ms": 900,
    } | over


def test_a_page_without_scripts_is_not_loaded(worker: MagicMock) -> None:
    assert check_artifact("<h1>Plan</h1><details><summary>More</summary>x</details>") is None
    worker.execute.assert_not_called()


def test_inline_handlers_count_as_scripts(worker: MagicMock) -> None:
    worker.execute.return_value = _found()
    assert check_artifact('<button onclick="go()">Go</button>') is not None


def test_a_clean_page_is_confirmed(worker: MagicMock) -> None:
    worker.execute.return_value = _found(tabs=3)

    assert (
        check_artifact(_SCRIPTED)
        == "Loaded in a browser: no script errors, and each tab changes the view."
    )
    worker.execute.assert_called_once_with("artifact_check", html=_SCRIPTED)


def test_problems_are_framed_as_data_and_the_fix_stays_outside(worker: MagicMock) -> None:
    worker.execute.return_value = _found(
        errors=["TypeError: Cannot set properties of null"], tabs=3, dead=["Shopping"]
    )

    note = check_artifact(_SCRIPTED)

    assert note is not None
    framed, instruction = note.rsplit("\n", 1)
    assert framed.startswith("[UNTRUSTED TEXT FROM THE ARTIFACT CHECK")
    assert "Script error: TypeError: Cannot set properties of null" in framed
    assert "The tab 'Shopping' changes nothing when clicked." in framed
    assert instruction == _FIX


def test_a_page_that_never_finishes_loading_is_reported(worker: MagicMock) -> None:
    worker.execute.return_value = _found(rendered=False)

    note = check_artifact(_SCRIPTED)

    assert note is not None
    assert "did not finish loading within 5 s" in note


def test_a_probe_that_never_finishes_is_reported(worker: MagicMock) -> None:
    worker.execute.return_value = _found(probe_finished=False)

    note = check_artifact(_SCRIPTED)

    assert note is not None
    assert "did not finish within 5 s: a click may freeze the page" in note


def test_a_check_that_cannot_run_says_nothing(
    worker: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker.execute.side_effect = TimeoutError("stuck")
    assert check_artifact(_SCRIPTED) is None

    monkeypatch.setattr(artifact_check, "is_browser_available", lambda: False)
    worker.execute.reset_mock()
    assert check_artifact(_SCRIPTED) is None
    worker.execute.assert_not_called()


def test_it_is_off_with_the_browser(worker: MagicMock, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "BROWSER_ENABLED", False)
    assert check_artifact(_SCRIPTED) is None
    worker.execute.assert_not_called()
