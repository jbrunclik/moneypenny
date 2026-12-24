"""Rule B14: a saved reply carries the same fields in every form.

The client gets a reply as a history row, a batch response, a live stream's
done event or a resumed stream's. A field added to one form only is lost until
a reload: note changes, cards and Continue all were (fixed Dec 24 2026). The
reply here has every field of MessageResponse, so a new field has to be
stored in it, and then either reaches every form or is explained below.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

from src.api import utils
from src.api.helpers import stream_resume
from src.api.schemas.chat import ChatBatchResponse, MessageResponse
from src.api.utils import (
    build_chat_response,
    build_stream_done_event,
    serialize_messages_for_response,
)
from src.enums import MessageRole

if TYPE_CHECKING:
    from src.db.models import Database, Message, User

# A finished turn never has these: field -> why
ONLY_IN_HISTORY = {
    "role": "the done events are always the assistant's",
    "action": "only on user messages",
    "delivery": "only on what a scheduled item posted; no client was waiting for it",
    "memory_note": "written later, by the background memory review",
    "feedback": "given later, by the reader",
    "ratable": "the client sets it: a reply that just finished was written by a model",
}


@pytest.fixture
def full_reply(
    test_database: Database,
    test_user: User,
    make_run_card: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> Message:
    """A reply with everything a reply can have."""
    monkeypatch.setattr(utils, "db", test_database)
    monkeypatch.setattr(stream_resume, "db", test_database)
    conv = test_database.create_conversation(test_user.id, "Trip")
    msg = test_database.add_message(
        conv.id,
        MessageRole.ASSISTANT,
        "It opens at nine.",
        files=[{"name": "plan.txt", "type": "text/plain", "data": "aGk="}],
        sources=[{"title": "T", "url": "https://example.com"}],
        generated_images=[{"prompt": "a cat"}],
        language="en",
        stop_reason="user",
        annotations=[{"type": "claim", "verdict": "supported", "quote": "nine", "prefix": "at "}],
        grounding={"checked": True},
        research={"run": {"status": "done"}},
        action={
            "type": "verify_claim",
            "source_message_id": None,
            "claim_index": None,
            "quote": "nine",
        },
        artifacts=[{"id": "a", "version": 1, "title": "Plan"}],
        delivery={"kind": "check_in", "label": "Check-in"},
        model_fallback="backup-model",
        topic_notes=[{"id": "n", "title": "Trip", "action": "updated"}],
    )
    test_database.set_memory_note(msg.id, "Saved: likes trains")
    test_database.set_message_feedback(msg.id, test_user.id, conv.id, "wrong", None)
    test_database.save_message_cost(
        msg.id, conv.id, test_user.id, "m", 10, 10, 0.0, stopped_by="cost"
    )
    job = SimpleNamespace(id="job", user_id=test_user.id, conversation_id=conv.id)
    make_run_card(job, message_id=msg.id)
    saved = test_database.get_message_by_id(msg.id)
    assert saved is not None
    return saved


def _history_row(reply: Message, user: User) -> dict[str, Any]:
    return serialize_messages_for_response([reply], user.id)[0]


def _resumed(reply: Message) -> dict[str, Any]:
    chunks = [
        chunk
        for chunk in stream_resume.stream_resume_events(reply.id, after_seq=0)
        if chunk.startswith("data: ")
    ]
    event: dict[str, Any] = json.loads(chunks[-1].removeprefix("data: "))
    return event


def test_the_reply_here_has_every_field(full_reply: Message, test_user: User) -> None:
    row = _history_row(full_reply, test_user)
    missing = [name for name in MessageResponse.model_fields if not row.get(name)]
    assert not missing, f"store these in full_reply: {missing}"


@pytest.mark.parametrize("form", [build_chat_response, build_stream_done_event, _resumed])
def test_a_finished_turn_sends_what_the_history_shows(
    full_reply: Message, test_user: User, form: Callable[[Message], dict[str, Any]]
) -> None:
    row = _history_row(full_reply, test_user)
    expected = {name: value for name, value in row.items() if name not in ONLY_IN_HISTORY}

    sent = form(full_reply)

    assert {name: sent.get(name) for name in expected} == expected


def test_the_batch_schema_lets_every_field_through() -> None:
    """The response is serialized through its schema, which drops unknown fields."""
    dropped = (
        MessageResponse.model_fields.keys()
        - ChatBatchResponse.model_fields.keys()
        - ONLY_IN_HISTORY.keys()
    )
    assert not dropped
