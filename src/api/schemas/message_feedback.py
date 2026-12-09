"""Answer feedback: a thumbs-down with a reason on a reply
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md)."""

from typing import Self

from pydantic import Field, model_validator

from src.api.schemas.base import RequestModel, ResponseModel
from src.constants import FEEDBACK_NOTE_MAX_CHARS
from src.db.models.dataclasses import FeedbackReason


class FeedbackRequest(RequestModel):
    """What was wrong with the reply; a note only with "other"."""

    reason: FeedbackReason
    note: str | None = Field(default=None, max_length=FEEDBACK_NOTE_MAX_CHARS)

    @model_validator(mode="after")
    def _note_needs_other(self) -> Self:
        # A blank note is no note (the log's has_note stays honest)
        self.note = (self.note or "").strip() or None
        if self.note is not None and self.reason != "other":
            raise ValueError('A note goes only with the reason "other".')
        return self


class FeedbackResponse(ResponseModel):
    """The viewer's own feedback on a reply."""

    reason: FeedbackReason
    note: str | None = Field(default=None, description='The "other" note, if any')
