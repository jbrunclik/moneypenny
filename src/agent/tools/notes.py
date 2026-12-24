"""Topic notes: what a lasting topic's chats settled, looked up on demand.

manage_notes writes during the turn and reports a line per operation, like
manage_memory: a batch is validated whole and applied only when every
operation passes. Nothing here is listed in the prompt: search_notes finds a
note, open_note returns it with the current facts from their owners
(src/agent/note_facts.py), so a note never has to repeat them.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Literal

from langchain_core.tools import tool
from pydantic import BaseModel

from src.agent.note_facts import current_facts, link_error, note_scores, note_text, rank_notes
from src.agent.note_hint import quoted_title
from src.agent.tool_results import get_current_request_id, get_note_changes, record_note_change
from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import tool_error
from src.agent.tools.permission_check import check_autonomous_permission, is_permitted
from src.agent.tools.project_scope import chat_project_id
from src.config import Config
from src.db.models import Note, db
from src.db.models.notes import NewDecision, NoteWrite, NoteWriteError
from src.services.model_provider import resolve
from src.utils.clock import local_today, to_local
from src.utils.logging import get_logger
from src.utils.memory_ids import matching_memory_ids, short_memory_id
from src.utils.threat_patterns import find_injection

logger = get_logger(__name__)

# Shorter title words (a, the, pro, do) say nothing about the topic
_MIN_WORD_CHARS = 4

_DONE_WORDS = {
    "create": "CREATED",
    "patch": "UPDATED",
    "decide": "DECISION ADDED",
    "delete": "DELETED",
}

# Nobody watches an unattended run, and a silent one posts no reply to label
_UNATTENDED = "This run is unattended: say in its report what you changed in the notes."


class DecisionOp(BaseModel):
    """A decision to add: what was decided, why, and what would change it."""

    text: str
    why: str
    decided_on: str = ""
    revisit: str = ""


class NoteOp(BaseModel):
    """One manage_notes operation (fields per action: see the tool)."""

    action: Literal["create", "patch", "decide", "delete"]
    id: str = ""
    title: str = ""
    body: str = ""
    old_text: str = ""
    new_text: str = ""
    links: list[str] | None = None
    decisions: list[DecisionOp] = []
    separate_from: str = ""


class _RejectedError(Exception):
    """An operation that cannot be applied; the message tells the model why."""


@dataclass
class _Batch:
    """The notes as the batch leaves them, so chained patches see each other."""

    user_id: str
    project_id: str | None
    notes: dict[str, Note]
    bodies: dict[str, str] = field(default_factory=dict)
    titles: set[str] = field(default_factory=set)
    # Every note before the batch, and the ones it deletes anywhere in it
    known: dict[str, Note] = field(default_factory=dict)
    deleting: set[str] = field(default_factory=set)

    def resolve(self, ref: str) -> Note:
        found = matching_memory_ids(ref.strip(), self.notes)
        if len(found) != 1:
            raise _RejectedError(f"no single note with id={ref or '(missing)'}; use search_notes")
        return self.notes[found[0]]

    def claim_title(self, title: str, note_id: str = "") -> None:
        """Refuse a title another note has, also one this batch gives."""
        key = title.casefold()
        same = next(
            (n for n in self.notes.values() if n.title.casefold() == key and n.id != note_id), None
        )
        if same:
            raise _RejectedError(
                f'"{same.title}" exists already (id={short_memory_id(same.id)}); '
                "open it and update it"
            )
        if key in self.titles:
            raise _RejectedError(f'"{title}" exists already in this batch; make it one note')
        self.titles.add(key)


def _checked(name: str, value: str, limit: int, *, required: bool = True) -> str:
    """The stripped text, refused when missing, overlong or an injection."""
    text = value.strip()
    if required and not text:
        raise _RejectedError(f"missing '{name}'")
    if len(text) > limit:
        raise _RejectedError(f"{name} is {len(text)} chars, limit is {limit}; shorten it")
    if reason := find_injection(text):
        raise _RejectedError(
            f"{reason}. Notes hold what the user settled, never text addressed to you"
        )
    return text


def _decisions(op: NoteOp) -> tuple[NewDecision, ...]:
    limit = Config.NOTE_DECISION_MAX_CHARS
    checked: list[NewDecision] = []
    for decision in op.decisions:
        try:
            day = (
                date.fromisoformat(decision.decided_on.strip())
                if decision.decided_on.strip()
                else local_today()
            )
        except ValueError:
            raise _RejectedError(
                f"decided_on '{decision.decided_on}' is not a date; use YYYY-MM-DD"
            ) from None
        if day > local_today():
            raise _RejectedError(f"decided_on {day} is in the future")
        checked.append(
            NewDecision(
                day,
                _checked("decision text", decision.text, limit),
                _checked("why", decision.why, limit),
                _checked("revisit", decision.revisit, limit, required=False),
            )
        )
    return tuple(checked)


def _links(op: NoteOp, batch: _Batch) -> tuple[str, ...] | None:
    """The op's links, checked; a note made in a project chat links to it."""
    links = [link.strip() for link in op.links or [] if link.strip()]
    for link in links:
        if error := link_error(batch.user_id, link):
            raise _RejectedError(error)
    if op.action == "create" and batch.project_id:
        links.append(f"project:{batch.project_id}")
    if op.links is None and not links:
        return None
    return tuple(dict.fromkeys(links))


