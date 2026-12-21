"""Stop works for a batch (non-streaming) turn as for a stream (Dec 21 2026).

The batch turn registers a cancel token, polls the stop route's flag and
adopts a Stop pressed before it started; a stopped turn saves the stopped
reply with stop_reason 'user'.
"""

from __future__ import annotations

import time
from typing import Any
from unittest.mock import patch

import pytest
from flask.testing import FlaskClient

from src.agent.cancellation import (
    STOP_REASON_USER,
    STOPPED_EMPTY_TEXT,
    TurnCancelled,
    is_cancelled,
    request_stop,
    request_stop_by_client_id,
)
from src.api.utils import streaming_message_id
from src.config import Config
from src.db.models import Database, User

CLIENT_ID = "c0ffee00-0000-4000-8000-000000000001"


def _wait_for_cancel(**_: Any) -> Any:
    """A turn that runs until its token is cancelled, as the graph's checkpoints."""
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if is_cancelled():
            raise TurnCancelled
        time.sleep(0.01)  # the poll interval of a graph checkpoint
    return ("finished without a stop", [], {"input_tokens": 1}, [])


@pytest.fixture(autouse=True)
def _fast_poll(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "CANCEL_POLL_INTERVAL_SECONDS", 0.01)


def _send(client: FlaskClient, conv_id: str, headers: dict[str, str]) -> Any:
    return client.post(
        f"/api/conversations/{conv_id}/chat/batch",
        headers=headers,
        json={"message": "Write me a long essay", "client_message_id": CLIENT_ID},
    )


def _assert_stopped(response: Any, test_database: Database, conv_id: str) -> None:
    assert response.status_code == 200, response.get_json()
    body = response.get_json()
    assert body["stop_reason"] == STOP_REASON_USER
    saved = test_database.get_messages(conv_id)[-1]
    assert saved.role == "assistant"
    assert saved.content == STOPPED_EMPTY_TEXT


def test_a_stop_during_a_batch_turn_ends_it(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    conv = test_database.create_conversation(user_id=test_user.id, title="t", model="m")

    def stop_then_wait(**kwargs: Any) -> Any:
        # The stop route, as another request would call it: the reply's id names the turn
        reply_id = streaming_message_id(conv.id)
        assert reply_id
        request_stop(test_user.id, conv.id, reply_id)
        return _wait_for_cancel(**kwargs)

    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent_class.return_value.chat_batch.side_effect = stop_then_wait
        response = _send(client, conv.id, auth_headers)

    _assert_stopped(response, test_database, conv.id)


def test_a_stop_pressed_before_the_batch_turn_started_is_adopted(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    conv = test_database.create_conversation(user_id=test_user.id, title="t", model="m")
    request_stop_by_client_id(test_user.id, conv.id, CLIENT_ID)

    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent_class.return_value.chat_batch.side_effect = _wait_for_cancel
        response = _send(client, conv.id, auth_headers)

    _assert_stopped(response, test_database, conv.id)
