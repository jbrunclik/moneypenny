"""A failed streamed reply shows its message beside a Retry button: the
message says what happened, not to try again (the button says that)."""

import pytest

from src.api.helpers.stream_consumer import build_error_data


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (RuntimeError("boom"), "The reply failed."),
        (TimeoutError("Request timed out"), "The reply took too long."),
        (RuntimeError("rate limit exceeded"), "The AI service is busy right now."),
    ],
)
def test_a_retryable_failure_names_what_happened(error: Exception, message: str) -> None:
    data = build_error_data(error)
    assert data["retryable"] is True
    assert data["message"] == message
