"""Stream journal + resume-after-disconnect generator.

The producer journals every client-facing SSE event with a monotonic seq
(StreamJournal); the resume endpoint replays rows after the client's last
seen seq and continues live (stream_resume_events). Persistence is
best-effort - journal failures never break the live stream.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Generator
from typing import Any

from src.api.helpers.turn_owner import sweep_turn_owners, turn_owner_gone
from src.api.utils import (
    add_artifacts,
    add_grounding,
    add_model_fallback,
    add_note_changes,
    add_proposals,
    add_research,
    conversation_message_count,
)
from src.config import Config
from src.db.models import db
from src.utils.clock import to_api
from src.utils.logging import get_logger

logger = get_logger(__name__)
# How often a silent resume asks whether the turn's worker still exists
_OWNER_CHECK_INTERVAL_SECONDS = 3.0


JOURNALED_EVENT_TYPES = {
    "token",
    "thinking",
    "tool_start",
    # A streamed call's detail, sent once its args complete (OpenAI)
    "tool_detail",
    "tool_end",
    "timeout",
    "stopping",
    # The footer's "checking" state survives a reload mid-check
    "grounding_started",
    # Deep research progress: a reload mid-run replays the panel
    "research_plan",
    "research_item",
    "research_finding",
    "research_sources",
    "research_writing",
    "research_tick",
    # A frame placed mid-turn reappears on resume
    "artifact",
}


class StreamJournal:
    """Batched journal of stream events, keyed by assistant message id.

    Enables resume-after-disconnect: the producer journals every client-facing
    event with a monotonic seq; the resume endpoint replays rows after the
    client's last seen seq and continues live. Persistence is best-effort -
    journal failures never break the live stream. Thread-safe: the Stop
    acknowledgement is recorded from the stop-poller thread.
    """

    def __init__(self, message_id: str) -> None:
        self.message_id = message_id
        self._seq = 0
        self._buffer: list[tuple[int, str]] = []
        self._last_flush = time.monotonic()
        self._lock = threading.RLock()
        try:
            db.journal_cleanup(Config.STREAM_JOURNAL_TTL_SECONDS)
        except Exception:
            logger.warning("Stream journal cleanup failed", exc_info=True)
        sweep_turn_owners(Config.STREAM_JOURNAL_TTL_SECONDS)

    def record(self, event: dict[str, Any]) -> None:
        """Assign a seq to the event, buffer it, flush opportunistically."""
        with self._lock:
            self._seq += 1
            event["seq"] = self._seq
            try:
                serialized = json.dumps(event)
            except TypeError, ValueError:
                serialized = json.dumps({"type": event.get("type", "unknown"), "seq": self._seq})
            self._buffer.append((self._seq, serialized))
            if (
                len(self._buffer) >= Config.STREAM_JOURNAL_FLUSH_EVENTS
                or time.monotonic() - self._last_flush
                >= Config.STREAM_JOURNAL_FLUSH_INTERVAL_SECONDS
            ):
                self.flush()

    def flush(self) -> None:
        with self._lock:
            buffer, self._buffer = self._buffer, []
            self._last_flush = time.monotonic()
            if not buffer:
                return
            try:
                db.journal_append_events(self.message_id, buffer)
            except Exception:
                logger.warning("Stream journal flush failed", exc_info=True)

    def finish(self) -> None:
        """Mark the stream as over (resume endpoint stops tailing on this)."""
        with self._lock:
            self._seq += 1
            self._buffer.append((self._seq, json.dumps({"type": "stream_end", "seq": self._seq})))
            self.flush()


def _done_event_from_message(msg: Any) -> dict[str, Any]:
    """The done event for a saved message, as the live stream would have sent it."""
    done: dict[str, Any] = {
        "type": "done",
        "id": msg.id,
        "created_at": to_api(msg.created_at),
        "content": msg.content or "",
    }
    if msg.files:
        done["files"] = msg.files
    if msg.sources:
        done["sources"] = msg.sources
    if msg.generated_images:
        done["generated_images"] = msg.generated_images
    if msg.language:
        done["language"] = msg.language
    if getattr(msg, "stop_reason", None):
        done["stop_reason"] = msg.stop_reason
    # Same decorations as the live done event (claims, report chip, offer)
    add_grounding(done, msg)
    add_research(done, msg)
    add_artifacts(done, msg)
    add_note_changes(done, msg)
    add_proposals(done, msg)
    add_model_fallback(done, msg)
    done["message_count"] = conversation_message_count(msg)
    return done


def _replay(
    events: list[tuple[int, str]], after_seq: int
) -> Generator[str, None, tuple[int, bool]]:
    """Yield journaled events as SSE lines; return the last seq and whether stream_end was seen."""
    stream_ended = False
    for seq, event_json in events:
        after_seq = seq
        try:
            parsed = json.loads(event_json)
        except ValueError:
            continue
        if parsed.get("type") == "stream_end":
            stream_ended = True
            continue
        yield f"data: {event_json}\n\n"
    return after_seq, stream_ended


def _resume_failure(
    msg: Any, save_grace_deadline: float | None, stall_deadline: float, owner_gone: bool
) -> str | None:
    """Why the resume must give up now, or None to keep tailing.

    save_grace_deadline is set once the producer's stream_end was seen;
    owner_gone means the turn's worker process no longer exists.
    """
    if save_grace_deadline is not None:
        if msg is None or time.monotonic() > save_grace_deadline:
            # Placeholder deleted (failed turn) or the save never landed
            return "The response could not be recovered."
    elif owner_gone or time.monotonic() > stall_deadline:
        return "The stream made no progress and appears to be dead."
    return None


def stream_resume_events(message_id: str, after_seq: int) -> Generator[str]:
    """Resume an interrupted chat stream from the event journal.

    Replays journaled events with seq > after_seq, then tails the journal
    until the producer's stream_end marker. After stream_end, waits for the
    saved message (the save happens in the consumer/cleanup thread shortly
    after the producer finishes) and emits a done event built from it.

    Works cross-worker: the journal is DB-backed, so the resume request may
    land on a different gunicorn worker than the one still generating.
    """
    # A deep-research run outlasts a chat turn's timeout
    deadline = time.monotonic() + max(
        Config.CHAT_TIMEOUT_SECONDS, Config.DEEP_RESEARCH_RUN_TIMEOUT_SECONDS
    )
    last_keepalive = time.monotonic()
    stream_ended = False
    save_grace_deadline: float | None = None
    # No new journal rows for this long (before stream_end) = the producer is
    # dead (e.g. process killed mid-turn left no terminal marker). Without
    # this bound a resume of a dead turn would hold a worker thread and send
    # keepalives until CHAT_TIMEOUT_SECONDS.
    stall_deadline = time.monotonic() + Config.STREAM_RESUME_STALL_SECONDS
    next_owner_check = time.monotonic()

    while time.monotonic() < deadline:
        events = db.journal_get_events(message_id, after_seq)
        if events:
            stall_deadline = time.monotonic() + Config.STREAM_RESUME_STALL_SECONDS
        after_seq, ended_now = yield from _replay(events, after_seq)
        stream_ended = stream_ended or ended_now

        # A saved message (non-empty placeholder) means the turn is complete -
        # this also covers resume-after-completion when the journal was swept
        msg = db.get_message_by_id(message_id)
        if msg and (msg.content or msg.files):
            yield f"data: {json.dumps(_done_event_from_message(msg))}\n\n"
            return

        if stream_ended and save_grace_deadline is None:
            save_grace_deadline = time.monotonic() + Config.STREAM_RESUME_SAVE_GRACE_SECONDS
        # The turn's worker process gone = dead now, not after the stall window
        # (checked every few seconds of silence, not on every 0.4 s poll)
        owner_gone = False
        if not events and time.monotonic() >= next_owner_check:
            next_owner_check = time.monotonic() + _OWNER_CHECK_INTERVAL_SECONDS
            owner_gone = turn_owner_gone(message_id)
        failure = _resume_failure(msg, save_grace_deadline, stall_deadline, owner_gone)
        if failure:
            error_data = {
                "type": "error",
                "code": "RESUME_FAILED",
                "message": failure,
                "retryable": False,
            }
            yield f"data: {json.dumps(error_data)}\n\n"
            return

        if not events:
            time.sleep(0.4)
            if time.monotonic() - last_keepalive >= Config.SSE_KEEPALIVE_INTERVAL_SECONDS:
                yield ": keepalive\n\n"
                last_keepalive = time.monotonic()

    yield f"data: {json.dumps({'type': 'timeout'})}\n\n"
