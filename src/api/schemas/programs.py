"""Program schemas: shared quick actions, sports tracking, language learning."""

from __future__ import annotations

from typing import Any

from pydantic import Field, field_validator

from src.api.schemas.base import (
    LiveTurnFields,
    MessagesPaginationResponse,
    RequestModel,
    ResponseModel,
    Timestamp,
)
from src.services.program_setup import QUICK_ACTION_MAX_FIELDS, QUICK_ACTIONS_MAX_PER_PROGRAM


class QuickActionItem(RequestModel):
    """A one-tap saved prompt for a program conversation."""

    id: str = Field(..., min_length=1, max_length=32, pattern=r"^[A-Za-z0-9_-]+$")
    emoji: str = Field(..., min_length=1, max_length=10)
    label: str = Field(..., min_length=1, max_length=40)
    body: str = Field(..., min_length=1, max_length=2000)
    fields: list[str] = Field(default_factory=list, max_length=QUICK_ACTION_MAX_FIELDS)

    @field_validator("fields")
    @classmethod
    def _fields_non_empty_and_short(cls, value: list[str]) -> list[str]:
        cleaned = [f.strip() for f in value]
        if any(not f or len(f) > 40 for f in cleaned):
            raise ValueError("each field label must be 1-40 characters")
        return cleaned


class QuickActionResponse(ResponseModel):
    """A saved quick action as the program listings send it."""

    id: str
    emoji: str
    label: str
    body: str
    fields: list[str] = Field(default_factory=list)


class UpdateQuickActionsRequest(RequestModel):
    """Replace a program's full ordered quick-action list."""

    quick_actions: list[QuickActionItem] = Field(
        default_factory=list, max_length=QUICK_ACTIONS_MAX_PER_PROGRAM
    )


class SetupFieldChange(ResponseModel):
    """One changed field: its name for people, the old and new value ("" = none)."""

    field: str
    before: str
    after: str


class SetupSuggestion(ResponseModel):
    """One suggested change to a program's setup, as the Review returns it."""

    id: str
    change: dict[str, object]
    summary: str
    before: str
    after: str
    changes: list[SetupFieldChange]
    evidence: list[str]


class SetupReviewResponse(ResponseModel):
    """The Review's suggestions (an empty list: nothing to change)."""

    suggestions: list[SetupSuggestion]


class SetupChangeRequest(RequestModel):
    """Accept or reject one suggestion from the Review."""

    change: dict[str, object]
    summary: str = Field(..., min_length=1, max_length=200)
    # Shown again when a collision sends back a refreshed suggestion
    evidence: list[str] = Field(default_factory=list, max_length=5)


class ProgramItem(ResponseModel):
    """A single program, sports or language."""

    id: str
    name: str
    emoji: str
    created_at: Timestamp
    has_conversation: bool = False
    quick_actions: list[QuickActionResponse] = Field(default_factory=list)
    last_session_at: Timestamp | None = Field(
        default=None,
        description="When the coach last logged a session, else the user's last message",
    )
    session_count: int = Field(
        default=0, description="Local days the user wrote in the program's chat"
    )


class SportsProgramItem(ProgramItem):
    """A single sports training program."""


class SportsProgramsResponse(ResponseModel):
    """List of user's sports programs."""

    programs: list[SportsProgramItem]


class CreateSportsProgramRequest(RequestModel):
    """Request to create a new sports program."""

    name: str = Field(..., min_length=1, max_length=100)
    emoji: str = Field(..., min_length=1, max_length=10)


class SportsConversationResponse(LiveTurnFields):
    """Sports program conversation with messages."""

    id: str
    title: str
    model: str
    program: str
    created_at: Timestamp
    updated_at: Timestamp
    messages: list[dict[str, Any]]
    message_pagination: MessagesPaginationResponse
    anonymous_mode: bool = Field(..., description="Memory and integrations off")


class SportsResetResponse(ResponseModel):
    """Response from resetting a sports conversation."""

    success: bool
    message: str


class LanguageProgramItem(ProgramItem):
    """A single language learning program."""


class LanguageProgramsResponse(ResponseModel):
    """List of user's language programs."""

    programs: list[LanguageProgramItem]


class CreateLanguageProgramRequest(RequestModel):
    """Request to create a new language program."""

    name: str = Field(..., min_length=1, max_length=100)
    emoji: str = Field(..., min_length=1, max_length=10)


class LanguageConversationResponse(LiveTurnFields):
    """Language program conversation with messages."""

    id: str
    title: str
    model: str
    program: str
    created_at: Timestamp
    updated_at: Timestamp
    messages: list[dict[str, Any]]
    message_pagination: MessagesPaginationResponse
    anonymous_mode: bool = Field(..., description="Memory and integrations off")


class LanguageResetResponse(ResponseModel):
    """Response from resetting a language conversation."""

    success: bool
    message: str
