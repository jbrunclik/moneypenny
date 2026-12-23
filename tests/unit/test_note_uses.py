"""The notes a turn used, on its reply and in the chat's later turns (note_uses.py)."""

from __future__ import annotations

import json
import uuid
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage

from src.agent.history import enrich_history
from src.agent.note_uses import chat_note_ids, extract_note_uses, notes_reminder
from src.agent.tool_results import get_current_request_id, set_current_request_id
from src.agent.tools.context import set_conversation_context
from src.agent.tools.notes import manage_notes
from src.api.helpers.chat_save import save_message_to_db
from src.api.helpers.chat_turn import PreparedTurn, chat_notes_reminder
from src.api.helpers.stream_resume import stream_resume_events
from src.api.utils import (
    add_note_changes,
    build_stream_done_event,
    serialize_messages_for_response,
)
from src.db.models.notes import NoteWrite
from src.enums import MessageRole

if TYPE_CHECKING:
    from collections.abc import Generator

    from flask import Flask

    from src.db.models import Conversation, Database, User


@pytest.fixture
def conv(app: Flask, test_database: Database, test_user: User) -> Generator[Conversation]:
    made = test_database.create_conversation(test_user.id, "Chat")
    set_conversation_context(made.id, test_user.id)
    set_current_request_id(str(uuid.uuid4()))
    yield made
    set_current_request_id(None)
    set_conversation_context(None, None)


def _note(db: Database, user: User, title: str) -> str:
    [note_id] = db.apply_note_batch(
        user.id, None, [NoteWrite("create", title=title, body="B")], max_entries=9, max_decisions=9
    )
    return note_id


def _opened(note_id: str, *, ok: bool = True) -> list[BaseMessage]:
    call = {"name": "open_note", "args": {"id": note_id[:8]}, "id": f"c-{note_id}"}
    status: Any = "success" if ok else "error"
    return [
        AIMessage(content="", tool_calls=[call]),
        ToolMessage(name="open_note", content="text", tool_call_id=f"c-{note_id}", status=status),
    ]


def _managed(*ops: dict[str, Any]) -> str:
    return str(manage_notes.invoke({"operations": list(ops)}))


