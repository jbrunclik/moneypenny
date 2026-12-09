"""Answer feedback storage: one row per reply and person, outliving the reply
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md)."""

from __future__ import annotations

from datetime import timedelta

import pytest

from src.db.models import Database, User
from src.enums import MessageRole


def _reply(db: Database, user: User, model: str = "gpt-5.2") -> tuple[str, str]:
    conv = db.create_conversation(user.id, "Boiler")
    db.add_message(conv.id, MessageRole.USER, "Why is the boiler knocking?")
    reply = db.add_message(conv.id, MessageRole.ASSISTANT, "Limescale, probably.")
    db.save_message_cost(reply.id, conv.id, user.id, model, 100, 20, 0.001)
    return conv.id, reply.id


def _seq(db: Database, user: User, conv_id: str) -> int:
    return {c.conversation_id: c.seq for c in db.get_conversation_changes(user.id, 0, 1000)}[
        conv_id
    ]


def test_set_stores_reason_model_and_kind(test_database: Database, test_user: User) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    stored = test_database.set_message_feedback(reply_id, test_user.id, conv_id, "wrong", None)
    assert (stored.reason, stored.note, stored.model, stored.job_run) == (
        "wrong",
        None,
        "gpt-5.2",
        False,
    )
    assert test_database.feedback_for_messages([reply_id], test_user.id)[reply_id] == stored


def test_change_keeps_one_row_and_created_at(
    test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    first = test_database.set_message_feedback(
        reply_id, test_user.id, conv_id, "other", "It mixed up the dates"
    )
    later = first.updated_at + timedelta(minutes=5)
    monkeypatch.setattr("src.db.models.message_feedback.utc_now", lambda: later)
    second = test_database.set_message_feedback(reply_id, test_user.id, conv_id, "too_long", None)
    assert (second.reason, second.note) == ("too_long", None)
    assert second.created_at == first.created_at
    assert second.updated_at == later
    assert len(test_database.feedback_for_messages([reply_id], test_user.id)) == 1


def test_clear_removes_it(test_database: Database, test_user: User) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    test_database.set_message_feedback(reply_id, test_user.id, conv_id, "wrong", None)
    assert test_database.clear_message_feedback(reply_id, test_user.id) is True
    assert test_database.feedback_for_messages([reply_id], test_user.id) == {}
    assert test_database.clear_message_feedback(reply_id, test_user.id) is False


def test_feedback_outlives_its_reply(test_database: Database, test_user: User) -> None:
    # A down, then Regenerate: the reply row goes, the measurement stays
    conv_id, reply_id = _reply(test_database, test_user)
    test_database.set_message_feedback(reply_id, test_user.id, conv_id, "wrong", None)
    assert test_database.delete_message(reply_id, test_user.id)
    kept = test_database.feedback_for_messages([reply_id], test_user.id)
    assert kept[reply_id].model == "gpt-5.2"


def test_a_deleted_conversation_takes_it(test_database: Database, test_user: User) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    test_database.set_message_feedback(reply_id, test_user.id, conv_id, "wrong", None)
    assert test_database.delete_conversation(conv_id, test_user.id)
    assert test_database.feedback_for_messages([reply_id], test_user.id) == {}


def test_only_the_viewers_rows(test_database: Database, test_user: User) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    other = test_database.get_or_create_user(email="other@example.com", name="Other")
    test_database.set_message_feedback(reply_id, other.id, conv_id, "too_long", None)
    assert test_database.feedback_for_messages([reply_id], test_user.id) == {}
    assert test_database.feedback_for_messages([reply_id], other.id)[reply_id].reason == "too_long"


def test_feedback_bumps_the_sync_cursor(test_database: Database, test_user: User) -> None:
    conv_id, reply_id = _reply(test_database, test_user)
    seqs = [_seq(test_database, test_user, conv_id)]
    test_database.set_message_feedback(reply_id, test_user.id, conv_id, "wrong", None)
    seqs.append(_seq(test_database, test_user, conv_id))
    test_database.set_message_feedback(reply_id, test_user.id, conv_id, "too_long", None)
    seqs.append(_seq(test_database, test_user, conv_id))
    test_database.clear_message_feedback(reply_id, test_user.id)
    seqs.append(_seq(test_database, test_user, conv_id))
    assert seqs == sorted(set(seqs)), seqs  # each step moved it on
