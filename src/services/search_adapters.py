"""Web search provider adapters: each provider's API mapped to the router's
contract (src/services/search_provider.py) - [{title, url, snippet,
published?}], or SearchProviderError, whose `exhausted` flag marks a plan
out of credits.
"""

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any, Literal, get_args

import httpx
from ddgs import DDGS
from ddgs.exceptions import DDGSException, RatelimitException, TimeoutException

from src.config import Config
from src.utils.clock import local_today
from src.utils.tls import shared_ssl_context

_BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search"
_TAVILY_ENDPOINT = "https://api.tavily.com/search"
_EXA_ENDPOINT = "https://api.exa.ai/search"
_LINKUP_ENDPOINT = "https://api.linkup.so/v1/search"
_HTTP_TIMEOUT_SECONDS = 15

Freshness = Literal["day", "week", "month", "year"]
_FRESHNESS_DAYS = {"day": 1, "week": 7, "month": 31, "year": 366}
# Czech diacritics: keyword queries are too short for language detection
_CZECH_LETTERS = re.compile(r"[áčďéěíňóřšťúůýž]", re.IGNORECASE)


@dataclass(frozen=True)
class SearchOptions:
    """What narrows a search beyond its words: only results published within
    `freshness`, and a Czech locale for a Czech query. Each provider's own
    names were checked live on Dec 9 2026 (Brave has no Czech country)."""

    freshness: Freshness | None = None
    czech: bool = False

    def __bool__(self) -> bool:
        """Whether these narrow anything: a search without is the plain call."""
        return self.freshness is not None or self.czech


def options_for(query: str, freshness: str | None) -> SearchOptions:
    """The options for a query: its freshness when valid, Czech when it reads Czech."""
    valid = freshness if freshness in get_args(Freshness) else None
    return SearchOptions(freshness=valid, czech=bool(_CZECH_LETTERS.search(query)))  # type: ignore[arg-type]


def _start_date(options: SearchOptions | None) -> str | None:
    if options is None or options.freshness is None:
        return None
    return (local_today() - timedelta(days=_FRESHNESS_DAYS[options.freshness])).isoformat()


class SearchProviderError(Exception):
    """A search failure, with a retriable hint for agent self-correction.

    `exhausted` marks a TERMINAL failure - the provider is out of credits for
    the billing period, not merely busy. Credits do not come back mid-period,
    so an exhausted provider is benched at once and never probed again until
    the period rolls over. Conflating the two cost us 19 days of daily probes
    against a Tavily that had been dry since Sep 5 2026, each one charging a
    real user's search a failed round-trip before falling through.
    """

    def __init__(self, message: str, retriable: bool = True, exhausted: bool = False) -> None:
        super().__init__(message)
        self.retriable = retriable
        self.exhausted = exhausted


def _decoded_json(response: httpx.Response, provider: str) -> dict[str, Any]:
    """Decode a provider response body, or raise SearchProviderError.

    A malformed body (an upstream proxy's HTML error page served with a 200,
    say) raises ValueError from .json(), which is not an httpx.HTTPError and
    would otherwise escape the adapter uncaught instead of falling through
    to the next provider.
    """
    try:
        decoded: dict[str, Any] = response.json()
    except ValueError as e:
        raise SearchProviderError(f"{provider} returned an undecodable body", retriable=True) from e
    return decoded


def _brave_params(
    query: str, num_results: int, options: SearchOptions | None
) -> dict[str, str | int]:
    params: dict[str, str | int] = {"q": query, "count": num_results}
    if options and options.freshness:
        params["freshness"] = "p" + options.freshness[0]  # pd / pw / pm / py
    if options and options.czech:
        params["search_lang"] = "cs"  # no country: Brave's list has no CZ (422)
    return params


def _brave_quota_spent(response: httpx.Response) -> bool:
    """Whether a Brave 429 is the monthly quota, not a burst: Brave answers
    both with "RATE_LIMITED", and only the body's meta tells them apart."""
    try:
        body = response.json()
    except ValueError:
        return False
    error = body.get("error") if isinstance(body, dict) else None
    meta = error.get("meta") if isinstance(error, dict) else None
    if not isinstance(meta, dict):
        return False
    used, limit = meta.get("quota_current"), meta.get("quota_limit")
    if not isinstance(used, int) or not isinstance(limit, int):
        return False
    return limit > 0 and used >= limit


