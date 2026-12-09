"""A research source cut at its cap says how to read on.

Dec 9 2026 review: a page past RESEARCH_PER_SOURCE_MAX_CHARS ended in
"[Content truncated...]" with no way on, and fetch_url's docstring said not to
open search results - a price or timetable past the cut was simply missing.
"""

import json
from unittest.mock import MagicMock, patch

from src.agent.tools.research import research
from src.config import Config


def _result(url: str) -> dict[str, str]:
    return {"title": "T", "url": url, "snippet": f"snippet for {url}"}


@patch("src.agent.tools.research.fetch_page_text")
@patch("src.agent.tools.research.search_web")
def test_a_cut_source_says_how_to_read_on(mock_search: MagicMock, mock_fetch: MagicMock) -> None:
    mock_search.return_value = [_result("https://long")]
    cap = Config.RESEARCH_PER_SOURCE_MAX_CHARS
    mock_fetch.return_value = ("x" * cap + "\n\n[Content truncated...]", None)

    parsed = json.loads(research.invoke({"question": "q", "max_sources": 1}))

    [source] = parsed["sources"]
    assert f'fetch_url(url="https://long", start={cap})' in source["continue"]


@patch("src.agent.tools.research.fetch_page_text", return_value=("short page", None))
@patch("src.agent.tools.research.search_web")
def test_a_whole_source_has_no_continue(mock_search: MagicMock, _fetch: MagicMock) -> None:
    mock_search.return_value = [_result("https://short")]
    parsed = json.loads(research.invoke({"question": "q", "max_sources": 1}))
    assert "continue" not in parsed["sources"][0]
