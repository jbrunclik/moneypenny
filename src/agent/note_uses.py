"""Which topic notes a turn opened or changed, and what later turns hear of it.

A turn's tool results are gone by the next turn, so a note read in one reply was
out of sight by the time the user settled something. The reply keeps the notes
it used (``messages.topic_notes``): the changes label it, and every later turn
of the chat gets one line naming the chat's notes.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

from langchain_core.messages import AIMessage, ToolMessage

from src.agent.note_hint import quoted_title
from src.agent.tool_round_check import tool_message_error
from src.db.models import db
from src.db.models.dataclasses import NoteAction, NoteShown
from src.utils.logging import get_logger
from src.utils.memory_ids import matching_memory_ids, short_memory_id

logger = get_logger(__name__)

# The result lines of manage_notes (tools/notes.py), one per operation
DONE_WORDS = {
    "create": "CREATED",
    "patch": "UPDATED",
    "decide": "DECISION ADDED",
    "delete": "DELETED",
}
_ACTIONS: dict[str, NoteAction] = {
    "CREATED": "created",
    "UPDATED": "updated",
    "DECISION ADDED": "updated",
    "DELETED": "deleted",
}
_DONE_LINE = re.compile(rf"^({'|'.join(_ACTIONS)}) ([0-9a-f]+)\b", re.MULTILINE)

# The latest notes of a chat its reminder names
_MAX_NAMED = 3

_REMINDER = (
    "This chat already used the user's topic note(s) {notes}. Keep them right without being "
    "asked: when this message decides something, corrects a fact or says how it turned out, "
    "read the note with open_note and update it with manage_notes in this same reply. A "
    "question, options still being weighed or your own suggestion change nothing. Do not "
    "mention this line."
)


def _events(result_messages: Iterable[object]) -> list[tuple[str, NoteAction]]:
    """(id reference, action) of each successful note call, in order."""
    opened: dict[str, str] = {}
    events: list[tuple[str, NoteAction]] = []
    for msg in result_messages:
        if isinstance(msg, AIMessage):
            for call in msg.tool_calls:
                if call["name"] == "open_note" and call["id"]:
                    opened[call["id"]] = str(call["args"].get("id") or "").strip()
        elif isinstance(msg, ToolMessage) and tool_message_error(msg) is None:
            if ref := opened.get(msg.tool_call_id):
                events.append((ref, "opened"))
            elif msg.name == "manage_notes":
                events += [
                    (ref, _ACTIONS[word]) for word, ref in _DONE_LINE.findall(str(msg.content))
                ]
    return events


def _merged(before: NoteAction | None, now: NoteAction) -> NoteAction:
    """One action for a note used more than once: the change wins over reading
    it, and a note made in this turn stays a new one."""
    if before is None or now == "deleted":
        return now
    if now == "opened" or before == "created":
        return before
    return now


def extract_note_uses(result_messages: Iterable[object], user_id: str) -> list[NoteShown]:
    """The turn's notes with their current titles; never raises (the reply is
    saved with or without them)."""
    try:
        events = _events(result_messages)
        if not events:
            return []
        notes = {n.id: n for n in [*db.list_notes(user_id), *db.list_deleted_notes(user_id)]}
        actions: dict[str, NoteAction] = {}
        for ref, action in events:
            found = matching_memory_ids(ref, notes)
            if len(found) != 1:
                continue
            if action == "deleted" and actions.get(found[0]) == "created":
                del actions[found[0]]  # made and dropped again: nothing happened
                continue
            actions[found[0]] = _merged(actions.get(found[0]), action)
        return [{"id": i, "title": notes[i].title, "action": a} for i, a in actions.items()]
    except Exception:
        logger.warning("Note uses not recorded", extra={"user_id": user_id}, exc_info=True)
        return []


def chat_note_ids(history: Iterable[Mapping[str, Any]]) -> list[str]:
    """The notes the chat's replies used, the latest use last."""
    ids: dict[str, None] = {}
    for message in history:
        for note_id in (message.get("metadata") or {}).get("note_ids") or []:
            ids.pop(note_id, None)
            ids[note_id] = None
    return list(ids)


def notes_reminder(user_id: str, note_ids: list[str]) -> str | None:
    """The line that keeps a chat's notes in view, or None without a live one."""
    if not note_ids:
        return None
    live = {n.id: n for n in db.list_notes(user_id)}
    named = [live[i] for i in note_ids if i in live][-_MAX_NAMED:]
    if not named:
        return None
    logger.info("Note reminder", extra={"user_id": user_id, "note_ids": [n.id for n in named]})
    return _REMINDER.format(
        notes=", ".join(f"{quoted_title(n.title)} (id={short_memory_id(n.id)})" for n in named)
    )