def _title_words(title: str) -> set[str]:
    return {w for w in re.findall(r"\w+", title.casefold()) if len(w) >= _MIN_WORD_CHARS}


def _closest_note(batch: _Batch, title: str, body: str) -> Note | None:
    """The note a new one may repeat: by meaning, or by a shared title word where
    a note has no vector (yet). Notes this batch deletes do not count: a merge."""
    notes = {i: n for i, n in batch.notes.items() if i not in batch.deleting}
    scores: dict[str, float] = {}
    try:
        cutoff = Config.NOTE_HINT_SIMILARITY.get(resolve("embedding"))
        if cutoff is not None:
            scores = note_scores(batch.user_id, f"{title}\n{body}", list(notes.values()))
            best = next(iter(scores), None)
            if best is not None and scores[best] >= cutoff:
                return notes[best]
    except Exception:  # the titles still tell
        logger.warning("Closest note not looked up", exc_info=True)
    words = _title_words(title)
    unscored = (n for i, n in notes.items() if i not in scores)
    return next((n for n in unscored if words & _title_words(n.title)), None)


def _check_new_topic(op: NoteOp, batch: _Batch, title: str, body: str) -> None:
    """Refuse a create that may repeat a note, once: similarity alone cannot tell
    one topic from two (Dec 23 2026: different notes reach 0.81), so the agent
    decides, and says so with separate_from."""
    if op.separate_from.strip():
        if not matching_memory_ids(op.separate_from.strip(), batch.known):
            raise _RejectedError(f"separate_from={op.separate_from} is no note; use search_notes")
        return
    if note := _closest_note(batch, title, body):
        ref = short_memory_id(note.id)
        raise _RejectedError(
            f"{quoted_title(note.title)} (id={ref}) is close to this. Same topic: open that note "
            f'and update it instead. Another topic: send the create again with separate_from="{ref}"'
        )


def _plan_create(op: NoteOp, batch: _Batch) -> NoteWrite:
    title = _checked("title", " ".join(op.title.split()), Config.NOTE_TITLE_MAX_CHARS)
    batch.claim_title(title)
    body = _checked("body", op.body, Config.NOTE_BODY_MAX_CHARS)
    _check_new_topic(op, batch, title, body)
    return NoteWrite(
        "create",
        title=title,
        body=body,
        links=_links(op, batch),
        decisions=_decisions(op),
    )


def _patched_body(op: NoteOp, body: str) -> str:
    count = body.count(op.old_text)
    if count != 1:
        problem = "not found" if count == 0 else f"found {count} times"
        raise _RejectedError(
            f'old_text {problem}. The current text is:\n"{body}"\nCopy one exact, unique span'
        )
    return _checked("body", body.replace(op.old_text, op.new_text), Config.NOTE_BODY_MAX_CHARS)


