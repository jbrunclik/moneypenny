"""The background memory review pass (src/agent/memory_review.py)."""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest

from src.agent import flex, memory_review, side_models
from src.agent.memory_review import (
    UnreadableReviewError,
    format_note,
    parse_ops,
    review_messages,
)
from src.config import Config
from src.enums import MessageRole

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User


def test_parse_ops_fenced_json() -> None:
    text = '```json\n[{"action": "add", "content": "Owns a beagle", "category": "fact"}]\n```'
    assert parse_ops(text) == [{"action": "add", "content": "Owns a beagle", "category": "fact"}]


def test_parse_ops_drops_delete_and_unknown() -> None:
    text = json.dumps(
        [
            {"action": "delete", "id": "m1"},
            {"action": "update", "id": "m1"},
            "add",
            {"action": "patch", "id": "m1", "old_text": "a", "new_text": "b"},
        ]
    )
    assert parse_ops(text) == [{"action": "patch", "id": "m1", "old_text": "a", "new_text": "b"}]


def test_parse_ops_caps_at_max_ops(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "MEMORY_REVIEW_MAX_OPS", 2)
    ops = [{"action": "add", "content": f"fact {i}", "category": "fact"} for i in range(5)]
    assert len(parse_ops(json.dumps(ops))) == 2


@pytest.mark.parametrize("text", ["sure!", '{"action": "add"}', "", "[1, 2"])
def test_an_unreadable_reply_fails_the_pass(text: str) -> None:
    """Dec 9 2026 review: an unreadable reply read as "nothing to remember", and
    the cursor moved past the messages for good. Failing, the pass is retried
    from the same cursor on the next turn."""
    with pytest.raises(UnreadableReviewError):
        parse_ops(text)


def test_an_empty_list_is_nothing_to_remember() -> None:
    assert parse_ops("[]") == []


def test_format_note_one_two_and_more() -> None:
    assert format_note(["A"]) == "A"
    assert format_note(["A", "B"]) == "A, B"
    assert format_note(["A", "B", "C"]) == "A, B, and 1 more"


def test_format_note_truncates_long_items() -> None:
    note = format_note(["x" * 100])
    assert len(note) == 60
    assert note.endswith("…")


class _FakeModels:
    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.prompts: list[str] = []
        self.thoughts = 0

    def generate_content(self, *, model: str, contents: str, config: Any) -> Any:
        self.prompts.append(contents)
        return SimpleNamespace(
            text=self.reply,
            usage_metadata=SimpleNamespace(
                prompt_token_count=900,
                candidates_token_count=40,
                thoughts_token_count=self.thoughts,
            ),
        )


@pytest.fixture
def fake_model(monkeypatch: pytest.MonkeyPatch, test_database: Database) -> _FakeModels:
    import src.agent.tools.memory as memory_module

    monkeypatch.setattr(memory_module, "db", test_database)
    monkeypatch.setattr(memory_review, "db", test_database)
    models = _FakeModels("[]")
    monkeypatch.setattr(side_models, "shared_genai_client", lambda: SimpleNamespace(models=models))
    # The review runs on Flex (src/agent/flex.py), which has its own client
    monkeypatch.setattr(flex, "shared_genai_client", lambda: SimpleNamespace(models=models))
    return models


def _chat(db: Database, conv: Conversation) -> list[Any]:
    db.add_message(conv.id, MessageRole.USER, "Dinner ideas? Ema has ballet every Tuesday.")
    db.add_message(conv.id, MessageRole.ASSISTANT, "How about risotto?")
    return db.get_messages(conv.id)


