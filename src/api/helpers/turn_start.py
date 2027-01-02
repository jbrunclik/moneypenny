"""One send at a time starts a turn in a conversation.

Starting a turn is three steps: is one running, save the question, save the
reply's placeholder (which makes the turn visible to the first step). Two
sends at once both found nothing running and started parallel turns. The
steps now run under a short claim in kv_store, since the sends can reach
different workers; the second send then finds the first one's turn and steers
it (turn_steering.py).
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager

from src.db.models import db
from src.services.gemini_file_cache import SYSTEM_KV_USER_ID
from src.utils.logging import get_logger

logger = get_logger(__name__)

NAMESPACE = "turn_start"
# A claim older than this is a dead worker's
_CLAIM_TTL_SECONDS = 30
# Then the send goes ahead unclaimed: a video being uploaded holds the claim
# for longer, and a possible parallel turn is better than a send that hangs
_WAIT_SECONDS = 5.0
_POLL_SECONDS = 0.05


@contextmanager
def starting_turn(conv_id: str) -> Iterator[None]:
    """Hold the conversation's claim while a send checks for and starts a turn."""
    token = str(uuid.uuid4())
    started = time.monotonic()
    claimed = _claim(conv_id, token)
    if not claimed:
        while not claimed and time.monotonic() - started < _WAIT_SECONDS:
            time.sleep(_POLL_SECONDS)
            claimed = _claim(conv_id, token)
        logger.info(
            "Send waited for another send's turn to start",
            extra={
                "conversation_id": conv_id,
                "waited_ms": round((time.monotonic() - started) * 1000),
                "claimed": claimed,
            },
        )
    try:
        yield
    finally:
        if claimed:
            _release(conv_id, token)


def _claim(conv_id: str, token: str) -> bool:
    return db.kv_claim(SYSTEM_KV_USER_ID, NAMESPACE, conv_id, token, _CLAIM_TTL_SECONDS)


def _release(conv_id: str, token: str) -> None:
    try:
        db.kv_release(SYSTEM_KV_USER_ID, NAMESPACE, conv_id, token)
    except Exception:  # it expires by itself; the turn has started
        logger.warning(
            "Turn start claim not released", extra={"conversation_id": conv_id}, exc_info=True
        )
