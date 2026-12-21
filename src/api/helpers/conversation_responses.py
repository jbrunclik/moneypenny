"""One row of the sidebar's conversation lists: the main list, pinned and
archived share it, so an archived chat keeps its read state and markers
(the archived list had its own shorter row until Dec 21 2026)."""

from __future__ import annotations

from collections.abc import Mapping

from src.db.models import Conversation
from src.utils.clock import to_api


def conversation_list_item(
    c: Conversation,
    message_count: int,
    preview: str | None,
    scheduled_counts: Mapping[str, int],
) -> dict[str, object]:
    """The list row of a conversation, with its message count and preview."""
    return {
        "id": c.id,
        "title": c.title,
        "model": c.model,
        "created_at": to_api(c.created_at),
        "updated_at": to_api(c.updated_at),
        "message_count": message_count,
        "read_count": c.read_message_count,
        "archived": c.archived or None,
        "pinned": c.pinned or None,
        "project_id": c.project_id,
        "is_whats_new": c.is_whats_new or None,
        "last_message_preview": preview,
        "scheduled_count": scheduled_counts.get(c.id) or None,
    }