def search_brave(
    query: str, num_results: int, options: SearchOptions | None = None
) -> list[dict[str, str]]:
    try:
        response = httpx.get(
            _BRAVE_ENDPOINT,
            params=_brave_params(query, num_results, options),
            headers={
                "X-Subscription-Token": Config.BRAVE_SEARCH_API_KEY,
                "Accept": "application/json",
            },
            timeout=_HTTP_TIMEOUT_SECONDS,
            verify=shared_ssl_context(),
        )
        if response.status_code == 402:
            raise SearchProviderError(
                "Brave Search usage limit exceeded for the period",
                retriable=True,
                exhausted=True,
            )
        if response.status_code == 429:
            if _brave_quota_spent(response):
                raise SearchProviderError(
                    "Brave Search monthly quota used up", retriable=True, exhausted=True
                )
            raise SearchProviderError("Brave Search rate limited", retriable=True)
        response.raise_for_status()
        items = _decoded_json(response, "Brave Search").get("web", {}).get("results", [])
        return [
            _dated(
                {
                    "title": item.get("title", "No title"),
                    "url": item.get("url", ""),
                    "snippet": item.get("description", ""),
                },
                item.get("page_age"),
            )
            for item in items[:num_results]
        ]
    except httpx.TimeoutException as e:
        raise SearchProviderError("Brave Search timed out", retriable=True) from e
    except httpx.HTTPError as e:
        raise SearchProviderError(f"Brave Search failed: {e}") from e


