"""Chat request and message response schemas."""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import Field, field_validator, model_validator

from src.api.schemas.base import QueryModel, RequestModel, ResponseModel, Timestamp, parse_int
from src.api.schemas.files import (
    FileAttachment,
    FileMetadataResponse,
    GeneratedImageResponse,
    SourceResponse,
)
from src.api.schemas.message_feedback import FeedbackResponse
from src.api.schemas.proposals import ProposalResponse
from src.api.schemas.schedules import DeliveryResponse
from src.config import Config


class ClientLocation(RequestModel):
    """Device GPS fix sent by the frontend when location sharing is enabled."""

    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: float | None = Field(default=None, ge=0)
    timestamp_ms: int | None = Field(default=None, ge=0)


class FinishNowRequest(RequestModel):
    """Schema for POST /api/conversations/<conv_id>/chat/finish-now: the
    running deep-research turn, by its assistant message id."""

    message_id: str = Field(..., min_length=1, max_length=64)


_UUID = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


class StopChatRequest(RequestModel):
    """Schema for POST /api/conversations/<conv_id>/chat/stop.

    Names the turn to stop by its assistant message id (from the stream's
    user_message_saved event), so a Stop never hits a different turn - or,
    before that event arrived, by the client's id of the message the turn
    answers.
    """

    message_id: str | None = Field(default=None, min_length=1, max_length=64)
    client_message_id: str | None = Field(
        default=None,
        max_length=64,
        pattern=_UUID,
        description="The sent message's id, before the turn's ack",
    )

    @model_validator(mode="after")
    def one_turn_named(self) -> StopChatRequest:
        if (self.message_id is None) == (self.client_message_id is None):
            raise ValueError("give message_id or client_message_id (exactly one)")
        return self


class InterjectRequest(RequestModel):
    """Schema for POST /api/conversations/<conv_id>/chat/interject.

    Mid-run steering: guidance for a turn that is currently streaming,
    injected between the agent's tool rounds.
    """

    message: str = Field(..., min_length=1, max_length=4000)
    client_message_id: str | None = Field(
        default=None, description="Id of the bubble the client rendered (saved under it; UUID)"
    )

    @field_validator("client_message_id")
    @classmethod
    def validate_client_message_id(cls, v: str | None) -> str | None:
        """Becomes the row's primary key - UUIDs only (as for chat sends)."""
        if v is not None and not re.fullmatch(
            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", v
        ):
            raise ValueError("client_message_id must be a UUID")
        return v


class DeepResearchStart(RequestModel):
    """Start a deep-research run from its card, with the user's final plan."""

    proposal_id: str
    sub_questions: list[str] = Field(default_factory=list)
    context: str = ""


class VerifyClaimAction(RequestModel):
    """Look it up on a claim card: verify one claim of an earlier answer."""

    type: Literal["verify_claim"]
    source_message_id: str | None = None
    claim_index: int | None = Field(default=None, ge=0)
    quote: str = Field(..., max_length=500)


class DeepResearchAction(RequestModel):
    """Start on a deep-research offer (the server fills it from the started plan)."""

    type: Literal["deep_research"]
    offer_message_id: str
    items: int = Field(default=0, ge=0)
    minutes: int = Field(default=0, ge=0)


class ContinueAction(RequestModel):
    """Continue on a reply that stopped early."""

    type: Literal["continue"]
    source_message_id: str


class QuickActionAction(RequestModel):
    """A program's saved prompt, with what the user filled in after it."""

    type: Literal["quick_action"]
    label: str = Field(..., max_length=100)
    prompt_length: int = Field(..., ge=0, description="The saved prompt's share of the message")


class ArtifactAction(RequestModel):
    """A button inside an artifact."""

    type: Literal["artifact"]
    source_message_id: str
    title: str = Field(..., max_length=500)


class QuizAnswersAction(RequestModel):
    """The answers picked in a quiz."""

    type: Literal["quiz_answers"]
    source_message_id: str


class PlannerStartAction(RequestModel):
    """Opening an empty planner."""

    type: Literal["planner_start"]


# What a user message sent on the user's behalf was (rendered as an action row)
MessageAction = Annotated[
    VerifyClaimAction
    | DeepResearchAction
    | ContinueAction
    | QuickActionAction
    | ArtifactAction
    | QuizAnswersAction
    | PlannerStartAction,
    Field(discriminator="type"),
]


