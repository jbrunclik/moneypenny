"""Unit tests for resumable streams: event journal + resume generator."""

from __future__ import annotations

import json
import queue
import threading
from typing import TYPE_CHECKING

import pytest

from src.api.helpers.chat_turn import TurnContext
from src.config import Config
from src.enums import MessageRole

if TYPE_CHECKING:
    from src.db.models import Database, User


# ============ Journal DB Mixin ============


class TestStreamJournalMixin:
    def test_append_and_get_after_seq(self, test_database: Database) -> None:
        test_database.journal_append_events(
            "msg-1", [(1, '{"type":"token"}'), (2, '{"type":"token2"}'), (3, '{"type":"end"}')]
        )
        events = test_database.journal_get_events("msg-1", after_seq=1)
        assert [seq for seq, _ in events] == [2, 3]

    def test_get_unknown_message_empty(self, test_database: Database) -> None:
        assert test_database.journal_get_events("nope", 0) == []

    def test_duplicate_seq_ignored(self, test_database: Database) -> None:
        test_database.journal_append_events("msg-2", [(1, "a")])
        test_database.journal_append_events("msg-2", [(1, "b"), (2, "c")])
        events = test_database.journal_get_events("msg-2", 0)
        assert events == [(1, "a"), (2, "c")]

    def test_cleanup_removes_old_rows(self, test_database: Database) -> None:
        test_database.journal_append_events("msg-3", [(1, "a")])
        assert test_database.journal_cleanup(max_age_seconds=0) >= 1
        assert test_database.journal_get_events("msg-3", 0) == []


# ============ Producer Journaling ============


class _ThreeTokenAgent:
    """Fake agent emitting three tokens and a final event."""

    def stream_chat_events(self, *args: object, **kwargs: object):
        yield {"type": "token", "text": "a"}
        yield {"type": "token", "text": "b"}
        yield {"type": "tool_start", "tool": "web_search"}
        yield {
            "type": "final",
            "content": "ab",
            "result_messages": [],
            "tool_results": [],
            "usage_info": {},
        }


