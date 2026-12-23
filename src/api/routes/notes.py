"""Topic-note routes: list, correct, delete, restore.

The agent writes notes from chat (manage_notes); the Library shows them. Notes
are the user's own: every query is scoped by user id.
"""

from apiflask import APIBlueprint

from src.agent.note_facts import note_text
from src.api.errors import raise_conflict_error, raise_not_found_error
from src.api.schemas.common import StatusResponse
from src.api.schemas.notes import NoteResponse, NotesResponse, UpdateNoteRequest
from src.api.validation import validate_request
from src.auth.jwt_auth import require_auth
from src.config import Config
from src.db.models import Note, User, db
from src.utils.clock import to_api
from src.utils.logging import get_logger

logger = get_logger(__name__)

api = APIBlueprint("notes", __name__, url_prefix="/api", tag="Notes")


def _serialize(note: Note) -> dict[str, object]:
    return {
        "id": note.id,
        "title": note.title,
        "body": note.body,
        "previous_body": note.previous_body,
        "decisions": [
            {
                "id": d.id,
                "decided_on": d.decided_on.isoformat(),
                "text": d.text,
                "why": d.why,
                "revisit": d.revisit,
            }
            for d in note.decisions
        ],
        "created_at": to_api(note.created_at),
        "updated_at": to_api(note.updated_at),
        "deleted_at": to_api(note.deleted_at) if note.deleted_at else None,
    }


def _embed(note: Note) -> None:
    """Search and the first-message hint go by the note as it is now."""
    db.embed_and_store_async(note.user_id, "note", note.id, note_text(note))


@api.route("/notes", methods=["GET"])
@api.output(NotesResponse)
@require_auth
def list_notes(user: User) -> dict[str, object]:
    """The user's topic notes and the recently deleted ones."""
    return {
        "notes": [_serialize(n) for n in db.list_notes(user.id)],
        "deleted": [_serialize(n) for n in db.list_deleted_notes(user.id)],
        "limit": Config.NOTES_MAX_ENTRIES,
    }


@api.route("/notes/<note_id>", methods=["PATCH"])
@api.output(NoteResponse)
@api.doc(responses=[400, 404, 409])
@require_auth
@validate_request(UpdateNoteRequest)
def update_note(user: User, data: UpdateNoteRequest, note_id: str) -> dict[str, object]:
    """Correct a note's title and text."""
    current = db.get_note(note_id, user.id)
    if current is None or current.deleted_at is not None:
        raise_not_found_error("Note")
    note = db.edit_note(
        note_id, user.id, title=data.title, body=data.body, expected_body=data.expected_body
    )
    if note is None:
        raise_conflict_error("This note changed meanwhile. Refresh the Library to see it.")
    _embed(note)
    logger.info("Note edited by user", extra={"user_id": user.id, "note_id": note_id})
    return _serialize(note)


@api.route("/notes/<note_id>", methods=["DELETE"])
@api.output(StatusResponse)
@api.doc(responses=[404])
@require_auth
def delete_note(user: User, note_id: str) -> dict[str, str]:
    """Delete a note (soft delete, restorable for a while)."""
    if not db.delete_note(note_id, user.id):
        raise_not_found_error("Note")
    logger.info("Note deleted by user", extra={"user_id": user.id, "note_id": note_id})
    return {"status": "deleted"}


@api.route("/notes/<note_id>/restore", methods=["POST"])
@api.output(StatusResponse)
@api.doc(responses=[404, 409])
@require_auth
def restore_note(user: User, note_id: str) -> dict[str, str]:
    """Restore a deleted note, unless the notes are full."""
    note = db.get_note(note_id, user.id)
    if note is None or note.deleted_at is None:
        raise_not_found_error("Note")
    if not db.restore_note(note_id, user.id, max_entries=Config.NOTES_MAX_ENTRIES):
        raise_conflict_error(
            f"You already have {Config.NOTES_MAX_ENTRIES} notes, the most there can be. "
            "Delete one first."
        )
    return {"status": "restored"}


@api.route("/notes/decisions/<decision_id>", methods=["DELETE"])
@api.output(StatusResponse)
@api.doc(responses=[404])
@require_auth
def delete_note_decision(user: User, decision_id: str) -> dict[str, str]:
    """Remove one wrong decision from a note, for good."""
    note_id = db.delete_note_decision(decision_id, user.id)
    if note_id is None:
        raise_not_found_error("Decision")
    if note := db.get_note(note_id, user.id):
        _embed(note)
    logger.info("Note decision removed", extra={"user_id": user.id, "decision_id": decision_id})
    return {"status": "deleted"}
