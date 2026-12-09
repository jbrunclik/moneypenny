"""A spent Brave plan is exhaustion, and the last provider running low warns once.

Brave answers a spent monthly quota with the same 429 "RATE_LIMITED" as a
burst over its per-second limit; the body's meta tells them apart
(quota_current >= quota_limit). Before Dec 9 2026 the only alert fired once
every metered provider was gone - too late to top one up.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.config import Config
from src.services import search_adapters
from src.services.search_adapters import SearchProviderError
from src.services.search_provider import search_web, usage_key


def _brave_429(meta: dict[str, Any]) -> MagicMock:
    response = MagicMock(status_code=429)
    response.json.return_value = {
        "type": "ErrorResponse",
        "error": {"code": "RATE_LIMITED", "status": 429, "meta": meta},
    }
    return response


def test_a_spent_brave_quota_is_exhaustion() -> None:
    meta = {"plan": "Free", "quota_limit": 2000, "quota_current": 2000, "rate_limit": 1}
    with (
        patch.object(search_adapters.httpx, "get", return_value=_brave_429(meta)),
        pytest.raises(SearchProviderError) as raised,
    ):
        search_adapters.search_brave("q", 3)
    assert raised.value.exhausted


@pytest.mark.parametrize(
    "meta",
    [{"quota_limit": 2000, "quota_current": 15, "rate_limit": 1, "rate_current": 2}, {}],
)
def test_a_burst_over_the_rate_limit_is_not(meta: dict[str, Any]) -> None:
    with (
        patch.object(search_adapters.httpx, "get", return_value=_brave_429(meta)),
        pytest.raises(SearchProviderError) as raised,
    ):
        search_adapters.search_brave("q", 3)
    assert not raised.value.exhausted
    assert raised.value.retriable


def _store_db(store: dict[str, str]) -> MagicMock:
    db = MagicMock()
    db.kv_get.side_effect = lambda _u, _ns, key: store.get(key)
    db.kv_set.side_effect = lambda _u, _ns, key, value: store.__setitem__(key, value)

    def _incr(_u: str, _ns: str, key: str, delta: int = 1) -> int:
        store[key] = str(int(store.get(key, "0")) + delta)
        return int(store[key])

    db.kv_increment.side_effect = _incr
    operator = MagicMock()
    operator.id = "op-user-id"
    db.get_user_by_email.return_value = operator
    return db


def _run(store: dict[str, str], searches: int = 1, **keys: str) -> MagicMock:
    config = {
        "SEARCH_PROVIDER_ORDER": "tavily,exa,linkup,brave",
        "BRAVE_SEARCH_API_KEY": "",
        "TAVILY_API_KEY": "tk",
        "EXA_API_KEY": "",
        "LINKUP_API_KEY": "",
        "SEARCH_QUOTA_TAVILY_MONTHLY": 100,
        "ALLOWED_EMAILS": ["op@example.com"],
        **keys,
    }
    result = [{"title": "t", "url": "https://x.test", "snippet": "s"}]
    with (
        patch.multiple(Config, **config),
        patch("src.services.search_provider.db", _store_db(store)),
        patch.object(search_adapters, "search_tavily", return_value=result),
        patch("src.services.search_provider.send_push_to_user") as push,
    ):
        for _ in range(searches):
            search_web("q", 3)
    return push


def test_the_last_provider_past_80_percent_warns_once() -> None:
    push = _run({usage_key("tavily"): "79"}, searches=3)
    push.assert_called_once()
    assert "tavily" in push.call_args.args[2].lower()
    assert "80" in push.call_args.args[2]


def test_below_the_share_there_is_no_warning() -> None:
    _run({usage_key("tavily"): "10"}).assert_not_called()


def test_a_provider_with_others_still_behind_it_does_not_warn() -> None:
    push = _run({usage_key("tavily"): "90"}, EXA_API_KEY="ek")
    push.assert_not_called()
