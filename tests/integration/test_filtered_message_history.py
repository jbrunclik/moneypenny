"""A message the provider's content filter blocked is not sent again.

Dec 9 2026 review: the blocked user message stayed in the conversation's
history, so every later turn re-sent it and was blocked the same way - the
chat was dead. It now goes out as a short placeholder, so the turn's shape
stays and the model knows something was left out.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock, patch

import httpx
import openai
from flask.testing import FlaskClient

from src.agent.filtered_messages import FILTERED_PLACEHOLDER
from src.db.models import Conversation

_OK = ("Sure.", [], {"input_tokens": 1, "output_tokens": 1}, [])


def _filtered() -> openai.BadRequestError:
    response = httpx.Response(400, request=httpx.Request("POST", "https://foundry.example/"))
    return openai.BadRequestError(
        "filtered", response=response, body={"code": "content_filter", "message": "filtered"}
    )


def _send(client: FlaskClient, headers: dict[str, str], conv: Conversation, text: str) -> Any:
    return client.post(
        f"/api/conversations/{conv.id}/chat/batch", headers=headers, json={"message": text}
    )


def test_a_blocked_message_goes_out_as_a_placeholder_afterwards(
    client: FlaskClient, auth_headers: dict[str, str], test_conversation: Conversation
) -> None:
    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent = MagicMock()
        agent_class.return_value = agent
        agent.chat_batch.side_effect = _filtered()
        blocked = _send(client, auth_headers, test_conversation, "the blocked words")
        agent.chat_batch.side_effect = None
        agent.chat_batch.return_value = _OK
        follow_up = _send(client, auth_headers, test_conversation, "Something else then")

    assert json.loads(blocked.data)["error"]["code"] == "CONTENT_FILTERED"
    assert follow_up.status_code == 200
    history = agent.chat_batch.call_args.kwargs["history"]
    contents = [m["content"] for m in history]
    assert "the blocked words" not in json.dumps(contents)
    assert FILTERED_PLACEHOLDER in contents


def test_other_failures_keep_the_message(
    client: FlaskClient, auth_headers: dict[str, str], test_conversation: Conversation
) -> None:
    """A timeout or crash is retried with the request intact."""
    with patch("src.api.helpers.chat_turn.ChatAgent") as agent_class:
        agent = MagicMock()
        agent_class.return_value = agent
        agent.chat_batch.side_effect = RuntimeError("boom")
        _send(client, auth_headers, test_conversation, "book the dentist")
        agent.chat_batch.side_effect = None
        agent.chat_batch.return_value = _OK
        _send(client, auth_headers, test_conversation, "try again")

    history = agent.chat_batch.call_args.kwargs["history"]
    assert "book the dentist" in json.dumps([m["content"] for m in history])


def test_an_agent_run_does_not_resend_a_blocked_message(
    app: Any, test_database: Any, test_user: Any
) -> None:
    """A scheduled run sends the chat's history too: a message the filter
    blocked in the agent chat went out again on every run (Dec 21 2026)."""
    from src.agent.filtered_messages import record_filtered
    from src.agent.run_context import run_history

    chat = test_database.create_standing_chat(test_user.id, "Coach", fresh_context=False)
    blocked = test_database.add_message(chat.conversation_id, "user", "the blocked words")
    test_database.add_message(chat.conversation_id, "assistant", "noted")
    record_filtered(test_user.id, chat.conversation_id, blocked.id)

    import dataclasses

    history = run_history(dataclasses.replace(chat.job, fresh_context=False), chat.conversation_id)

    sent = json.dumps(history)
    assert "the blocked words" not in sent
    assert FILTERED_PLACEHOLDER in sent
