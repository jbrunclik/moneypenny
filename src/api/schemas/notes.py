"""Topic-note schemas."""

from __future__ import annotations

from pydantic import Field, field_validator

from src.api.schemas.base import RequestModel, ResponseModel, Timestamp
from src.config import Config


class NoteDecisionResponse(ResponseModel):
    """One dated decision of a note."""

    id: str
    decided_on: str = Field(description="The local day it was decided (YYYY-MM-DD)")
    text: str
    why: str
    revisit: str = Field(description="What would change it (may be empty)")


class NoteResponse(ResponseModel):
    """One topic note, in full."""

    id: str
    title: str
    body: str = Field(description="Where the topic stands (markdown)")
    previous_body: str | None = Field(default=None, description="The text before the last change")
    decisions: list[NoteDecisionResponse]
    created_at: Timestamp
    updated_at: Timestamp
    deleted_at: Timestamp | None = None


class NotesResponse(ResponseModel):
    """The user's topic notes, the recently deleted ones and the cap."""

    notes: list[NoteResponse]
    deleted: list[NoteResponse]
    limit: int = Field(description="Maximum notes per user")


class UpdateNoteRequest(RequestModel):
    """The user's own correction of a note."""

    title: str = Field(min_length=1, max_length=Config.NOTE_TITLE_MAX_CHARS)
    body: str = Field(min_length=1, max_length=Config.NOTE_BODY_MAX_CHARS)
    expected_body: str = Field(description="The text the edit started from; 409 if it changed")

    @field_validator("title", "body")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("must not be empty")
        return value.strip()

    @field_validator("title")
    @classmethod
    def _one_line(cls, value: str) -> str:
        return " ".join(value.split())