def normalize_published(value: Any) -> str | None:
    """A provider's publish date as YYYY-MM-DD (ISO 8601 or RFC 2822), else None."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        # tz-naive: the article's own calendar date, in whatever offset it was published
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        pass
    try:
        return parsedate_to_datetime(text).date().isoformat()
    except TypeError, ValueError, IndexError:
        return None


def _dated(result: dict[str, str], published: Any) -> dict[str, str]:
    """The result plus its publish date, when the provider gave a usable one."""
    day = normalize_published(published)
    return {**result, "published": day} if day else result


def _tavily_body(query: str, num_results: int, options: SearchOptions | None) -> dict[str, object]:
    body: dict[str, object] = {"query": query, "max_results": num_results}
    if options and options.freshness:
        body["time_range"] = options.freshness
    if options and options.czech:
        body["country"] = "czech republic"
    return body


def search_tavily(
    query: str, num_results: int, options: SearchOptions | None = None
) -> list[dict[str, str]]:
    try:
        response = httpx.post(
            _TAVILY_ENDPOINT,
            json=_tavily_body(query, num_results, options),
            headers={
                "Authorization": f"Bearer {Config.TAVILY_API_KEY}",
                "Content-Type": "application/json",
            },
            timeout=_HTTP_TIMEOUT_SECONDS,
            verify=shared_ssl_context(),
        )
        if response.status_code == 432:  # Tavily's plan-limit code
            raise SearchProviderError(
                "Tavily plan usage limit exceeded for the period",
                retriable=True,
                exhausted=True,
            )
        if response.status_code == 429:
            raise SearchProviderError("Tavily rate limited", retriable=True)
        response.raise_for_status()
        items = _decoded_json(response, "Tavily").get("results", [])
        return [
            _dated(
                {
                    "title": item.get("title", "No title"),
                    "url": item.get("url", ""),
                    "snippet": item.get("content", ""),
                },
                item.get("published_date"),
            )
            for item in items[:num_results]
        ]
    except httpx.TimeoutException as e:
        raise SearchProviderError("Tavily search timed out", retriable=True) from e
    except httpx.HTTPError as e:
        raise SearchProviderError(f"Tavily search failed: {e}") from e


def _exa_body(query: str, num_results: int, options: SearchOptions | None) -> dict[str, object]:
    body: dict[str, object] = {
        "query": query,
        "type": Config.EXA_SEARCH_TYPE,
        "numResults": num_results,
        # Short text excerpts double as snippets
        "contents": {"text": {"maxCharacters": 500}},
    }
    if start := _start_date(options):
        body["startPublishedDate"] = start
    if options and options.czech:
        body["userLocation"] = "CZ"
    return body


def search_exa(
    query: str, num_results: int, options: SearchOptions | None = None
) -> list[dict[str, str]]:
    try:
        response = httpx.post(
            _EXA_ENDPOINT,
            json=_exa_body(query, num_results, options),
            headers={
                "x-api-key": Config.EXA_API_KEY,
                "Content-Type": "application/json",
            },
            timeout=_HTTP_TIMEOUT_SECONDS,
            verify=shared_ssl_context(),
        )
        if response.status_code == 402:
            raise SearchProviderError(
                "Exa credits exhausted for the period", retriable=True, exhausted=True
            )
        if response.status_code == 429:
            raise SearchProviderError("Exa rate limited", retriable=True)
        response.raise_for_status()
        items = _decoded_json(response, "Exa").get("results", [])
        return [
            _dated(
                {
                    "title": item.get("title") or "No title",
                    "url": item.get("url", ""),
                    "snippet": item.get("text", ""),
                },
                item.get("publishedDate"),
            )
            for item in items[:num_results]
        ]
    except httpx.TimeoutException as e:
        raise SearchProviderError("Exa search timed out", retriable=True) from e
    except httpx.HTTPError as e:
        raise SearchProviderError(f"Exa search failed: {e}") from e


def _linkup_body(query: str, num_results: int, options: SearchOptions | None) -> dict[str, object]:
    body: dict[str, object] = {
        "q": query,
        "depth": Config.LINKUP_SEARCH_DEPTH,
        "outputType": "searchResults",
        "maxResults": num_results,
    }
    if start := _start_date(options):
        body["fromDate"] = start
    return body


def search_linkup(
    query: str, num_results: int, options: SearchOptions | None = None
) -> list[dict[str, str]]:
    try:
        response = httpx.post(
            _LINKUP_ENDPOINT,
            json=_linkup_body(query, num_results, options),
            headers={
                "Authorization": f"Bearer {Config.LINKUP_API_KEY}",
                "Content-Type": "application/json",
            },
            timeout=_HTTP_TIMEOUT_SECONDS,
            verify=shared_ssl_context(),
        )
        # Linkup returns 429 for rate limiting AND for exhausted credits with
        # nothing in the response distinguishing them, so this one genuinely
        # cannot be classified: it stays transient and the consecutive-failure
        # threshold is what benches a spent plan. Revisit if Linkup ever splits
        # the codes (the other three providers all do).
        if response.status_code == 429:
            raise SearchProviderError("Linkup rate limited or out of credits", retriable=True)
        response.raise_for_status()
        items = _decoded_json(response, "Linkup").get("results", [])
        return [
            {
                "title": item.get("name") or "No title",
                "url": item.get("url", ""),
                "snippet": item.get("content", ""),
            }
            for item in items[:num_results]
        ]
    except httpx.TimeoutException as e:
        raise SearchProviderError("Linkup search timed out", retriable=True) from e
    except httpx.HTTPError as e:
        raise SearchProviderError(f"Linkup search failed: {e}") from e


def search_ddgs(
    query: str, num_results: int, options: SearchOptions | None = None
) -> list[dict[str, str]]:
    extra: dict[str, str] = {}
    if options and options.czech:
        extra["region"] = "cz-cs"
    if options and options.freshness:
        extra["timelimit"] = options.freshness[0]  # d / w / m / y
    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, max_results=num_results, **extra))
        return [
            {
                "title": r.get("title", "No title"),
                "url": r.get("href", ""),
                "snippet": r.get("body", ""),
            }
            for r in results
        ]
    except RatelimitException as e:
        raise SearchProviderError(
            "Search rate limited. Please try again later.", retriable=True
        ) from e
    except TimeoutException as e:
        raise SearchProviderError("Search timed out. Please try again.", retriable=True) from e
    except DDGSException as e:
        raise SearchProviderError(str(e)) from e
