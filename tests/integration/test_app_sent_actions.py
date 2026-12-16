"""Messages the app sent for the user: saved with what they were, through the API."""

import uuid
from unittest.mock import MagicMock, patch

import pytest
from flask.testing import FlaskClient

from src.api.helpers.conversation_export import conversation_markdown
from src.db.models import Database, Proposal
from src.db.models.dataclasses import Conversation
from src.utils.clock import utc_now

CONTINUE_TEXT = "Continue your previous response from exactly where it left off."


def _agent(reply: str = "the rest") -> MagicMock:
    agent = MagicMock()
    agent.chat_batch.return_value = (reply, [], {"input_tokens": 1, "output_tokens": 1}, [])
    return agent


def _send(
    client: FlaskClient, headers: dict[str, str], conv_id: str, body: dict[str, object]
) -> MagicMock:
    agent = _agent()
    with patch("src.api.helpers.chat_turn.ChatAgent", return_value=agent):
        response = client.post(
            f"/api/conversations/{conv_id}/chat/batch", headers=headers, json=body
        )
    assert response.status_code == 200, response.get_json()
    return agent


def _open_card(db: Database, conv: Conversation, reply_id: str) -> str:
    proposal = Proposal(
        id=str(uuid.uuid4()),
        user_id=conv.user_id,
        conversation_id=conv.id,
        message_id=reply_id,
        request_id="earlier",
        kind="reminder",
        summary="Call the plumber",
        details={},
        options=[{"label": "Set it up", "description": "", "payload": {}}],
        state="pending",
        chosen=None,
        result=None,
        resolved_by=None,
        reported=False,
        created_at=utc_now(),
        resolved_at=None,
    )
    return db.create_proposal(proposal).id


@pytest.mark.parametrize(
    "action",
    [
        {"type": "continue", "source_message_id": "a1"},
        {"type": "quick_action", "label": "Next workout", "prompt_length": 12},
        {"type": "artifact", "source_message_id": "a1", "title": "Trip planner"},
        {"type": "quiz_answers", "source_message_id": "a1"},
        {"type": "planner_start"},
    ],
)
def test_the_action_is_saved_and_loaded(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
    action: dict[str, object],
) -> None:
    _send(client, auth_headers, test_conversation.id, {"message": "some prompt", "action": action})

    loaded = client.get(f"/api/conversations/{test_conversation.id}", headers=auth_headers)
    user_message = loaded.get_json()["messages"][0]
    assert user_message["action"] == action
    assert user_message["content"] == "some prompt"


def test_a_continued_reply_can_be_regenerated(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
) -> None:
    test_database.add_message(test_conversation.id, "user", "q1")
    partial = test_database.add_message(test_conversation.id, "assistant", "partial")
    _send(
        client,
        auth_headers,
        test_conversation.id,
        {
            "message": CONTINUE_TEXT,
            "action": {"type": "continue", "source_message_id": partial.id},
        },
    )
    rest = test_database.get_messages(test_conversation.id)[-1]

    agent = _send(
        client,
        auth_headers,
        test_conversation.id,
        {"rerun_mode": "regenerate", "replaces_message_id": rest.id},
    )

    assert agent.chat_batch.call_args.kwargs["text"] == CONTINUE_TEXT
    roles = [m.role for m in test_database.get_messages(test_conversation.id)]
    assert roles == ["user", "assistant", "user", "assistant"]


def test_continue_leaves_the_reply_s_open_card_open(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_conversation: Conversation,
    test_database: Database,
) -> None:
    """Finishing the cut-off reply is no answer to the card it carries."""
    test_database.add_message(test_conversation.id, "user", "q1")
    partial = test_database.add_message(test_conversation.id, "assistant", "partial")
    proposal = _open_card(test_database, test_conversation, partial.id)

    _send(
        client,
        auth_headers,
        test_conversation.id,
        {
            "message": CONTINUE_TEXT,
            "app_sent": True,
            "action": {"type": "continue", "source_message_id": partial.id},
        },
    )

    saved = test_database.get_proposal(proposal, test_conversation.user_id)
    assert saved is not None and saved.state == "pending"


def test_the_export_says_what_the_app_sent(
    test_conversation: Conversation, test_database: Database
) -> None:
    test_database.add_message(
        test_conversation.id,
        "user",
        "Plan my next workout",
        action={"type": "quick_action", "label": "Next workout", "prompt_length": 20},
    )
    test_database.add_message(test_conversation.id, "user", "typed by hand")

    text = conversation_markdown("T", test_database.get_messages(test_conversation.id), utc_now())

    assert "**You (quick action: Next workout)**" in text
    assert "**You** ·" in text


def test_app_sent_messages_are_not_how_the_user_writes(
    test_conversation: Conversation, test_database: Database
) -> None:
    """The instruction tuning reads the user's own words only."""
    test_database.add_message(test_conversation.id, "user", "my own words")
    test_database.add_message(
        test_conversation.id,
        "user",
        CONTINUE_TEXT,
        action={"type": "continue", "source_message_id": "a1"},
    )

    turns = test_database.recent_ordinary_user_turns(test_conversation.user_id, 10)

    assert [text for _, text, _ in turns] == ["my own words"]
