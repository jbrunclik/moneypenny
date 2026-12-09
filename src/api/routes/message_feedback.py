"""Answer feedback routes: give or clear a thumbs-down on a reply
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md).

On conversations.api. Ratable: an assistant reply a model wrote (it has a cost
row) in a conversation the user owns that is not anonymous - anything else is
a 404 (removing works in an anonymous chat too). Recording only: the agent never reads it; the log line never carries
the note.
"""

from __future__ import annotations

from src.api.errors import raise_not_found_error
from src.api.rate_limiting import rate_limit_conversations
from src.api.routes.conversations import api
from src.api.schemas.message_feedback import FeedbackRequest, FeedbackResponse
from src.api.validation import validate_request
from src.auth.jwt_auth import require_auth
from src.db.models import Message, MessageFeedback, User, db
from src.enums import MessageRole
from src.utils.logging import get_logger

logger = get_logger(__name__)


def _ratable_reply(user: User, message_id: str, *, giving: bool) -> Message:
    """The reply, or a 404. An anonymous chat takes no new feedback, but what
    was given before it turned anonymous can still be removed."""
    message = db.get_message_by_id(message_id)
    conv = db.get_conversation(message.conversation_id, user.id) if message else None
    if (
        message is None
        or conv is None
        or (giving and conv.anonymous_mode)
        or message.role != MessageRole.ASSISTANT
        or db.get_message_cost(message.id) is None
    ):
        raise_not_found_error("Message")
    return message


def _log(user: User, message_id: str, action: str, feedback: MessageFeedback) -> None:
    logger.info(
        "Answer feedback",
        extra={
            "user_id": user.id,
            "message_id": message_id,
            "action": action,
            "reason": feedback.reason,
            "model": feedback.model,
            "job_run": feedback.job_run,
            "has_note": feedback.note is not None,
        },
    )


@api.route("/messages/<message_id>/feedback", methods=["PUT"])
@api.output(FeedbackResponse)
@api.doc(responses=[400, 404, 429])
@rate_limit_conversations
@require_auth
@validate_request(FeedbackRequest)
def put_message_feedback(user: User, data: FeedbackRequest, message_id: str) -> dict[str, object]:
    """Give or change the user's thumbs-down on a reply."""
    message = _ratable_reply(user, message_id, giving=True)
    had = db.feedback_for_messages([message.id], user.id).get(message.id)
    stored = db.set_message_feedback(
        message.id, user.id, message.conversation_id, data.reason, data.note
    )
    _log(user, message.id, "changed" if had else "set", stored)
    return {"reason": stored.reason, "note": stored.note}


@api.route("/messages/<message_id>/feedback", methods=["DELETE"])
@api.doc(responses=[204, 404, 429])
@rate_limit_conversations
@require_auth
def delete_message_feedback(user: User, message_id: str) -> tuple[str, int]:
    """Clear the user's thumbs-down on a reply (idempotent)."""
    message = _ratable_reply(user, message_id, giving=False)
    had = db.feedback_for_messages([message.id], user.id).get(message.id)
    if had and db.clear_message_feedback(message.id, user.id):
        _log(user, message.id, "removed", had)
    return "", 204