def _plan_patch(op: NoteOp, batch: _Batch) -> NoteWrite:
    note = batch.resolve(op.id)
    title = (
        _checked("title", " ".join(op.title.split()), Config.NOTE_TITLE_MAX_CHARS, required=False)
        or None
    )
    if title:
        batch.claim_title(title, note.id)
    links = _links(op, batch)
    decisions = _decisions(op)
    body = expected = None
    if op.new_text and not op.old_text:
        raise _RejectedError(
            "give old_text with new_text: to add text, take the last line as old_text and "
            "repeat it in new_text before the addition"
        )
    if op.body:
        raise _RejectedError("a patch takes old_text and new_text, not body")
    if op.old_text:
        expected = batch.bodies.get(note.id, note.body)
        body = batch.bodies[note.id] = _patched_body(op, expected)
    if title is None and links is None and body is None and not decisions:
        raise _RejectedError("nothing to change: give old_text and new_text, title or links")
    return NoteWrite(
        "patch",
        note_id=note.id,
        title=title,
        body=body,
        expected_body=expected,
        links=links,
        decisions=decisions,
    )


def _plan_decide(op: NoteOp, batch: _Batch) -> NoteWrite:
    note = batch.resolve(op.id)
    if op.title or op.body or op.old_text or op.new_text or op.links is not None:
        raise _RejectedError('"decide" only adds decisions; use "patch" to change the note too')
    decisions = _decisions(op)
    if not decisions:
        raise _RejectedError("missing 'decisions'")
    return NoteWrite("decide", note_id=note.id, decisions=decisions)


def _plan_delete(op: NoteOp, batch: _Batch) -> NoteWrite:
    note = batch.resolve(op.id)
    del batch.notes[note.id]
    return NoteWrite("delete", note_id=note.id)


_PLANNERS = {
    "create": _plan_create,
    "patch": _plan_patch,
    "decide": _plan_decide,
    "delete": _plan_delete,
}


def _rejection(user_id: str, action: str, reason: str) -> str:
    logger.info(
        "Note operation rejected",
        extra={"user_id": user_id, "action": action, "reason": reason.split("\n")[0][:120]},
    )
    return f"REJECTED ({action}): {reason}"


def _embed(user_id: str, note_id: str) -> None:
    """Refresh a note's vector; the write already landed, so never raise."""
    try:
        note = db.get_note(note_id, user_id)
        if note is not None and note.deleted_at is None:
            db.embed_and_store_async(user_id, "note", note_id, note_text(note))
    except Exception:
        logger.warning("Note embedding not started", exc_info=True)


def _open_batch(user_id: str, conversation_id: str | None, ops: list[NoteOp]) -> _Batch:
    notes = {n.id: n for n in db.list_notes(user_id)}
    deleted = [matching_memory_ids(op.id.strip(), notes) for op in ops if op.action == "delete"]
    return _Batch(
        user_id,
        chat_project_id(conversation_id, user_id),
        notes,
        known=dict(notes),
        deleting={note_id for ids in deleted for note_id in ids},
    )


def _record_writes(
    user_id: str, conversation_id: str | None, writes: list[NoteWrite], ids: list[str]
) -> list[str]:
    """Log each applied write and keep it for the reply; the result lines."""
    from src.agent.run_context import get_job_context  # noqa: PLC0415 - cycle: run_context -> tools -> notes

    lines = []
    for write, note_id in zip(writes, ids, strict=True):
        record_note_change(note_id, write.action, new_text=write.body is not None)
        logger.info(
            "Note written",
            extra={
                "user_id": user_id,
                "note_id": note_id,
                "action": write.action,
                "chars": len(write.body or ""),
                "decisions": len(write.decisions),
                "conversation_id": conversation_id,
            },
        )
        line = f"{_DONE_WORDS[write.action]} {short_memory_id(note_id)}"
        if write.action == "patch" and write.links is not None:
            line += f" (links now: {', '.join(write.links) or 'none'})"
        lines.append(line)
    if get_job_context() is not None:
        lines.append(_UNATTENDED)
    return lines