def test_review_messages_builds_prompt_with_bank_and_deleted(
    fake_model: _FakeModels,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    kept = test_database.add_memory(test_user.id, "Lives in Brno", "fact")
    gone = test_database.add_memory(test_user.id, "Plays chess", "context")
    test_database.delete_memory(gone.id, test_user.id)
    test_database.add_message(
        test_conversation.id,
        MessageRole.ASSISTANT,
        "Here is what the page says.",
        tool_outputs=[{"name": "fetch_url", "output": "TOOL OUTPUT SECRET"}],
    )
    messages = _chat(test_database, test_conversation)

    review_messages(test_user.id, test_conversation.id, messages)

    [prompt] = fake_model.prompts
    assert kept.id in prompt and "Lives in Brno" in prompt
    assert "Plays chess" in prompt
    assert prompt.index("Plays chess") > prompt.index("do not re-add")
    assert "Ema has ballet every Tuesday" in prompt
    assert "TOOL OUTPUT SECRET" not in prompt


def test_review_prompt_fences_the_conversation_with_a_random_boundary(
    fake_model: _FakeModels,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    messages = _chat(test_database, test_conversation)
    review_messages(test_user.id, test_conversation.id, messages)
    review_messages(test_user.id, test_conversation.id, messages)

    first, second = fake_model.prompts
    tag = re.search(r"<(conversation-[0-9a-f]{16})>", first)
    assert tag is not None
    assert f"</{tag.group(1)}>" in first
    assert tag.group(1) not in second


def test_review_messages_applies_each_op_independently(
    fake_model: _FakeModels,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    fake_model.reply = json.dumps(
        [
            {"action": "patch", "id": "missing", "old_text": "a", "new_text": "b"},
            {"action": "add", "content": "Ema - ballet on Tuesdays", "category": "fact"},
        ]
    )

    result = review_messages(
        test_user.id, test_conversation.id, _chat(test_database, test_conversation)
    )

    assert result.applied == ["Ema - ballet on Tuesdays"]
    assert result.ops == [
        {"action": "add", "content": "Ema - ballet on Tuesdays", "category": "fact"}
    ]
    assert (result.input_tokens, result.output_tokens) == (900, 40)


def test_thinking_tokens_are_billed_as_output(
    fake_model: _FakeModels, test_database: Database, test_conversation: Conversation
) -> None:
    fake_model.thoughts = 60

    result = memory_review.review_messages(
        test_conversation.user_id, test_conversation.id, _chat(test_database, test_conversation)
    )

    assert result.output_tokens == 100


# ---- open loops: the review's remind operation (Dec 9 2026)

_NOW = datetime(2026, 12, 9, 10, 0, tzinfo=UTC)  # a Wednesday
_ADD = {"action": "add", "content": "Ema - ballet on Tuesdays", "category": "fact"}


def _remind(at: str = "2026-12-11T09:00", text: str = "Call the plumber") -> dict[str, str]:
    return {"action": "remind", "text": text, "at": at}


@pytest.fixture
def frozen(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory_review, "utc_now", lambda: _NOW)
    monkeypatch.setattr(memory_review, "local_today", lambda: date(2026, 12, 9))


def test_a_remind_op_is_kept_apart_from_memory_ops(
    fake_model: _FakeModels,
    frozen: None,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    fake_model.reply = json.dumps([_ADD, _remind()])
    result = review_messages(
        test_user.id, test_conversation.id, _chat(test_database, test_conversation)
    )
    assert result.applied == ["Ema - ballet on Tuesdays"]
    assert result.ops == [_ADD]
    assert result.reminder is not None and result.reminder.text == "Call the plumber"
    assert result.dropped_reminder is None


def test_only_the_first_remind_op_counts(
    fake_model: _FakeModels,
    frozen: None,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    fake_model.reply = json.dumps([_remind(), _remind(text="Book the dentist")])
    result = review_messages(
        test_user.id, test_conversation.id, _chat(test_database, test_conversation)
    )
    assert result.reminder is not None and result.reminder.text == "Call the plumber"
    # Counted on the offered line, not logged as a drop beside it
    assert result.dropped_reminder is None
    assert result.extra_reminders == 1


def test_a_bad_remind_op_does_not_stop_the_memory_ops(
    fake_model: _FakeModels,
    frozen: None,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    fake_model.reply = json.dumps([_remind(at="2026-12-08T09:00"), _ADD])
    result = review_messages(
        test_user.id, test_conversation.id, _chat(test_database, test_conversation)
    )
    assert result.reminder is None
    assert result.dropped_reminder == "past"
    assert result.applied == ["Ema - ballet on Tuesdays"]


def test_the_prompt_names_the_weekday_and_the_remind_operation(
    fake_model: _FakeModels,
    frozen: None,
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    prompt = memory_review.build_prompt(test_user.id, _chat(test_database, test_conversation))
    assert "2026-12-09 (Wednesday)" in prompt
    assert '"action": "remind"' in prompt