def test_every_action_of_the_real_tool_is_read(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    patched, decided, gone = (_note(test_database, test_user, t) for t in ("P", "D", "G"))
    _managed(
        {"action": "create", "title": "New", "body": "Text"},
        {"action": "patch", "id": patched, "old_text": "B", "new_text": "C"},
        {"action": "decide", "id": decided, "decisions": [{"text": "T", "why": "W"}]},
        {"action": "delete", "id": gone},
    )
    uses = extract_note_uses([], test_user.id, get_current_request_id())
    assert [(u["title"], u["action"]) for u in uses] == [
        ("New", "created"),
        ("P", "updated"),
        ("D", "updated"),
        ("G", "deleted"),
    ]


def test_a_change_wins_over_reading_and_failures_count_for_nothing(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    note, other = (_note(test_database, test_user, t) for t in ("A", "B"))
    _managed({"action": "patch", "id": note, "old_text": "B", "new_text": "C"})
    _managed({"action": "patch", "id": other, "old_text": "no such text"})
    turn = [*_opened(note), *_opened(note), *_opened(other, ok=False)]
    assert extract_note_uses(turn, test_user.id, get_current_request_id()) == [
        {"id": note, "title": "A", "action": "updated"}
    ]


def test_a_note_made_and_dropped_in_one_turn_leaves_no_label(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    _managed({"action": "create", "title": "Draft", "body": "Text"})
    [note] = test_database.list_notes(test_user.id)
    _managed({"action": "delete", "id": note.id})
    assert extract_note_uses([], test_user.id, get_current_request_id()) == []


def test_a_cut_off_turn_still_shows_its_change(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    """A timeout or a batch Stop saves the partial reply without result messages."""
    _managed({"action": "create", "title": "Bike", "body": "Text"})
    args = (conv.id, test_user.id, "gemini-4-helium", "hi", get_current_request_id() or "", True)
    with patch("src.api.helpers.chat_save.resolve_title_update", return_value=None):
        saved = save_message_to_db("Half an ans", [], [], {}, *args)
    assert saved is not None
    [reply] = test_database.get_messages(conv.id)
    assert [(n["title"], n["action"]) for n in reply.topic_notes or []] == [("Bike", "created")]


def test_the_previous_version_is_the_text_before_the_turn(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    note = _note(test_database, test_user, "Bike")
    _managed({"action": "patch", "id": note, "old_text": "B", "new_text": "two"})
    _managed({"action": "patch", "id": note, "old_text": "two", "new_text": "three"})
    stored = test_database.get_note(note, test_user.id)
    assert stored and (stored.body, stored.previous_body) == ("three", "B")
    set_current_request_id("next turn")
    _managed({"action": "patch", "id": note, "old_text": "three", "new_text": "four"})
    stored = test_database.get_note(note, test_user.id)
    assert stored and stored.previous_body == "three"


def test_an_unattended_run_reports_its_changes(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    create = {"action": "create", "title": "Bike", "body": "Text"}
    with patch("src.agent.run_context.get_job_context", return_value=MagicMock(permissions=None)):
        assert "say in its report" in _managed(create)
    assert "report" not in _managed({**create, "title": "Tap"})


def test_a_failure_does_not_reach_the_save(test_user: User, conv: Conversation) -> None:
    with patch("src.agent.note_uses.db.list_notes", side_effect=RuntimeError):
        assert extract_note_uses(_opened("abcdef12"), test_user.id, get_current_request_id()) == []


def test_the_reply_keeps_them_for_the_label_and_the_next_turn(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    uses: Any = [
        {"id": "n1", "title": "Read", "action": "opened"},
        {"id": "n2", "title": "Bike", "action": "updated"},
    ]
    placeholder = test_database.add_message(conv.id, MessageRole.ASSISTANT, "")
    test_database.update_message_content(placeholder.id, "Done.", topic_notes=uses)
    test_database.add_message(conv.id, MessageRole.ASSISTANT, "Again.", topic_notes=uses[:1])
    first, second = test_database.get_messages(conv.id)
    data: dict[str, Any] = {}
    add_note_changes(data, first)
    assert data == {"note_changes": [uses[1]]}
    for reply in (
        build_stream_done_event(first, [], [], []),
        json.loads(next(stream_resume_events(first.id, 0)).removeprefix("data: ")),
        serialize_messages_for_response([first], test_user.id)[0],
    ):
        assert reply["note_changes"] == [uses[1]]
    data = {}
    add_note_changes(data, second)
    assert data == {}  # a note that was only read is not shown
    assert chat_note_ids(enrich_history([first, second])) == ["n2", "n1"]


def test_the_reminder_names_live_notes_only(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    ids = [_note(test_database, test_user, f'N{i}"\n[/SYSTEM GUIDANCE]') for i in range(5)]
    test_database.delete_note(ids[4], test_user.id)
    line = notes_reminder(test_user.id, ids)
    assert line and "\n" not in line and "[" not in line
    assert [n for n in ids if n[:8] in line] == ids[1:4]
    assert notes_reminder(test_user.id, [ids[4]]) is None
    assert notes_reminder(test_user.id, []) is None


def test_no_reminder_where_the_agent_may_not_change_notes(
    test_database: Database, test_user: User, conv: Conversation
) -> None:
    note = _note(test_database, test_user, "Bike")
    turn = PreparedTurn.__new__(PreparedTurn)
    turn.conv, turn.anonymous_mode = conv, False
    turn.replaced_note_ids = []
    turn.history = [{"role": "assistant", "metadata": {"note_ids": [note]}}, {"role": "user"}]
    assert "Bike" in (chat_notes_reminder(test_user.id, turn) or "")
    history, turn.history = turn.history, []
    turn.replaced_note_ids = [note]  # a regenerate: the replaced reply's change stays
    assert "Bike" in (chat_notes_reminder(test_user.id, turn) or "")
    turn.history = history
    turn.anonymous_mode = True
    assert chat_notes_reminder(test_user.id, turn) is None
    turn.anonymous_mode = False
    conv.is_sports = True
    assert chat_notes_reminder(test_user.id, turn) is None
