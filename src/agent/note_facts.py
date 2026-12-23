"""What surrounds a topic note: its ranking, and the current facts it does not
repeat. Each fact has one owner - memory, a program or a project - so opening a
note reads them there instead of trusting a copy that went stale."""

from __future__ import annotations

import json

from src.config import Config
from src.db.models import Document, Note, db
from src.services.model_provider import resolve
from src.utils.clock import local_today
from src.utils.embeddings import embed_text, min_similarity, top_k_similar
from src.utils.logging import get_logger
from src.utils.memory_ids import matching_memory_ids, short_memory_id

logger = get_logger(__name__)

_PROGRAM_KINDS = ("sports", "language")


def note_text(note: Note) -> str:
    """What a note is embedded and searched by. The newest decisions come first:
    an embedding reads only the start of a long text."""
    decisions = [f"{d.text} {d.why}" for d in reversed(note.decisions)]
    return "\n".join([note.title, note.body, *decisions])


def _similar(
    user_id: str, kind: str, query: str, ids: set[str], k: int, floor: float | None = None
) -> list[tuple[str, float]]:
    """(id, score) of the stored vectors closest to the query, best first;
    ``floor`` replaces the model's minimum score."""
    if not Config.EMBEDDINGS_ENABLED or not ids:
        return []
    model = resolve("embedding")
    vector = embed_text(query, model)
    if vector is None:
        return []
    db.record_embedding_cost(query, user_id, model)
    stored = db.get_embeddings_for_refs(kind, ids, model)
    ranked = top_k_similar(vector, [(ref, blob) for ref, _dim, blob in stored], k)
    least = min_similarity(model) if floor is None else floor
    return [(ref, score) for ref, score in ranked if score >= least]


def nearest_note(user_id: str, query: str, notes: list[Note]) -> tuple[Note, float] | None:
    """The note closest in meaning, with its score."""
    by_id = {n.id: n for n in notes}
    best = _similar(user_id, "note", query, set(by_id), 1)
    return (by_id[best[0][0]], best[0][1]) if best else None


def note_scores(user_id: str, query: str, notes: list[Note]) -> dict[str, float]:
    """Every note's score, best first; one without a vector yet is missing."""
    ids = {n.id for n in notes}
    return dict(_similar(user_id, "note", query, ids, len(ids), floor=-1.0))


def rank_notes(user_id: str, query: str, notes: list[Note]) -> list[Note]:
    """Notes matching the query: the ones holding every word, then by meaning."""
    words = query.casefold().split()
    by_id = {n.id: n for n in notes}
    ids = [n.id for n in notes if all(w in note_text(n).casefold() for w in words)]
    ids += [ref for ref, _score in _similar(user_id, "note", query, set(by_id), len(by_id))]
    return [by_id[i] for i in dict.fromkeys(ids)]


def _program_ids(user_id: str, kind: str) -> list[str]:
    try:
        programs = json.loads(db.kv_get(user_id, kind, "programs") or "[]")
        return [str(p["id"]) for p in programs]
    except ValueError, TypeError, KeyError:
        logger.warning("Program list unreadable", extra={"user_id": user_id, "kind": kind})
        return []


def link_error(user_id: str, link: str) -> str | None:
    """Why a link names nothing of the user's, or None."""
    kind, _, ref = link.partition(":")
    if kind in _PROGRAM_KINDS:
        known = _program_ids(user_id, kind)
        return None if ref in known else f"no {kind} program '{ref}' (have: {', '.join(known)})"
    if kind == "project":
        return None if db.get_project(ref, user_id) else f"no project '{ref}' of the user"
    if kind == "document":
        return None if _document(user_id, ref) else f"no saved document '{ref}'"
    return f"link '{link}' is not sports:, language:, project: or document:"


def _document(user_id: str, ref: str) -> Document | None:
    """The user's live document a (short) id names."""
    today = local_today()
    live = {d.id: d for d in db.list_documents(user_id) if not d.expired(today)}
    found = matching_memory_ids(ref, live)
    return live[found[0]] if len(found) == 1 else None


def _cut(value: str) -> str:
    limit = Config.NOTE_FACT_MAX_CHARS
    return (
        value if len(value) <= limit else f"{value[:limit]} [cut: {len(value)} characters in all]"
    )


def _program_facts(user_id: str, kind: str, program: str) -> list[str]:
    prefix = f"{program}:"
    return [
        f"- {key.removeprefix(prefix)}: {_cut(value)}"
        for key, value in db.kv_list(user_id, kind, prefix)
        if key.startswith(prefix)  # LIKE reads "_" in an id as any character
    ]


def _project_facts(user_id: str, project_id: str) -> tuple[str, list[str]] | None:
    """The project's name and memories, while the user is still a member."""
    project = db.get_project(project_id, user_id)
    if project is None:
        return None
    today = local_today()
    live = [m for m in db.list_project_memories(project_id) if not m.expired(today)]
    return project.name, [f"- {m.content}" for m in live]


def _joined(sections: list[tuple[str, list[str]]]) -> str:
    """The sections as text, whole lines up to NOTE_FACTS_MAX_CHARS."""
    out: list[str] = []
    room = Config.NOTE_FACTS_MAX_CHARS
    for name, lines in sections:
        for i, line in enumerate(lines):
            entry = f"{name}:\n{line}" if i == 0 else line
            room -= len(entry)
            if room < 0:
                return "\n".join([*out, "[more facts were left out: too long to show here]"])
            out.append(entry)
    return "\n".join(out)


def current_facts(user_id: str, note: Note, *, with_memories: bool) -> str:
    """The facts of a note's topic, read from their owners; "" when there are none."""
    today = local_today()
    listed = db.list_memories(user_id) if with_memories else []
    memories = {m.id: m for m in listed if not m.expired(today)}
    near = _similar(user_id, "memory", note_text(note), set(memories), Config.NOTE_MAX_MEMORIES)
    sections = [("Memory", [f"- {memories[ref].content}" for ref, _score in near])]
    for link in note.links:
        kind, _, ref = link.partition(":")
        if kind in _PROGRAM_KINDS:
            sections.append(
                (f"{kind.capitalize()} program {ref}", _program_facts(user_id, kind, ref))
            )
        elif kind == "document":
            if doc := _document(user_id, ref):
                line = f'- "{doc.title}" (open_document id={short_memory_id(doc.id)})'
                sections.append(("Saved document", [line]))
        elif facts := _project_facts(user_id, ref):
            sections.append((f"Project {facts[0]}", facts[1]))
    return _joined(sections)
