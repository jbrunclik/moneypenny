"""When the background memory review runs (src/api/helpers/memory_review_trigger.py)."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import pytest
from langchain_core.messages import AIMessage

from src.agent import open_loops
from src.agent.memory_review import ReviewResult
from src.agent.open_loops import ReminderOffer
from src.api.helpers import memory_review_trigger as trigger
from src.config import Config
from src.enums import MessageRole
from src.services.costs import calculate_token_cost

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User


class _Reviewer:
    def __init__(self) -> None:
        self.calls: list[list[Any]] = []
        self.result = ReviewResult(applied=["Ema - ballet on Tuesdays"], input_tokens=1000)
        self.error: Exception | None = None

    def __call__(
        self, user_id: str, conversation_id: str, messages: list[Any], project: Any = None
    ) -> ReviewResult:
        self.calls.append(messages)
        if self.error:
            raise self.error
        return self.result


@pytest.fixture
def reviewer(monkeypatch: pytest.MonkeyPatch, test_database: Database) -> _Reviewer:
    fake = _Reviewer()
    monkeypatch.setattr(trigger, "db", test_database)
    monkeypatch.setattr(trigger, "review_messages", fake)
    monkeypatch.setattr(trigger, "_start", lambda fn: fn())
    monkeypatch.setattr(Config, "MEMORY_REVIEW_ENABLED", True)
    monkeypatch.setattr(Config, "MEMORY_REVIEW_EVERY_TURNS", 6)
    monkeypatch.setattr(Config, "MEMORY_REVIEW_MAX_TURNS", 12)
    return fake


def _turn(db: Database, conv: Conversation, i: int, tools: list[str] | None = None) -> str:
    """Save one user turn and its reply, then tell the trigger."""
    db.add_message(conv.id, MessageRole.USER, f"question {i}")
    reply = db.add_message(conv.id, MessageRole.ASSISTANT, f"answer {i}")
    calls = [{"name": name, "args": {}, "id": f"c{i}"} for name in tools or []]
    trigger.note_turn(conv.id, conv.user_id, reply.id, [AIMessage(content="", tool_calls=calls)])
    return reply.id


def _state(db: Database, conv: Conversation) -> dict[str, Any]:
    raw = db.kv_get(conv.user_id, trigger.KV_NAMESPACE, conv.id)
    return json.loads(raw) if raw else {}


def _turns(db: Database, conv: Conversation) -> int | None:
    raw = db.kv_get(conv.user_id, trigger.KV_NAMESPACE, f"{conv.id}:turns")
    return int(raw) if raw is not None else None


def _note(db: Database, conv: Conversation, message_id: str) -> str | None:
    return next(m.memory_note for m in db.get_messages(conv.id) if m.id == message_id)


def test_counts_turns_and_fires_at_threshold(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    ids = [_turn(test_database, test_conversation, i) for i in range(5)]
    assert reviewer.calls == []
    assert _turns(test_database, test_conversation) == 5

    sixth = _turn(test_database, test_conversation, 5)

    assert len(reviewer.calls) == 1
    assert len(reviewer.calls[0]) == 12
    assert _note(test_database, test_conversation, sixth) == "Ema - ballet on Tuesdays"
    assert _note(test_database, test_conversation, ids[0]) is None


def test_manage_memory_turn_resets_counter_keeps_cursor(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    for i in range(4):
        _turn(test_database, test_conversation, i)
    _turn(test_database, test_conversation, 4, tools=["manage_memory"])

    assert _turns(test_database, test_conversation) == 0
    assert _state(test_database, test_conversation).get("cursor") is None

    for i in range(5, 11):
        _turn(test_database, test_conversation, i)
    # The pass still reads the turns before the agent's own memory call
    assert reviewer.calls[0][0].content == "question 0"


def test_review_reads_from_cursor_capped_at_max_turns(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(Config, "MEMORY_REVIEW_EVERY_TURNS", 20)
    for i in range(20):
        _turn(test_database, test_conversation, i)

    [messages] = reviewer.calls
    assert len(messages) == 24
    assert messages[0].content == "question 8"
    assert messages[-1].content == "answer 19"


def test_cursor_moves_to_last_reviewed_message_on_success(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    assert _state(test_database, test_conversation)["cursor"] == last

    for i in range(6, 12):
        _turn(test_database, test_conversation, i)
    assert reviewer.calls[1][0].content == "question 6"


def test_failure_keeps_cursor_and_never_raises(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    reviewer.error = RuntimeError("model down")
    for i in range(6):
        _turn(test_database, test_conversation, i)

    assert _state(test_database, test_conversation).get("cursor") is None


def test_all_rejected_moves_cursor_without_label(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    reviewer.result = ReviewResult()
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]

    assert _note(test_database, test_conversation, last) is None
    assert _state(test_database, test_conversation)["cursor"] == last


def test_second_pass_skipped_while_one_runs(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held: list[Callable[[], None]] = []
    monkeypatch.setattr(trigger, "_start", held.append)
    for i in range(12):
        _turn(test_database, test_conversation, i)

    assert len(held) == 1
    held[0]()
    assert len(reviewer.calls) == 1


@pytest.mark.parametrize("kind", ["anonymous", "planning", "disabled", "agent"])
def test_skips_anonymous_planning_and_disabled(
    kind: str,
    reviewer: _Reviewer,
    test_database: Database,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if kind == "disabled":
        monkeypatch.setattr(Config, "MEMORY_REVIEW_ENABLED", False)
        conv = test_database.create_conversation(test_user.id, "chat")
    elif kind == "anonymous":
        conv = test_database.create_conversation(test_user.id, "chat")
        test_database.set_conversation_anonymous_mode(conv.id, test_user.id, True)
    elif kind == "agent":
        # Agent runs save their trigger (with another agent's text) as user
        # messages: never a source of memories
        agent = test_database.create_standing_chat(test_user.id, "Watcher", "Watch VWCE")
        conv = test_database.get_conversation(agent.conversation_id, test_user.id)
        assert conv is not None
    else:
        conv = test_database.get_or_create_planner_conversation(test_user.id)
    for i in range(6):
        _turn(test_database, conv, i)

    assert reviewer.calls == []
    assert _state(test_database, conv) == {}
    assert _turns(test_database, conv) is None


def test_records_cost_on_the_triggering_reply(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    for i in range(5):
        _turn(test_database, test_conversation, i)
    test_database.add_message(test_conversation.id, MessageRole.USER, "q")
    reply = test_database.add_message(test_conversation.id, MessageRole.ASSISTANT, "a")
    test_database.save_message_cost(
        reply.id, test_conversation.id, test_conversation.user_id, "m", 1, 1, 0.01
    )

    trigger.note_turn(test_conversation.id, test_conversation.user_id, reply.id, [])

    cost = test_database.get_message_cost(reply.id)
    assert cost is not None and cost["cost_usd"] > 0.01


@pytest.mark.parametrize("tier", ["standard", "flex"])
def test_a_flex_review_costs_the_flex_share(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation, tier: str
) -> None:
    reviewer.result = ReviewResult(
        input_tokens=1_000_000, service_tier=tier, model="gemini-4-hydrogen"
    )
    for i in range(5):
        _turn(test_database, test_conversation, i)
    test_database.add_message(test_conversation.id, MessageRole.USER, "q")
    reply = test_database.add_message(test_conversation.id, MessageRole.ASSISTANT, "a")
    test_database.save_message_cost(
        reply.id, test_conversation.id, test_conversation.user_id, "m", 1, 1, 0.0
    )

    trigger.note_turn(test_conversation.id, test_conversation.user_id, reply.id, [])

    full = calculate_token_cost("gemini-4-hydrogen", 1_000_000, 0)
    share = Config.FLEX_PRICE_RATIO if tier == "flex" else 1.0
    cost = test_database.get_message_cost(reply.id)
    assert cost is not None and cost["cost_usd"] == pytest.approx(full * share)


def test_deleted_cursor_falls_back_to_its_time(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    """A regenerate deletes the reviewed reply: the next pass starts after its
    time, not from the beginning (no reread, no duplicate adds)."""
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    test_database.delete_message(last, test_conversation.user_id)

    for i in range(6, 12):
        _turn(test_database, test_conversation, i)

    assert reviewer.calls[1][0].content == "question 6"


def test_a_turn_never_overwrites_a_finished_pass_cursor(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Another worker's pass moves the cursor while this turn is counted: the
    turn must not write the old cursor back (two gunicorn workers)."""
    first = _turn(test_database, test_conversation, 0)
    moved = json.dumps({"cursor": first, "cursor_at": None})
    real_get, real_inc = test_database.kv_get, test_database.kv_increment
    fired: list[bool] = []

    def pass_lands_meanwhile() -> None:
        if not fired:
            fired.append(True)
            test_database.kv_set(
                test_conversation.user_id, trigger.KV_NAMESPACE, test_conversation.id, moved
            )

    def kv_get(user_id: str, namespace: str, key: str) -> str | None:
        value = real_get(user_id, namespace, key)
        if namespace == trigger.KV_NAMESPACE:
            pass_lands_meanwhile()
        return value

    def kv_increment(user_id: str, namespace: str, key: str, delta: int = 1) -> int:
        if namespace == trigger.KV_NAMESPACE:
            pass_lands_meanwhile()
        return real_inc(user_id, namespace, key, delta)

    monkeypatch.setattr(test_database, "kv_get", kv_get)
    monkeypatch.setattr(test_database, "kv_increment", kv_increment)

    _turn(test_database, test_conversation, 1)

    assert fired
    assert _state(test_database, test_conversation)["cursor"] == first


