"""Open loops: a promise the user made, offered back as a reminder card.

The background memory review (src/agent/memory_review.py) may return one
`remind` operation - a commitment the user made about themselves, with a time
frame. It is checked here like the schedule tool's own input and filed as the
tool's card (the same kind, fields and apply) on the reply the review notes, so
nothing is set without the user's yes
(docs/superpowers/specs/2026-12-09-open-loops-design.md).
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from src.agent.proposals import REVIEW_REQUEST_ID
from src.agent.tools import scheduling
from src.config import Config
from src.db.models import Proposal, db
from src.utils.clock import utc_now
from src.utils.logging import get_logger
from src.utils.threat_patterns import find_injection

logger = get_logger(__name__)

_MAX_AHEAD = timedelta(days=60)
_MAX_TEXT_CHARS = 200
_NOT_WORDS = re.compile(r"[^\w]+")
# A day and a time ("2026-12-11T09:00"): a bare date would mean midnight
_AT_FORMAT = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?")


@dataclass(frozen=True)
class ReminderOffer:
    """What to remind about, and when (aware, UTC)."""

    text: str
    at: datetime


def parse_reminder(op: Mapping[str, object], now: datetime) -> ReminderOffer | str:
    """The op as an offer, or why it was dropped. `at` is local wall time."""
    text = str(op.get("text") or "").strip()
    if not text:
        return "no text"
    if len(text) > _MAX_TEXT_CHARS:
        return "too long"
    if find_injection(text):
        return "injection"
    at_text = str(op.get("at") or "").strip()
    if not _AT_FORMAT.fullmatch(at_text):
        return "bad time"
    try:
        local = datetime.fromisoformat(at_text)  # tz-naive: local wall time, zoned below
        if local.tzinfo is None:
            local = local.replace(tzinfo=ZoneInfo(Config.APP_TIMEZONE))
        at = local.astimezone(UTC)
    except ValueError, OverflowError:  # unparseable, or outside datetime's range
        return "bad time"
    if at <= now:
        return "past"
    if at - now > _MAX_AHEAD:
        return "too far"
    return ReminderOffer(text, at)


def _normalized(text: str) -> str:
    return _NOT_WORDS.sub(" ", text.lower()).strip()


def _same(a: str, b: str) -> bool:
    x, y = _normalized(a), _normalized(b)
    return bool(x and y) and (x in y or y in x)


def already_offered(user_id: str, conversation_id: str, message_id: str, text: str) -> bool:
    """The reply already carries a schedule card (the agent's own, in any words
    and state), or a pending card or an active item in this chat says it."""
    on_reply = db.proposals_for_messages([message_id]).get(message_id, [])
    if any(card.kind == scheduling.PROPOSAL_KIND for card in on_reply):
        return True
    for card in db.pending_proposals(conversation_id):
        if card.kind != scheduling.PROPOSAL_KIND:
            continue
        payload = card.options[0]["payload"] if card.options else {}
        if isinstance(payload, dict) and _same(str(payload.get("text") or ""), text):
            return True
    return any(
        item.status == "active" and _same(item.text, text)
        for item in db.list_items(user_id, conversation_id)
    )


def file_reminder_card(
    user_id: str,
    conversation_id: str,
    message_id: str,
    offer: ReminderOffer,
    extra_reminders: int = 0,
) -> Proposal | None:
    """The schedule tool's reminder card, on `message_id` (an already saved
    reply) - None when that reply is no longer the chat's latest message."""
    summary, details, options = scheduling.card_fields(
        scheduling.reminder_spec(offer.text, offer.at)
    )
    card = Proposal(
        id=str(uuid.uuid4()),
        user_id=user_id,
        conversation_id=conversation_id,
        message_id=message_id,
        request_id=REVIEW_REQUEST_ID,
        kind=scheduling.PROPOSAL_KIND,
        summary=summary,
        details=details,
        options=options,
        state="pending",
        chosen=None,
        result=None,
        resolved_by=None,
        reported=False,
        created_at=utc_now(),
        resolved_at=None,
    )
    if not db.create_proposal_on_latest(card):
        return None
    db.mark_reported([card.id])  # the agent did not offer it, so it never hears of it
    logger.info(
        "Open loop offered",
        extra={
            "user_id": user_id,
            "conversation_id": conversation_id,
            "proposal_id": card.id,
            "extra_reminders": extra_reminders,
        },
    )
    return card
