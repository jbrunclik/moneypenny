"""Searches carry freshness and, for Czech queries, a Czech locale.

Nov 15 2026 audit: the adapters sent no country, language or freshness. Each
provider's names were checked live on Dec 9 2026 (Brave has no Czech country -
`country=CZ` is a 422 - so it gets only the language).
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.services import search_adapters
from src.services.search_adapters import SearchOptions, options_for


def _response(body: dict[str, Any]) -> MagicMock:
    response = MagicMock(status_code=200)
    response.json.return_value = body
    return response


def test_a_query_with_czech_diacritics_is_czech() -> None:
    assert options_for("počasí Praha víkend", None).czech
    assert not options_for("weather prague weekend", None).czech


def test_an_unknown_freshness_is_dropped() -> None:
    assert options_for("x", "fortnight").freshness is None
    assert options_for("x", "week").freshness == "week"


def test_brave_gets_freshness_and_language_but_no_country() -> None:
    with patch.object(
        search_adapters.httpx, "get", return_value=_response({"web": {"results": []}})
    ) as get:
        search_adapters.search_brave("q", 3, SearchOptions(freshness="week", czech=True))
    params = get.call_args.kwargs["params"]
    assert params["freshness"] == "pw"
    assert params["search_lang"] == "cs"
    assert "country" not in params


@pytest.mark.parametrize(
    ("adapter", "expected"),
    [
        ("search_tavily", {"time_range": "month", "country": "czech republic"}),
        ("search_exa", {"userLocation": "CZ"}),
    ],
)
def test_post_adapters_send_their_own_names(adapter: str, expected: dict[str, str]) -> None:
    with patch.object(
        search_adapters.httpx, "post", return_value=_response({"results": []})
    ) as post:
        getattr(search_adapters, adapter)("q", 3, SearchOptions(freshness="month", czech=True))
    body = post.call_args.kwargs["json"]
    for key, value in expected.items():
        assert body[key] == value


def test_exa_and_linkup_get_a_start_date() -> None:
    for adapter, key in (("search_exa", "startPublishedDate"), ("search_linkup", "fromDate")):
        with patch.object(
            search_adapters.httpx, "post", return_value=_response({"results": []})
        ) as post:
            getattr(search_adapters, adapter)("q", 3, SearchOptions(freshness="day"))
        assert len(post.call_args.kwargs["json"][key]) == 10  # YYYY-MM-DD


def test_ddgs_gets_region_and_timelimit() -> None:
    fake = MagicMock()
    fake.__enter__.return_value.text.return_value = []
    with patch.object(search_adapters, "DDGS", return_value=fake):
        search_adapters.search_ddgs("q", 3, SearchOptions(freshness="year", czech=True))
    kwargs = fake.__enter__.return_value.text.call_args.kwargs
    assert (kwargs["region"], kwargs["timelimit"]) == ("cz-cs", "y")


def test_no_options_send_nothing_new() -> None:
    with patch.object(
        search_adapters.httpx, "post", return_value=_response({"results": []})
    ) as post:
        search_adapters.search_tavily("q", 3)
    assert set(post.call_args.kwargs["json"]) == {"query", "max_results"}


def test_web_search_passes_freshness_through() -> None:
    from src.agent.tools.web import web_search

    with patch("src.agent.tools.web.search_web_detailed", return_value=([], "ddgs")) as search:
        json.loads(str(web_search.invoke({"query": "volby výsledky", "freshness": "day"})))
    options = search.call_args.args[2]
    assert (options.freshness, options.czech) == ("day", True)


def test_research_gives_a_czech_query_the_czech_locale() -> None:
    """research is how most current facts are read (the freshness gate uses it)."""
    import importlib

    research_module = importlib.import_module("src.agent.tools.research")

    with patch.object(research_module, "search_web", return_value=[]) as search:
        research_module._search_one("počasí Brno", 3)
        research_module._search_one("weather brno", 3)
    czech, plain = search.call_args_list
    assert czech.args[2].czech
    assert len(plain.args) == 2  # an unnarrowed search is the plain call