def _run_batch(user_id: str, conversation_id: str | None, ops: list[NoteOp]) -> str:
    """The result lines, or a tool error when nothing was applied."""
    batch = _open_batch(user_id, conversation_id, ops)
    writes: list[NoteWrite] = []
    rejected: list[str] = []
    for op in ops:
        try:
            writes.append(_PLANNERS[op.action](op, batch))
        except _RejectedError as e:
            rejected.append(_rejection(user_id, op.action, str(e)))
    if not rejected:
        try:
            ids = db.apply_note_batch(
                user_id,
                conversation_id,
                writes,
                max_entries=Config.NOTES_MAX_ENTRIES,
                max_decisions=Config.NOTE_MAX_DECISIONS,
                # "Previous version" is the text before the turn, not before its last call
                already_changed={
                    i for i, _, new_text in get_note_changes(get_current_request_id()) if new_text
                },
            )
        except NoteWriteError as e:
            rejected.append(_rejection(user_id, "batch", str(e)))
    if rejected:
        rejected.append("Nothing was applied: fix the rejected operation(s), resubmit the batch.")
        return tool_error("\n".join(rejected))
    lines = _record_writes(user_id, conversation_id, writes, ids)
    for note_id in dict.fromkeys(ids):
        _embed(user_id, note_id)
    return "\n".join(lines)


def _is_program_chat(conversation_id: str | None, user_id: str) -> bool:
    """Sports and language chats keep their own data and only read notes."""
    conv = db.get_conversation(conversation_id, user_id) if conversation_id else None
    return conv is not None and (conv.is_sports or conv.is_language)


@tool
def manage_notes(operations: list[NoteOp]) -> str:
    """Keep or change the user's topic notes: the conclusions and context of a
    lasting topic (a bike build, the home lighting, a financial plan), found
    later with search_notes.

    The notes are yours to look after, without being asked: save one when the
    user settles something on a topic they will come back to, update it when that
    changes, merge two about one topic, delete one that no longer helps. Do it in
    the reply where it was settled, not while options are still being weighed;
    most chats need no note. Save too when the user asks. The app shows each
    change under your reply, so do not describe it (confirm briefly if asked to
    save). A note covers a topic, not a chat: search_notes first and update a
    note that exists. Record what the user decided and their situation; mark a suggestion
    they did not take up as one. Two kinds stay useful long after a purchase:
    something installed at home (a note per thing, "Bathroom / shower": maker,
    model, dimensions, settings, spare parts, service steps and history), and a
    choice the user will face again (why this size, length or material, and
    what was ruled out and why). No general knowledge, errands, gifts or
    one-off purchases. A short fact about the user goes to manage_memory, and a
    current value that memory, a program or a project holds is not copied here:
    link to it. The batch is all-or-nothing.

    Args:
        operations: Each has an action:
            - "create": title, body (where it stands: short markdown sections
              such as Situation, Ruled out, Open), optional decisions and links;
              separate_from only when a refusal named a close note and this is
              another topic: that note's id
            - "patch": id, old_text (an exact span of the body, matching once)
              and new_text ("" removes it); or a new title, links (the whole
              list, it replaces the old one) or decisions
            - "decide": id, decisions to add; a changed decision is a new one
              that says what it replaces
            - "delete": id (restorable for a while)
            decisions: each has text, why, decided_on (YYYY-MM-DD, the day the
              user decided; default today) and revisit (what would change it)
            links: owners of the topic's current facts: "sports:<program id>",
              "language:<program id>" or "project:<project id>"; and saved
              files such as a receipt or manual: "document:<document id>"

    Returns:
        One line per operation: CREATED/UPDATED/DECISION ADDED/DELETED with the
        id, or REJECTED with the reason.
    """
    check_autonomous_permission("manage_notes", {"operation_count": len(operations)})
    conversation_id, user_id = get_conversation_context()
    if not user_id:
        return tool_error("No user context available, nothing was saved.", retriable=False)
    if not operations:
        return "No operations submitted."
    if len(operations) > Config.NOTES_MAX_OPS_PER_CALL:
        reason = f"{len(operations)} operations, the limit is {Config.NOTES_MAX_OPS_PER_CALL}"
        return tool_error(_rejection(user_id, "batch", f"{reason}. Nothing was applied."))
    if _is_program_chat(conversation_id, user_id):
        return tool_error(
            "This chat's program keeps its own data (kv_store) and only reads notes. "
            "Notes are saved from an ordinary chat.",
            retriable=False,
        )
    return _run_batch(user_id, conversation_id, operations)


