"""The line a new chat's first message gets when it is about a topic note.

Notes are not listed in the prompt, and a model does not look for what it does
not know exists. The lookup runs beside the turn's other preparation and is
dropped when it takes longer than NOTE_HINT_TIMEOUT_SECONDS.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Sized
from typing import TYPE_CHECKING

from src.agent.note_facts import nearest_note
from src.config import Config
from src.db.models import db
from src.services.model_provider import resolve
from src.utils.logging import carry_request_id, get_logger
from src.utils.memory_ids import short_memory_id

if TYPE_CHECKING:
    from src.db.models import Conversation

logger = get_logger(__name__)

_HINT = (
    "The user has a topic note that looks related: {title} (id={id}). If it is about "
    "this, read it with open_note before you answer; if not, ignore it and do not mention it."
)


class PendingHint:
    """A lookup running on its own thread; result() waits for what is left of its time."""

    def __init__(self, user_id: str, text: str) -> None:
        self._line: str | None = None
        self._deadline = time.monotonic() + Config.NOTE_HINT_TIMEOUT_SECONDS
        self._thread = threading.Thread(
            target=carry_request_id(self._run), args=(user_id, text), daemon=True, name="note-hint"
        )
        self._thread.start()

    def _run(self, user_id: str, text: str) -> None:
        try:
            self._line = find_hint(user_id, text)
        except Exception:  # a nicety: the turn goes on without it
            logger.warning("Note hint failed", extra={"user_id": user_id}, exc_info=True)

    def result(self) -> str | None:
        self._thread.join(max(0.0, self._deadline - time.monotonic()))
        if self._thread.is_alive():
            logger.info("Note hint timed out")
            return None
        return self._line


def quoted_title(title: str) -> str:
    """The title as one quoted line that cannot close or open a guidance block."""
    line = " ".join(title.split()).translate(str.maketrans("[]<>", "()()"))
    return json.dumps(line, ensure_ascii=False)


def find_hint(user_id: str, text: str) -> str | None:
    """The line for the note the text is clearly about, or None."""
    cutoff = Config.NOTE_HINT_SIMILARITY.get(resolve("embedding"))
    notes = db.list_notes(user_id) if cutoff is not None else []
    best = nearest_note(user_id, text, notes) if notes else None
    if best is None or cutoff is None:
        return None
    note, score = best
    shown = score >= cutoff
    logger.info(
        "Note hint",
        extra={"user_id": user_id, "note_id": note.id, "score": round(score, 3), "shown": shown},
    )
    return (
        _HINT.format(title=quoted_title(note.title), id=short_memory_id(note.id)) if shown else None
    )


def start_note_hint(
    user_id: str,
    conv: Conversation,
    text: str,
    history: Sized,
    anonymous_mode: bool,
) -> PendingHint | None:
    """Start the lookup for an ordinary chat's first message."""
    ordinary = not (conv.is_planning or conv.is_agent or conv.is_whats_new or conv.job_id)
    if history or anonymous_mode or not ordinary or not text.strip():
        return None
    return PendingHint(user_id, text) if Config.EMBEDDINGS_ENABLED else None