class ChatRequest(RequestModel):
    """Schema for POST /api/conversations/<conv_id>/chat/batch and /chat/stream.

    Validates structure. File content validation happens separately via
    validate_files() in src/utils/files.py.
    """

    message: str = Field(default="")
    files: list[FileAttachment] = Field(default_factory=list)
    force_tools: list[str] = Field(default_factory=list)
    anonymous_mode: bool = Field(default=False)
    client_location: ClientLocation | None = Field(default=None)
    client_message_id: str | None = Field(default=None)
    # Answer the last user message again, without adding one
    rerun_mode: Literal["regenerate"] | None = Field(default=None)
    replaces_message_id: str | None = Field(
        default=None,
        description=(
            "Regenerate only: the reply this re-run replaces. The server deletes it "
            "when the turn starts, so a re-run lost on the way leaves it in place"
        ),
    )
    deep_research: DeepResearchStart | None = Field(
        default=None, description="Run deep research from this card (stream endpoint only)"
    )
    action: MessageAction | None = Field(
        default=None, description="What this message is, when the app sent it for the user"
    )
    app_sent: bool = Field(
        default=False,
        description=(
            "Sent by the app on the user's behalf (an artifact's or a card's button), "
            "not typed: it never answers a proposal card"
        ),
    )

    @field_validator("client_message_id")
    @classmethod
    def validate_client_message_id(cls, v: str | None) -> str | None:
        """Client-generated message IDs become the row's primary key — UUIDs only."""
        if v is not None and not re.fullmatch(
            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", v
        ):
            raise ValueError("client_message_id must be a UUID")
        return v

    @field_validator("force_tools")
    @classmethod
    def validate_force_tools(cls, v: list[str]) -> list[str]:
        """Restrict to plain tool identifiers.

        Items are interpolated verbatim into the LLM system prompt
        (get_force_tools_prompt), so anything beyond an identifier is a
        prompt-injection vector.
        """
        for name in v:
            if not re.fullmatch(r"[a-z0-9_]{1,64}", name):
                raise ValueError(f"Invalid tool name: {name!r}")
        return v

    @field_validator("files")
    @classmethod
    def validate_files_count(cls, v: list[FileAttachment]) -> list[FileAttachment]:
        """Validate file count limit."""
        if len(v) > Config.MAX_FILES_PER_MESSAGE:
            raise ValueError(f"Too many files. Maximum is {Config.MAX_FILES_PER_MESSAGE}")
        return v

    @model_validator(mode="after")
    def validate_message_or_files(self) -> ChatRequest:
        """Ensure at least message or files is provided (unless re-running)."""
        message_text = self.message.strip() if self.message else ""
        if self.replaces_message_id and not self.rerun_mode:
            raise ValueError("replaces_message_id needs rerun_mode=regenerate")
        if self.rerun_mode:
            if message_text or self.files:
                raise ValueError("rerun_mode requests must not include message or files")
            return self
        if not message_text and not self.files:
            raise ValueError("Message or files required")
        return self


class ClaimAnnotationResponse(ResponseModel):
    """A grounding-check claim in an assistant message."""

    type: Literal["claim"]
    verdict: Literal["supported", "partial", "not_found", "contradicted"]
    quote: str = Field(description="Literal phrase from the message content")
    prefix: str = Field(
        default="", description="Text right before the quote (disambiguates repeats)"
    )
    reason: str | None = None
    source: int | None = Field(default=None, description="1-based index into sources")
    source_quote: str | None = Field(default=None, description="Literal passage from that source")


class GroundingSummaryResponse(ResponseModel):
    """Footer summary of a grounding-checked message."""

    checked: bool
    source_count: int | None = None
    legacy: bool | None = Field(
        default=None, description="Converted from pre-Oct-3-2026 inline markers"
    )


class NoteChangeRef(ResponseModel):
    """A topic note a reply changed."""

    id: str = Field(description="Note id")
    title: str = Field(description="Note title when the reply was saved")
    action: Literal["created", "updated", "deleted"]


class ArtifactRef(ResponseModel):
    """One artifact version shown under a message."""

    id: str = Field(description="Artifact id")
    version: int = Field(description="Version shown in this message")
    title: str = Field(description="Artifact title")


class VerifyClaimActionResponse(ResponseModel):
    """A stored verify-claim action (null ids: converted from old messages)."""

    type: Literal["verify_claim"]
    source_message_id: str | None = None
    claim_index: int | None = None
    quote: str


class DeepResearchActionResponse(ResponseModel):
    """A stored deep-research start, with the started plan's size."""

    type: Literal["deep_research"]
    offer_message_id: str
    items: int = 0
    minutes: int = 0


class ContinueActionResponse(ResponseModel):
    """A stored Continue."""

    type: Literal["continue"]
    source_message_id: str


class QuickActionActionResponse(ResponseModel):
    """A stored quick action; the content's first `prompt_length` characters
    (UTF-16 units) are the saved prompt, the rest the user's own words."""

    type: Literal["quick_action"]
    label: str
    prompt_length: int


class ArtifactActionResponse(ResponseModel):
    """A stored send from an artifact's button."""

    type: Literal["artifact"]
    source_message_id: str
    title: str


class QuizAnswersActionResponse(ResponseModel):
    """Stored quiz answers."""

    type: Literal["quiz_answers"]
    source_message_id: str


class PlannerStartActionResponse(ResponseModel):
    """A stored planner start."""

    type: Literal["planner_start"]