class TestProducerJournaling:
    def test_events_journaled_with_seq_and_stream_end(
        self, test_database: Database, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from src.api.helpers import stream_producer, stream_resume

        monkeypatch.setattr(stream_resume, "db", test_database)
        monkeypatch.setattr(stream_producer, "db", test_database)
        q: queue.Queue = queue.Queue()
        final_results: dict = {"ready": False, "saved": False}

        stream_producer.stream_events(
            _ThreeTokenAgent(),
            q,
            final_results,
            TurnContext(
                request_id="req-1",
                conv_id="conv-1",
                user_id="user-1",
                message_text="hello",
                user_name="Alice",
            ),
            journal_message_id="assist-msg-1",
        )

        events = test_database.journal_get_events("assist-msg-1", 0)
        parsed = [json.loads(e) for _, e in events]
        types = [p["type"] for p in parsed]
        # token/token/tool_start journaled; final is NOT; stream_end terminates
        assert types == ["token", "token", "tool_start", "stream_end"]
        assert [p["seq"] for p in parsed] == [1, 2, 3, 4]
        # live queue events carry the same seq for client-side tracking
        live = []
        while True:
            item = q.get_nowait()
            if item is None:
                break
            live.append(item)
        assert [e.get("seq") for e in live if e.get("type") == "token"] == [1, 2]


class _StopDuringToolAgent:
    """Fake agent: Stop lands while a tool runs (the poller thread cancels)."""

    def stream_chat_events(self, *args: object, **kwargs: object):
        from src.agent import cancellation

        yield {"type": "tool_start", "tool": "research"}
        token = cancellation._current_token()
        assert token is not None
        poller = threading.Thread(target=token.cancel)
        poller.start()
        poller.join()
        yield {
            "type": "final",
            "content": "",
            "result_messages": [],
            "tool_results": [],
            "usage_info": {},
            "stop_reason": "user",
        }


class TestStoppingJournaled:
    def test_stopping_event_is_journaled_for_resumed_readers(
        self, test_database: Database, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A reload-resumed reader must see the Stop acknowledgement too, or
        its grace abort fires during a long tool."""
        from src.api.helpers import stream_producer, stream_resume

        monkeypatch.setattr(stream_resume, "db", test_database)
        monkeypatch.setattr(stream_producer, "db", test_database)

        stream_producer.stream_events(
            _StopDuringToolAgent(),
            queue.Queue(),
            {"ready": False, "saved": False},
            TurnContext(
                request_id="req-stop",
                conv_id="conv-1",
                user_id="user-1",
                message_text="hello",
                user_name="Alice",
            ),
            journal_message_id="assist-msg-stop",
        )

        parsed = [json.loads(e) for _, e in test_database.journal_get_events("assist-msg-stop", 0)]
        assert [p["type"] for p in parsed] == ["tool_start", "stopping", "stream_end"]
        assert [p["seq"] for p in parsed] == [1, 2, 3]


# ============ Resume Generator ============


def _drain_sse(gen) -> list[dict]:
    return [json.loads(chunk[len("data: ") :]) for chunk in gen if chunk.startswith("data: ")]


class TestStreamResumeEvents:
    @pytest.fixture(autouse=True)
    def _patch_db(self, test_database: Database, monkeypatch: pytest.MonkeyPatch):
        from src.api.helpers import stream_resume

        monkeypatch.setattr(stream_resume, "db", test_database)
        yield

    def _make_message(self, test_database: Database, test_user: User, content: str = "") -> str:
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, content)
        return msg.id

    def test_replays_after_seq_and_emits_done(
        self, test_database: Database, test_user: User
    ) -> None:
        from src.api.helpers.stream_resume import stream_resume_events

        msg_id = self._make_message(test_database, test_user, content="full answer")
        test_database.journal_append_events(
            msg_id,
            [
                (1, json.dumps({"type": "token", "text": "full ", "seq": 1})),
                (2, json.dumps({"type": "token", "text": "answer", "seq": 2})),
                (3, json.dumps({"type": "stream_end", "seq": 3})),
            ],
        )

        events = _drain_sse(stream_resume_events(msg_id, after_seq=1))
        types = [e["type"] for e in events]
        assert types == ["token", "done"]
        assert events[0]["seq"] == 2  # only events after the client's offset
        assert events[1]["content"] == "full answer"

    def test_done_without_journal_when_message_saved(
        self, test_database: Database, test_user: User
    ) -> None:
        """Journal swept but the message is saved -> immediate done."""
        from src.api.helpers.stream_resume import stream_resume_events

        msg_id = self._make_message(test_database, test_user, content="late answer")
        events = _drain_sse(stream_resume_events(msg_id, after_seq=0))
        assert [e["type"] for e in events] == ["done"]
        assert events[0]["content"] == "late answer"

    def test_done_carries_stop_reason_of_a_stopped_turn(
        self, test_database: Database, test_user: User
    ) -> None:
        """A client resuming a stopped turn must see "Stopped" too."""
        from src.api.helpers.stream_resume import stream_resume_events

        msg_id = self._make_message(test_database, test_user)
        test_database.update_message_content(msg_id, "partial", stop_reason="user")
        events = _drain_sse(stream_resume_events(msg_id, after_seq=0))
        assert events[0]["type"] == "done"
        assert events[0]["stop_reason"] == "user"

    def test_done_carries_grounding_and_research(
        self, test_database: Database, test_user: User
    ) -> None:
        """A resumed reply must decorate like a live one: claims, report chip, offer."""
        from src.api.helpers.stream_resume import stream_resume_events

        msg_id = self._make_message(test_database, test_user)
        annotations = [{"type": "claim", "verdict": "supported", "quote": "x", "source": 1}]
        grounding = {"checked": True, "source_count": 1}
        research = {"run": {"round": 1, "sub_questions": ["a"]}}
        test_database.update_message_content(
            msg_id, "report x", annotations=annotations, grounding=grounding, research=research
        )
        done = _drain_sse(stream_resume_events(msg_id, after_seq=0))[0]
        assert done["annotations"] == annotations
        assert done["grounding"] == grounding
        assert done["research"] == research

    def test_resume_failed_when_placeholder_deleted(
        self, monkeypatch: pytest.MonkeyPatch, test_database: Database
    ) -> None:
        """stream_end + no message row -> RESUME_FAILED error event."""
        from src.api.helpers.stream_resume import stream_resume_events

        test_database.journal_append_events(
            "gone-msg", [(1, json.dumps({"type": "stream_end", "seq": 1}))]
        )
        events = _drain_sse(stream_resume_events("gone-msg", after_seq=0))
        assert [e["type"] for e in events] == ["error"]
        assert events[0]["code"] == "RESUME_FAILED"


class TestResumeStallBound:
    @pytest.fixture(autouse=True)
    def _patch_db(self, test_database: Database, monkeypatch: pytest.MonkeyPatch):
        from src.api.helpers import stream_resume

        monkeypatch.setattr(stream_resume, "db", test_database)
        yield

    def test_dead_producer_ends_resume_promptly(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Journal with no stream_end and no progress -> RESUME_FAILED, not a
        CHAT_TIMEOUT_SECONDS-long keepalive hold (process killed mid-turn)."""
        from src.api.helpers.stream_resume import stream_resume_events

        monkeypatch.setattr(Config, "STREAM_RESUME_STALL_SECONDS", 0)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "")
        test_database.journal_append_events(
            msg.id, [(1, json.dumps({"type": "token", "text": "partial", "seq": 1}))]
        )

        events = _drain_sse(stream_resume_events(msg.id, after_seq=0))
        assert events[-1]["type"] == "error"
        assert events[-1]["code"] == "RESUME_FAILED"

    def test_a_turn_whose_worker_died_ends_resume_without_the_stall_wait(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A worker gone (Nov 14 2026: SIGABRT mid-turn) is proof enough - the
        stall window (180 s) would keep the client following a dead turn."""
        import time

        from src.api.helpers import stream_resume

        monkeypatch.setattr(stream_resume, "turn_owner_gone", lambda _message_id: True)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "")
        test_database.journal_append_events(
            msg.id, [(1, json.dumps({"type": "token", "text": "partial", "seq": 1}))]
        )

        started = time.monotonic()
        events = _drain_sse(stream_resume.stream_resume_events(msg.id, after_seq=0))
        assert events[-1]["code"] == "RESUME_FAILED"
        assert time.monotonic() - started < 5

    def test_a_save_that_never_lands_ends_after_the_grace(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from src.api.helpers.stream_resume import stream_resume_events

        monkeypatch.setattr(Config, "STREAM_RESUME_SAVE_GRACE_SECONDS", -1)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "")
        test_database.journal_append_events(
            msg.id, [(1, json.dumps({"type": "stream_end", "seq": 1}))]
        )

        events = _drain_sse(stream_resume_events(msg.id, after_seq=0))
        assert events == [
            {
                "type": "error",
                "code": "RESUME_FAILED",
                "message": "The response could not be recovered.",
                "retryable": False,
            }
        ]

    def test_an_idle_live_stream_keeps_alive_until_the_timeout(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from src.api.helpers.stream_resume import stream_resume_events

        monkeypatch.setattr(Config, "CHAT_TIMEOUT_SECONDS", 0.5)
        monkeypatch.setattr(Config, "DEEP_RESEARCH_RUN_TIMEOUT_SECONDS", 0.5)
        monkeypatch.setattr(Config, "SSE_KEEPALIVE_INTERVAL_SECONDS", 0)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "")

        chunks = list(stream_resume_events(msg.id, after_seq=0))
        assert ": keepalive\n\n" in chunks
        assert chunks[-1] == f"data: {json.dumps({'type': 'timeout'})}\n\n"


class TestResumeDoneEvent:
    @pytest.fixture(autouse=True)
    def _patch_db(self, test_database: Database, monkeypatch: pytest.MonkeyPatch):
        from src.api.helpers import stream_resume

        monkeypatch.setattr(stream_resume, "db", test_database)
        yield

    def test_done_carries_the_saved_attachments_and_language(
        self, test_database: Database, test_user: User
    ) -> None:
        from src.api.helpers.stream_resume import stream_resume_events

        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        sources = [{"title": "T", "url": "https://example.com"}]
        images = [{"prompt": "a cat"}]
        msg = test_database.add_message(
            conv.id,
            MessageRole.ASSISTANT,
            "answer",
            sources=sources,
            generated_images=images,
            language="cs",
        )
        # A malformed journal row is skipped, not sent
        test_database.journal_append_events(
            msg.id,
            [(1, "not json"), (2, json.dumps({"type": "token", "text": "answer", "seq": 2}))],
        )

        events = _drain_sse(stream_resume_events(msg.id, after_seq=0))

        assert [e["type"] for e in events] == ["token", "done"]
        done = events[1]
        assert done["sources"] == sources
        assert done["generated_images"] == images
        assert done["language"] == "cs"
        assert "files" not in done

    def test_done_says_a_budget_stopped_the_reply(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The live done event says so; a reconnect lost the note and Continue."""
        from src.api import utils
        from src.api.helpers.stream_resume import stream_resume_events

        monkeypatch.setattr(utils, "db", test_database)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "partial")
        test_database.save_message_cost(
            msg.id, conv.id, test_user.id, "m", 10, 10, 0.0, stopped_by="cost"
        )

        done = _drain_sse(stream_resume_events(msg.id, after_seq=0))[-1]

        assert done["type"] == "done"
        assert done["stopped_early"] is True

    def test_done_waits_for_what_the_save_adds_after_the_text(
        self, test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Caught between the text and the cost row, the reply is not final yet."""
        from src.api import utils
        from src.api.helpers import stream_resume

        monkeypatch.setattr(utils, "db", test_database)
        conv = test_database.create_conversation(test_user.id, model=Config.DEFAULT_SLOT)
        msg = test_database.add_message(conv.id, MessageRole.ASSISTANT, "partial")

        def rest_of_the_save(_seconds: float) -> None:
            test_database.save_message_cost(
                msg.id, conv.id, test_user.id, "m", 10, 10, 0.0, stopped_by="cost"
            )

        monkeypatch.setattr(stream_resume.time, "sleep", rest_of_the_save)

        done = _drain_sse(stream_resume.stream_resume_events(msg.id, after_seq=0))[-1]

        assert done["stopped_early"] is True


def test_grounding_started_is_journaled() -> None:
    # The footer's "checking" state must survive a reload mid-check
    from src.api.helpers.stream_resume import JOURNALED_EVENT_TYPES

    assert "grounding_started" in JOURNALED_EVENT_TYPES


def test_tool_detail_is_forwarded_and_journaled() -> None:
    # A reload mid-turn replays the trace: without it, streamed calls (OpenAI)
    # come back as bare "Fetched" / "Researched" rows
    from src.api.helpers.stream_consumer import FORWARDED_EVENT_TYPES
    from src.api.helpers.stream_resume import JOURNALED_EVENT_TYPES

    assert "tool_detail" in JOURNALED_EVENT_TYPES
    assert "tool_detail" in FORWARDED_EVENT_TYPES
