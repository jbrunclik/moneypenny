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


def test_a_blocked_streamed_turn_marks_its_user_message() -> None:
    """So later turns send a placeholder, not the blocked text (filtered_messages.py)."""
    from types import SimpleNamespace
    from unittest.mock import patch

    from src.api.helpers.stream_consumer import handle_queue_error

    context = SimpleNamespace(
        partial_content="",
        user_id="u1",
        conv_id="c1",
        user_msg=SimpleNamespace(id="m1"),
        producer_failed=False,
    )
    with patch("src.api.helpers.stream_consumer.record_filtered") as record:
        list(handle_queue_error(context, _filtered()))  # type: ignore[arg-type]
        list(handle_queue_error(context, ValueError("boom")))  # type: ignore[arg-type]
    record.assert_called_once_with("u1", "c1", "m1")
