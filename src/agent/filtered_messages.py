"""User messages the provider's content filter blocked, kept out of later turns.

Dec 9 2026 review: a blocked message stayed in the history, so every later
turn re-sent it and was blocked the same way. The message stays on screen;
what the model gets in its place is a short placeholder. kv_store carries the
ids per conversation, so every worker sees them.
"""

from __future__ import annotations

import dataclasses
import json

from src.db.models import Message, db
from src.utils.logging import get_logger

logger = get_logger(__name__)

KV_NAMESPACE = "filtered_messages"

FILTERED_PLACEHOLDER = (
    "(This message was blocked by the AI provider's content filter and is not shown.)"
)


def _ids(user_id: str, conv_id: str) -> list[str]:
    raw = db.kv_get(user_id, KV_NAMESPACE, conv_id)
    try:
        ids = json.loads(raw) if raw else []
    except ValueError:
        return []
    return [i for i in ids if isinstance(i, str)] if isinstance(ids, list) else []


def record_filtered(user_id: str, conv_id: str, message_id: str) -> None:
    """Remember that the provider's filter blocked this user message's turn."""
    ids = _ids(user_id, conv_id)
    if message_id not in ids:
        db.kv_set(user_id, KV_NAMESPACE, conv_id, json.dumps([*ids, message_id]))
    logger.info(
        "Content-filtered message recorded",
        extra={"user_id": user_id, "conversation_id": conv_id, "message_id": message_id},
    )


def hide_filtered(user_id: str, conv_id: str, messages: list[Message]) -> list[Message]:
    """`messages` with each blocked one's text and files replaced by the placeholder."""
    ids = set(_ids(user_id, conv_id))
    if not ids:
        return messages
    return [
        dataclasses.replace(m, content=FILTERED_PLACEHOLDER, files=[]) if m.id in ids else m
        for m in messages
    ]
