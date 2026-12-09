"""A provider content-filter block tells the user what happened.

Dec 9 2026 review: Azure answers a filtered prompt with a 400 "content_filter";
the user saw "Failed to generate response. Please try again." marked retryable,
and every retry was blocked the same way.
"""

from __future__ import annotations

import httpx
import openai
import pytest

from src.agent.retry import is_content_filter_error
from src.api.errors import APIError
from src.api.helpers.stream_consumer import build_error_data
from src.api.routes.chat import raise_chat_error


def _filtered() -> openai.BadRequestError:
    response = httpx.Response(400, request=httpx.Request("POST", "https://foundry.example/"))
    return openai.BadRequestError(
        "The response was filtered due to the prompt triggering content management policy.",
        response=response,
        body={"code": "content_filter", "message": "filtered"},
    )


def test_a_content_filter_400_is_recognised() -> None:
    assert is_content_filter_error(_filtered())
    assert not is_content_filter_error(ValueError("boom"))


def test_the_stream_says_it_was_blocked_and_not_to_retry() -> None:
    data = build_error_data(_filtered())
    assert data["code"] == "CONTENT_FILTERED"
    assert data["retryable"] is False
    assert "filter" in data["message"].lower()


def test_the_batch_route_says_it_was_blocked_and_not_to_retry() -> None:
    with pytest.raises(APIError) as caught:
        raise_chat_error(_filtered())
    assert caught.value.code == "CONTENT_FILTERED"
    assert caught.value.status_code == 422
