"""Two sends at once start one turn (src/api/helpers/turn_start.py).

The check for a running turn, the question's save and the reply's placeholder
were separate steps, with the turn's context built between the last two: a
second send in that gap started a parallel turn.
"""

from __future__ import annotations

import json
import threading
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from src.agent.interjection import pop_interjection
from src.api.helpers import chat_turn, turn_start
from src.api.helpers.turn_steering import running_turn_id

if TYPE_CHECKING:
    from collections.abc import Iterator

    from flask.testing import FlaskClient

    from src.db.models import Conversation, Database, User

_DONE = ("Answer", [], {"input_tokens": 1, "output_tokens": 1}, [])


def _send(client: FlaskClient, headers: dict[str, str], conv_id: str, mode: str, text: str) -> Any:
    return client.post(
        f"/api/conversations/{conv_id}/chat/{mode}", headers=headers, json={"message": text}
    )


def _events(*_args: Any, **_kwargs: Any) -> Iterator[dict[str, Any]]:
    yield {"type": "token", "text": "Answer"}
    yield {
        "type": "final",
        "content": "Answer",
        "result_messages": [],
        "tool_results": [],
        "usage_info": _DONE[2],
    }


@pytest.mark.parametrize("mode", ["batch", "stream"])
def test_the_turn_is_taken_before_its_context_is_built(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    mode: str,
) -> None:
    seen: list[str | None] = []
    build = chat_turn.build_turn_context

    def watched(*args: Any, **kwargs: Any) -> Any:
        seen.append(running_turn_id(test_conversation.id))
        ctx = build(*args, **kwargs)
        # The empty reply is not part of what the model reads
        assert [m["role"] for m in ctx.history] == []
        return ctx

    with (
        patch("src.api.routes.chat.build_turn_context", side_effect=watched),
        patch("src.api.helpers.chat_turn.ChatAgent") as agent_class,
    ):
        agent_class.return_value.chat_batch.return_value = _DONE
        agent_class.return_value.stream_chat_events.side_effect = _events
        response = _send(client, auth_headers, test_conversation.id, mode, "Compare the plans")
        body = response.data.decode()

    assert response.status_code == 200
    messages = test_database.get_messages(test_conversation.id)
    assert [(m.role.value, m.content) for m in messages] == [
        ("user", "Compare the plans"),
        ("assistant", "Answer"),
    ]
    assert seen == [messages[1].id]
    assert messages[1].id in body


def test_a_send_during_another_sends_start_steers_that_turn(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    test_user: User,
) -> None:
    conv_id = test_conversation.id
    prepare = chat_turn.prepare_turn
    second: list[Any] = []
    other_device = client.application.test_client()
    sender = threading.Thread(
        target=lambda: second.append(
            _send(other_device, auth_headers, conv_id, "stream", "Only 2025").data.decode()
        )
    )

    def slow_start(*args: Any, **kwargs: Any) -> Any:
        sender.start()
        sender.join(timeout=0.5)
        assert sender.is_alive()  # it waits for this turn to be started
        return prepare(*args, **kwargs)

    steering: list[str | None] = []

    def answer(**_: Any) -> Any:
        sender.join(timeout=10)
        steering.append(pop_interjection(test_user.id, conv_id))
        return _DONE

    with (
        patch("src.api.routes.chat.prepare_turn", side_effect=slow_start) as started,
        patch("src.api.helpers.chat_turn.ChatAgent") as agent_class,
    ):
        agent_class.return_value.chat_batch.side_effect = answer
        response = _send(client, auth_headers, conv_id, "batch", "Compare the plans")

    assert response.status_code == 200
    assert started.call_count == 1
    assert '"type": "interjected"' in second[0]
    assert steering == ["Only 2025"]
    assert [(m.role.value, m.content) for m in test_database.get_messages(conv_id)] == [
        ("user", "Compare the plans"),
        ("user", "Only 2025"),
        ("assistant", "Answer"),
    ]


@pytest.mark.parametrize("mode", ["batch", "stream"])
def test_a_context_that_fails_leaves_no_empty_reply(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    mode: str,
) -> None:
    with (
        patch("src.api.routes.chat.build_turn_context", side_effect=RuntimeError("boom")),
        pytest.raises(RuntimeError),  # the test app passes errors on
    ):
        _send(client, auth_headers, test_conversation.id, mode, "Hi")

    assert [m.role.value for m in test_database.get_messages(test_conversation.id)] == ["user"]


def test_a_stream_that_cannot_start_leaves_no_empty_reply(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
) -> None:
    with (
        patch("src.api.helpers.chat_turn.ChatAgent", side_effect=RuntimeError("boom")),
        pytest.raises(RuntimeError),
    ):
        _ = _send(client, auth_headers, test_conversation.id, "stream", "Hi").data

    assert [m.role.value for m in test_database.get_messages(test_conversation.id)] == ["user"]


def test_a_start_that_never_ends_does_not_block_sending(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turn_start, "_WAIT_SECONDS", 0.1)
    assert test_database.kv_claim(
        turn_start.SYSTEM_KV_USER_ID, turn_start.NAMESPACE, test_conversation.id, "dead", 30
    )
    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent_class.return_value.chat_batch.return_value = _DONE
        response = _send(client, auth_headers, test_conversation.id, "batch", "Hi")

    assert json.loads(response.data)["content"] == "Answer"