def test_state_saved_before_the_counter_split_keeps_its_cursor(
    reviewer: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    test_database.add_message(test_conversation.id, MessageRole.USER, "old question")
    old = test_database.add_message(test_conversation.id, MessageRole.ASSISTANT, "old answer")
    test_database.kv_set(
        test_conversation.user_id,
        trigger.KV_NAMESPACE,
        test_conversation.id,
        json.dumps({"turns": 3, "cursor": old.id, "cursor_at": None}),
    )

    for i in range(6):
        _turn(test_database, test_conversation, i)

    assert reviewer.calls[0][0].content == "question 0"


def test_pass_stops_at_its_triggering_reply(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The next turn may already be in flight when the pass reads: it must not
    review (or move the cursor past) a half-finished turn."""
    held: list[Callable[[], None]] = []
    monkeypatch.setattr(trigger, "_start", held.append)
    trigger_id = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    test_database.add_message(test_conversation.id, MessageRole.USER, "next question")
    test_database.add_message(test_conversation.id, MessageRole.ASSISTANT, "")  # streaming

    held[0]()

    assert reviewer.calls[0][-1].content == "answer 5"
    assert _state(test_database, test_conversation)["cursor"] == trigger_id


def test_regenerated_reply_gets_the_note_and_cost(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held: list[Callable[[], None]] = []
    monkeypatch.setattr(trigger, "_start", held.append)
    trigger_id = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    test_database.delete_message(trigger_id, test_conversation.user_id)
    redo = test_database.add_message(test_conversation.id, MessageRole.ASSISTANT, "answer 5 again")
    test_database.save_message_cost(
        redo.id, test_conversation.id, test_conversation.user_id, "m", 1, 1, 0.01
    )

    held[0]()

    assert reviewer.calls[0][-1].content == "question 5"
    assert _note(test_database, test_conversation, redo.id) == "Ema - ballet on Tuesdays"
    cost = test_database.get_message_cost(redo.id)
    assert cost is not None and cost["cost_usd"] > 0.01


def test_trigger_failure_log_names_the_chat(
    reviewer: _Reviewer,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def boom(conv_id: str, user_id: str) -> bool:
        raise RuntimeError("db gone")

    monkeypatch.setattr(trigger, "_eligible", boom)

    trigger.note_turn(test_conversation.id, test_conversation.user_id, "m1", [])

    [record] = [r for r in caplog.records if r.getMessage() == "Memory review trigger failed"]
    assert getattr(record, "conversation_id", None) == test_conversation.id
    assert getattr(record, "user_id", None) == test_conversation.user_id


def test_passes_at_the_cap_are_skipped_and_reviewed_later(
    reviewer: _Reviewer,
    test_database: Database,
    test_conversation: Conversation,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A Flex pass can wait minutes, so threads waiting at once are capped; the
    skipped window stays unreviewed (cursor unmoved) for the next pass."""
    monkeypatch.setattr(Config, "MEMORY_REVIEW_MAX_RUNNING", 1)
    monkeypatch.setattr(trigger, "_running", {"another-chat"})
    for i in range(6):
        _turn(test_database, test_conversation, i)
    assert reviewer.calls == []

    trigger._running.clear()
    for i in range(6, 12):
        _turn(test_database, test_conversation, i)
    [reviewed] = reviewer.calls
    assert next(m.content for m in reviewed if m.role == "user") == "question 0"


# ---- open loops: the pass files the review's reminder card (Dec 9 2026)


@pytest.fixture
def offering(
    reviewer: _Reviewer, monkeypatch: pytest.MonkeyPatch, test_database: Database
) -> _Reviewer:
    monkeypatch.setattr(open_loops, "db", test_database)
    reviewer.result = ReviewResult(
        applied=[],
        reminder=ReminderOffer("Call the plumber", datetime(2099, 12, 11, 8, tzinfo=UTC)),
    )
    return reviewer


def _cards(db: Database, message_id: str) -> list[Any]:
    return db.proposals_for_messages([message_id]).get(message_id, [])


def test_a_pass_files_the_card_on_the_latest_reply(
    offering: _Reviewer, test_database: Database, test_conversation: Conversation
) -> None:
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    [card] = _cards(test_database, last)
    assert (card.kind, card.state, card.request_id) == ("schedule_item", "pending", "memory-review")


def test_no_card_when_the_user_wrote_on(
    offering: _Reviewer,
    monkeypatch: pytest.MonkeyPatch,
    test_database: Database,
    test_conversation: Conversation,
    caplog: pytest.LogCaptureFixture,
) -> None:
    review = offering.__call__

    def wrote_on(*args: Any, **kwargs: Any) -> ReviewResult:
        # The user's next message lands while the pass runs
        test_database.add_message(test_conversation.id, MessageRole.USER, "and another thing")
        return review(*args, **kwargs)

    monkeypatch.setattr(trigger, "review_messages", wrote_on)
    caplog.set_level(logging.INFO)
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    assert _cards(test_database, last) == []
    assert any(
        r.getMessage() == "Open loop dropped" and getattr(r, "reason", "") == "user wrote on"
        for r in caplog.records
    )


def test_no_card_when_already_offered(
    offering: _Reviewer,
    monkeypatch: pytest.MonkeyPatch,
    test_database: Database,
    test_conversation: Conversation,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(trigger, "already_offered", lambda *_: True)
    caplog.set_level(logging.INFO)
    last = [_turn(test_database, test_conversation, i) for i in range(6)][-1]
    assert _cards(test_database, last) == []
    assert any(getattr(r, "reason", "") == "already offered" for r in caplog.records)


def test_no_reply_to_carry_the_card_has_its_own_reason(
    offering: _Reviewer,
    monkeypatch: pytest.MonkeyPatch,
    test_database: Database,
    test_conversation: Conversation,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(trigger, "_note_target", lambda *_: None)
    caplog.set_level(logging.INFO)
    for i in range(6):
        _turn(test_database, test_conversation, i)
    assert any(getattr(r, "reason", "") == "no reply" for r in caplog.records)


def test_a_card_that_fails_to_file_names_its_chat(
    offering: _Reviewer,
    monkeypatch: pytest.MonkeyPatch,
    test_database: Database,
    test_conversation: Conversation,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(*_: object, **__: object) -> None:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(trigger, "file_reminder_card", broken)
    for i in range(6):
        _turn(test_database, test_conversation, i)
    [line] = [r for r in caplog.records if r.getMessage() == "Open loop not filed"]
    assert getattr(line, "conversation_id", None) == test_conversation.id
