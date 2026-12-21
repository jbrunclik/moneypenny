"""The planner conversation -> API data (the planner route and the E2E server's stand-in)."""

from collections.abc import Mapping, Sequence

from src.api.helpers.turn_steering import live_turn_fields
from src.db.models import Conversation
from src.utils.clock import to_api


def planner_conversation_fields(
    conv: Conversation, messages: Sequence[Mapping[str, object]], was_reset: bool
) -> dict[str, object]:
    """The planner conversation as GET /api/planner/conversation returns it.

    One builder, so the E2E server's stand-in can't drift from the route
    (Dec 2026: it lacked the live-reply fields, which hid a test's case).
    """
    return {
        "id": conv.id,
        "title": conv.title,
        "model": conv.model,
        "created_at": to_api(conv.created_at),
        "updated_at": to_api(conv.updated_at),
        "messages": messages,
        "was_reset": was_reset,
        "anonymous_mode": bool(conv.anonymous_mode),
        **live_turn_fields(conv.id),
    }
