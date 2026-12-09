"""Output cut at a cap says how much was cut, and how to read on where there is a way.

Dec 9 2026 review: the browser's extract, code output and read_conversation
ended a cut text with a bare "truncated", so the model could not tell how much
it missed or how to get the rest.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.agent.tools.browser_worker import cut_page_text
from src.agent.tools.code_execution_output import build_execution_response
from src.config import Config


def test_a_cut_page_says_where_fetch_url_reads_on() -> None:
    text = cut_page_text("a" * 50, "https://example.com/menu", limit=20)
    assert text.startswith("a" * 20)
    assert "a" * 21 not in text
    assert "20 of 50 characters" in text
    assert 'fetch_url(url="https://example.com/menu", start=20)' in text


def test_a_page_under_the_cap_is_whole() -> None:
    assert cut_page_text("short page", "https://example.com/", limit=20) == "short page"


def test_cut_stdout_says_how_much_and_what_to_do(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "CODE_EXECUTION_MAX_STDOUT_CHARS", 10)
    result = SimpleNamespace(exit_code=0, stderr="", timed_out=False, stdout="")
    response = build_execution_response(result, "x" * 40, [], [])
    assert response["stdout"].startswith("x" * 10)
    assert "10 of 40 characters" in response["stdout"]
    assert "/work" in response["stdout"]
