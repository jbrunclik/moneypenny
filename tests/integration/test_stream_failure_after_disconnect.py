"""A model failure after the client's connection dropped.

Dec 16 2026: two GPT-6.3 Astra turns failed mid-answer ("high demand") after
the browser had moved to the resume endpoint. Only the live connection's
generator kept partial text, so it was lost and the empty reply stayed behind.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from flask.testing import FlaskClient

from src.agent.retry import PartialStreamError
from src.api.helpers.stream_consumer import STREAM_OVERLOADED_MARKER, STREAM_TIMEOUT_MARKER
from src.config import Config
from src.db.models import Conversation, Database

_OVERLOADED = (
    "The system is currently experiencing high demand and cannot process your request. "
    "Your request exceeds the maximum usage size allowed during peak load."
)


def _disconnect_then(
    client: FlaskClient,
    headers: dict[str, str],
    conv_id: str,
    first_events: list[dict[str, Any]],
    then: Any,
    join_turn_threads: Callable[[], None],
) -> None:
    """Stream a turn, drop the connection after its first events, then let the
    agent go on with `then` (an exception to raise, or an event to yield)."""
    gone = threading.Event()

    def events(*_args: Any, **_kwargs: Any) -> Iterator[dict[str, Any]]:
        yield from first_events
        assert gone.wait(5)
        if isinstance(then, Exception):
            raise then
        yield then

    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent_class.return_value = MagicMock(stream_chat_events=events)
        response = client.post(
            f"/api/conversations/{conv_id}/chat/stream", headers=headers, json={"message": "hi"}
        )
        stream = iter(response.response)
        wanted = first_events[-1]["type"]
        for chunk in stream:
            text = chunk if isinstance(chunk, str) else bytes(chunk).decode()
            if f'"type": "{wanted}"' in text:
                break
        response.close()
        gone.set()
        join_turn_threads()


def _replies(database: Database, conv_id: str) -> list[str]:
    return [m.content for m in database.get_messages(conv_id) if m.role == "assistant"]


def test_the_partial_answer_is_kept_with_the_reason(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    join_turn_threads: Callable[[], None],
) -> None:
    _disconnect_then(
        client,
        auth_headers,
        test_conversation.id,
        [{"type": "token", "text": "Half an "}, {"type": "token", "text": "answer"}],
        PartialStreamError(_OVERLOADED),
        join_turn_threads,
    )
    assert _replies(test_database, test_conversation.id) == [
        "Half an answer" + STREAM_OVERLOADED_MARKER
    ]


def test_a_timeout_keeps_the_partial_answer_too(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    join_turn_threads: Callable[[], None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = {"now": 0.0}
    monkeypatch.setattr(
        "src.api.helpers.stream_producer.time", MagicMock(monotonic=lambda: clock["now"])
    )

    class _Late(dict[str, Any]):
        """The event whose arrival finds the deadline passed."""

        def get(self, key: str, default: Any = None) -> Any:
            clock["now"] = Config.CHAT_TIMEOUT_SECONDS + 1.0
            return super().get(key, default)

    _disconnect_then(
        client,
        auth_headers,
        test_conversation.id,
        [{"type": "token", "text": "Half"}],
        _Late(type="thinking", text="..."),
        join_turn_threads,
    )
    assert _replies(test_database, test_conversation.id) == ["Half" + STREAM_TIMEOUT_MARKER]


def test_a_failure_before_any_text_leaves_no_empty_reply(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    join_turn_threads: Callable[[], None],
) -> None:
    """The resume endpoint then answers at once instead of waiting for a save."""
    _disconnect_then(
        client,
        auth_headers,
        test_conversation.id,
        [{"type": "thinking", "text": "hm"}],
        RuntimeError("boom"),
        join_turn_threads,
    )
    assert _replies(test_database, test_conversation.id) == []