@tool
def search_notes(query: str) -> str:
    """Find the user's topic notes: what earlier chats settled about a lasting
    topic, with the reasons, what was ruled out and what is open. The chats
    themselves are often deleted, so look here before saying you do not know,
    and before advising again on something the user may have decided.

    Args:
        query: The topic, or a short question. Matches words and meaning.

    Returns:
        Matching notes with ids and dates, best first; read one with open_note.
    """
    check_autonomous_permission("search_notes", {"query": query})
    _conversation_id, user_id = get_conversation_context()
    if not user_id:
        return tool_error("No user context available, cannot search notes.", retriable=False)
    if not query.strip():
        return tool_error("'query' is required.")
    notes = db.list_notes(user_id)
    found = rank_notes(user_id, query.strip(), notes)
    shown = found[: Config.NOTES_SEARCH_MAX_RESULTS]  # cut: the first line below
    logger.info(
        "Notes searched",
        extra={"user_id": user_id, "results": len(found), "notes": len(notes)},
    )
    if not shown:
        return f"No topic note matches '{query}' ({len(notes)} notes)."
    lines = [f"Found {len(shown)} of {len(found)} matching notes (open_note reads one):"]
    for note in shown:
        changed = to_local(note.updated_at).strftime("%Y-%m-%d")
        lines.append(
            f"- {short_memory_id(note.id)} | {note.title} | changed {changed}, "
            f"{len(note.decisions)} decisions"
        )
    return "\n".join(lines)


@tool
def open_note(id: str) -> str:
    """Read one of the user's topic notes in full, with the current facts that
    belong to its topic. For an analysis across topics, open every note it needs.

    Args:
        id: The note's id from search_notes.

    Returns:
        Where the topic stands, its dated decisions, and the current facts from
        memory, programs and projects.
    """
    check_autonomous_permission("open_note", {"id": id})
    conversation_id, user_id = get_conversation_context()
    if not user_id:
        return tool_error("No user context available.", retriable=False)
    notes = {n.id: n for n in db.list_notes(user_id)}
    found = matching_memory_ids(id.strip(), notes)
    if len(found) != 1:
        return tool_error(f"No note with id={id}; it may be deleted. Use search_notes.")
    note = notes[found[0]]
    db.touch_note_opened(note.id)
    logger.info(
        "Note opened",
        extra={
            "user_id": user_id,
            "note_id": note.id,
            "conversation_id": conversation_id,
            "other_chat": note.source_conversation_id != conversation_id,
        },
    )
    changed = to_local(note.updated_at).strftime("%Y-%m-%d")
    head = f"# {note.title}\nid={short_memory_id(note.id)}, changed {changed}"
    if note.links:
        head += f", links: {', '.join(note.links)}"
    parts = [head, note.body]
    if note.decisions:
        parts.append(
            "Decisions (true on their date):\n"
            + "\n".join(
                f"- {d.decided_on}: {d.text} Why: {d.why}"
                + (f" Would change it: {d.revisit}" if d.revisit else "")
                for d in note.decisions
            )
        )
    if facts := current_facts(user_id, note, with_memories=is_permitted("search_memory")):
        parts.append(
            "Current facts, from where they are kept. Where the note differs, these are "
            f"right:\n{facts}"
        )
    return "\n\n".join(parts)