# The action as stored and sent back (a response model: every field is sent)
MessageActionResponse = Annotated[
    VerifyClaimActionResponse
    | DeepResearchActionResponse
    | ContinueActionResponse
    | QuickActionActionResponse
    | ArtifactActionResponse
    | QuizAnswersActionResponse
    | PlannerStartActionResponse,
    Field(discriminator="type"),
]


class MessageResponse(ResponseModel):
    """Message in a conversation."""

    id: str
    role: Literal["user", "assistant"]
    content: str
    files: list[FileMetadataResponse] | None = None
    sources: list[SourceResponse] | None = None
    generated_images: list[GeneratedImageResponse] | None = None
    language: str | None = Field(
        default=None, description="ISO 639-1 language code for TTS (e.g., 'en', 'cs')"
    )
    stopped_early: bool | None = Field(
        default=None, description="Reply was cut off by a turn budget (offer Continue)"
    )
    stop_reason: Literal["user"] | None = Field(
        default=None,
        description="Why the reply ended early: 'user' = stopped by the user (offer Continue)",
    )
    annotations: list[ClaimAnnotationResponse] | None = None
    grounding: GroundingSummaryResponse | None = None
    research: dict[str, Any] | None = Field(
        default=None, description="A deep-research report's run data ({run}); offers are proposals"
    )
    artifacts: list[ArtifactRef] | None = Field(
        default=None, description="Artifact versions shown under the reply"
    )
    note_changes: list[NoteChangeRef] | None = Field(
        default=None, description="Topic notes the reply saved, updated or deleted"
    )
    action: MessageActionResponse | None = Field(
        default=None, description="What a message sent on the user's behalf was"
    )
    delivery: DeliveryResponse | None = Field(
        default=None, description="The scheduled item that delivered this turn"
    )
    memory_note: str | None = Field(
        default=None, description="What the background memory review saved after this reply"
    )
    feedback: FeedbackResponse | None = Field(
        default=None, description="The viewer's own thumbs-down on this reply"
    )
    ratable: bool | None = Field(
        default=None, description="A reply a model wrote, which answer feedback may rate"
    )
    model_fallback: str | None = Field(
        default=None,
        description="The model that wrote the reply when the conversation's own model was down",
    )
    proposals: list[ProposalResponse] | None = Field(
        default=None, description="The proposal cards this reply shows"
    )
    created_at: Timestamp


class ChatBatchResponse(ResponseModel):
    """Response from batch chat endpoint.

    An answer-only turn (a typed answer to a run's card) has no reply: id,
    content and created_at are absent, answer_only is set and
    answered_proposals lists the cards it resolved.
    """

    id: str | None = None
    role: Literal["assistant"] = "assistant"
    content: str | None = None
    answer_only: bool | None = Field(
        default=None, description="The message only answered a run's card: no reply of its own"
    )
    answered_proposals: list[ProposalResponse] | None = Field(
        default=None, description="The cards the message answered (answer-only turns)"
    )
    files: list[FileMetadataResponse] | None = None
    sources: list[SourceResponse] | None = None
    generated_images: list[GeneratedImageResponse] | None = None
    language: str | None = Field(
        default=None, description="ISO 639-1 language code for TTS (e.g., 'en', 'cs')"
    )
    stopped_early: bool | None = Field(
        default=None, description="Reply was cut off by a turn budget (offer Continue)"
    )
    stop_reason: Literal["user"] | None = Field(
        default=None,
        description="Why the reply ended early: 'user' = stopped by the user (offer Continue)",
    )
    unanswered_steering_id: str | None = Field(
        default=None,
        description=(
            "Steering sent during this turn that it never read, now ordered after the "
            "reply (the client starts a follow-up turn that answers it)"
        ),
    )
    annotations: list[ClaimAnnotationResponse] | None = None
    grounding: GroundingSummaryResponse | None = None
    research: dict[str, Any] | None = Field(
        default=None, description="A deep-research report's run data ({run}); offers are proposals"
    )
    artifacts: list[ArtifactRef] | None = Field(
        default=None, description="Artifact versions shown under the reply"
    )
    note_changes: list[NoteChangeRef] | None = Field(
        default=None, description="Topic notes the reply saved, updated or deleted"
    )
    proposals: list[ProposalResponse] | None = Field(
        default=None, description="The proposal cards this reply shows"
    )
    created_at: Timestamp | None = None
    title: str | None = Field(
        default=None, description="Auto-generated conversation title (first message only)"
    )
    user_message_id: str | None = Field(
        default=None, description="Real ID of the user message (for updating temp IDs in frontend)"
    )
    model_fallback: str | None = Field(
        default=None,
        description="Model that answered when the conversation's model was unavailable (503)",
    )
    message_count: int | None = Field(
        default=None,
        description="The conversation's message count after this turn (sync baseline)",
    )


class ResumeStreamQuery(QueryModel):
    """Query for GET .../chat/stream/<message_id>/resume."""

    after_seq: int = Field(default=0, description="seq of the last SSE event rendered (0: none)")

    @field_validator("after_seq", mode="before")
    @classmethod
    def _after_seq(cls, value: Any) -> Any:
        return parse_int(value, 0)
