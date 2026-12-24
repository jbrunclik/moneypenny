"""JSON and XML/RSS/Atom feeds are read as text instead of refused."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from src.agent.tools import web
from src.agent.tools.web_content import content_type_category
from src.config import Config


def _page(content_type: str, text: str) -> MagicMock:
    page = MagicMock(status_code=200, is_redirect=False, headers={"content-type": content_type})
    page.text = text
    page.content = text.encode()
    return page


@pytest.mark.parametrize(
    "content_type",
    [
        "application/json",
        "application/json; charset=utf-8",
        "application/ld+json",
        "application/xml",
        "text/xml",
        "application/rss+xml",
        "application/atom+xml",
    ],
)
def test_data_types_are_readable(content_type: str) -> None:
    assert content_type_category(content_type) == "data"


def test_json_is_pretty_printed_with_its_letters_kept() -> None:
    page = _page("application/json", '{"město":"Praha","items":[1,2]}')
    with patch.object(web, "_fetch_response", return_value=(page, None, None)):
        result = web.fetch_url.invoke({"url": "https://api.example/data.json"})
    assert '"město": "Praha"' in result
    assert '  "items": [' in result


def test_invalid_json_is_shown_as_it_came() -> None:
    page = _page("application/json", "{not json")
    with patch.object(web, "_fetch_response", return_value=(page, None, None)):
        result = web.fetch_url.invoke({"url": "https://api.example/broken"})
    assert "{not json" in result


def test_a_feed_reads_as_text_for_research() -> None:
    feed = "<rss><channel><item><title>Výluka linky 22</title></item></channel></rss>"
    with patch.object(
        web, "_fetch_response", return_value=(_page("application/rss+xml", feed), None, None)
    ):
        text, error = web.fetch_page_text("https://dpp.example/feed", 6000)
    assert error is None and text is not None and "Výluka linky 22" in text


def test_data_follows_the_text_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "HTML_TEXT_MAX_LENGTH", 50)
    page = _page("application/json", '{"a": "' + "x" * 200 + '"}')
    with patch.object(web, "_fetch_response", return_value=(page, None, None)):
        result = web.fetch_url.invoke({"url": "https://api.example/big.json"})
    assert "call fetch_url with start=50 for more" in result


def test_xhtml_is_a_web_page() -> None:
    assert content_type_category("application/xhtml+xml") == "html"


def test_deeply_nested_json_is_shown_as_it_came() -> None:
    from src.agent.tools.web_content import data_text

    raw = "[" * 1000 + "]" * 1000
    # The parser's depth depends on the recursion limit: force its failure
    with patch("src.agent.tools.web_content.json.loads", side_effect=RecursionError("too deep")):
        assert data_text(raw, "application/json") == raw


def test_huge_json_is_cut_before_it_is_parsed() -> None:
    from src.agent.tools.web_content import data_text
    from src.constants import TRAFILATURA_MAX_HTML_CHARS

    raw = '{"a": "' + "x" * (TRAFILATURA_MAX_HTML_CHARS * 2) + '"}'
    with patch("src.agent.tools.web_content.json.loads") as loads:
        text = data_text(raw, "application/json")
    loads.assert_not_called()  # cut JSON is no longer valid: shown as it came, cut
    kept, note = text[:TRAFILATURA_MAX_HTML_CHARS], text[TRAFILATURA_MAX_HTML_CHARS:]
    assert raw.startswith(kept)
    assert "too big to read whole" in note
