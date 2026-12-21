"""Cross-device sync payloads: conversation summaries and the cursor sync."""

from typing import Any

from src.config import Config
from src.db.models import Conversation, db
from src.utils.clock import to_api


def is_chat_conversation(conv: Conversation) -> bool:
    """Regular chats only - the sidebar's list. Planner, program and agent
    chats change too: cursor_sync reports them in other_changes, for the one
    open on a device to merge."""
    return not (conv.is_planning or conv.is_agent or conv.is_sports or conv.is_language)


def sync_summary(
    conv: Conversation,
    message_count: int,
    preview: str | None,
    last_message_id: str | None = None,
    scheduled_count: int = 0,
) -> dict[str, Any]:
    """One conversation as the sync endpoint returns it."""
    return {
        "id": conv.id,
        "title": conv.title,
        "model": conv.model,
        "created_at": to_api(conv.created_at),
        "updated_at": to_api(conv.updated_at),
        "message_count": message_count,
        "read_count": conv.read_message_count,
        "last_message_preview": preview,
        "last_message_id": last_message_id,
        "archived": conv.archived,
        "trashed": conv.deleted_at is not None,
        "project_id": conv.project_id,
        "pinned": conv.pinned,
        "anonymous_mode": conv.anonymous_mode,
        "is_whats_new": conv.is_whats_new,
        "scheduled_count": scheduled_count,
    }


def cursor_sync(user_id: str, cursor: int) -> dict[str, Any]:
    """Chat conversations changed after `cursor`, with their state.

    Non-chat changes (planner, programs, agents) come by id and count in
    other_changes: a device merges the one it has open (Dec 2026: a program
    chat open on the desktop never showed a message sent from the phone).
    A permanently deleted conversation is reported by id in removed_ids.
    """
    page_size = Config.SYNC_CHANGES_PAGE_SIZE
    changes = db.get_conversation_changes(user_id, cursor, page_size + 1)
    has_more = len(changes) > page_size
    changes = changes[:page_size]

    counts = db.light_item_counts(user_id) if changes else {}
    conversations = [
        sync_summary(
            c.conversation,
            c.message_count,
            c.last_message_preview,
            c.last_message_id,
            counts.get(c.conversation_id, 0),
        )
        for c in changes
        if c.conversation is not None and is_chat_conversation(c.conversation)
    ]
    other_changes = [
        {
            "id": c.conversation_id,
            "message_count": c.message_count,
            "last_message_id": c.last_message_id,
        }
        for c in changes
        if c.conversation is not None and not is_chat_conversation(c.conversation)
    ]
    return {
        "conversations": conversations,
        "other_changes": other_changes,
        "removed_ids": [c.conversation_id for c in changes if c.conversation is None],
        "cursor": changes[-1].seq if changes else cursor,
        "has_more": has_more,
    }
