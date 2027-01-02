"""Database model dataclasses.

These dataclasses represent the core entities stored in the database.
They are returned by Database methods and used throughout the application.
"""

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Literal, NotRequired, TypedDict

from src.enums import MessageRole
from src.utils.files import StoredFile

# The JSON a message stores beside its text (messages.annotations, .grounding,
# .action, .artifacts). The API's response models mirror them
# (src/api/schemas/chat.py), and the frontend reads them back.

Verdict = Literal["supported", "partial", "not_found", "contradicted"]


class ClaimAnnotation(TypedDict):
    """A grounding-check claim in an assistant message."""

    type: Literal["claim"]
    verdict: Verdict
    quote: str  # a literal phrase of the message content
    prefix: str  # the text right before it (tells repeats apart)
    reason: NotRequired[str]
    source: NotRequired[int]  # 1-based index into the message's sources
    source_quote: NotRequired[str]  # the passage of that source


class GroundingSummary(TypedDict):
    """The footer of a grounding-checked message."""

    checked: bool  # False: the check was due but could not run
    source_count: NotRequired[int]
    legacy: NotRequired[bool]  # converted from pre-Oct-3-2026 inline markers


class VerifyClaimAction(TypedDict):
    """Look it up on a claim card (null ids: converted from old messages)."""

    type: Literal["verify_claim"]
    source_message_id: str | None
    claim_index: int | None
    quote: str


class DeepResearchAction(TypedDict):
    """A started deep-research run, with its plan's size."""

    type: Literal["deep_research"]
    offer_message_id: str
    items: int
    minutes: int


class ContinueAction(TypedDict):
    """Continue on a reply that stopped early."""

    type: Literal["continue"]
    source_message_id: str


class QuickActionAction(TypedDict):
    """A program's saved prompt. The content opens with the prompt, its first
    `prompt_length` characters (UTF-16 units, as the client counts); the rest
    is what the user filled in."""

    type: Literal["quick_action"]
    label: str
    prompt_length: int


class ArtifactAction(TypedDict):
    """A button inside an artifact."""

    type: Literal["artifact"]
    source_message_id: str
    title: str


class QuizAnswersAction(TypedDict):
    """The answers picked in a quiz."""

    type: Literal["quiz_answers"]
    source_message_id: str


class PlannerStartAction(TypedDict):
    """Opening an empty planner."""

    type: Literal["planner_start"]


# What a user message the app sent on the user's behalf was
MessageAction = (
    VerifyClaimAction
    | DeepResearchAction
    | ContinueAction
    | QuickActionAction
    | ArtifactAction
    | QuizAnswersAction
    | PlannerStartAction
)


class MessageDelivery(TypedDict):
    """An assistant turn a scheduled item delivered into its chat."""

    kind: Literal["reminder", "check_in", "watcher", "recurring"]
    label: str  # e.g. "Check-in · Fri 18:00"


NoteAction = Literal["opened", "created", "updated", "deleted"]


class NoteShown(TypedDict):
    """A topic note a reply's turn opened or changed."""

    id: str
    title: str
    action: NoteAction


class ArtifactShown(TypedDict):
    """One artifact version shown under a reply."""

    id: str
    version: int
    title: str


@dataclass
class User:
    """A user account with authentication and integration settings."""

    id: str
    email: str
    name: str
    picture: str | None
    created_at: datetime
    custom_instructions: str | None = None
    todoist_access_token: str | None = None
    todoist_connected_at: datetime | None = None
    google_calendar_access_token: str | None = None
    google_calendar_refresh_token: str | None = None
    google_calendar_token_expires_at: datetime | None = None
    google_calendar_connected_at: datetime | None = None
    google_calendar_email: str | None = None
    google_calendar_selected_ids: list[str] | None = None
    planner_last_reset_at: datetime | None = None
    whatsapp_phone: str | None = None
    garmin_token: str | None = None
    garmin_connected_at: datetime | None = None
    rouvy_email: str | None = None
    rouvy_password: str | None = None
    rouvy_session: str | None = None
    rouvy_connected_at: datetime | None = None
    daily_briefing_job_id: str | None = None
    # Primary response language (English name, e.g. "Czech"); None = auto
    preferred_language: str | None = None


@dataclass
class Conversation:
    """A chat conversation belonging to a user."""

    id: str
    user_id: str
    title: str
    model: str
    created_at: datetime
    updated_at: datetime
    is_planning: bool = False
    last_reset: datetime | None = None  # For planner conversations
    is_agent: bool = False  # Whether this is an autonomous agent's conversation
    job_id: str | None = None  # an agent chat's standing job (scheduled_items id)
    archived: bool = False  # Whether conversation is archived (hidden from main list)
    pinned: bool = False  # Pinned to the top of the sidebar
    is_sports: bool = False  # Whether this is a sports training conversation
    sports_program: str | None = None  # Program ID (e.g., "pushups")
    is_language: bool = False  # Whether this is a language learning conversation
    language_program: str | None = None  # Program ID (e.g., "spanish")
    is_whats_new: bool = False  # the read-only What's new chat (announcements)
    # No memory read/write and no integration tools. Persisted so the setting
    # survives a page reload instead of silently reverting to off.
    # A standing chat's own settings (agents): its name, standing instructions
    # (None with a standing_type = the stock prompt from code) and type
    standing_name: str | None = None
    standing_instructions: str | None = None
    standing_type: str | None = None
    anonymous_mode: bool = False
    # Set while the conversation is in the trash (NULL = live)
    deleted_at: datetime | None = None
    # Message count as of the last time any of the user's devices showed it
    # (unread = message_count - read_message_count, shared across devices)
    read_message_count: int = 0
    # The project the chat is filed under (None: the main list)
    project_id: str | None = None


@dataclass
class Message:
    """A single message in a conversation."""

    id: str
    conversation_id: str
    role: MessageRole
    content: str  # Plain text message
    created_at: datetime
    files: list[StoredFile] = field(default_factory=list)  # File attachments
    sources: list[dict[str, str]] | None = None  # Web sources for assistant messages
    generated_images: list[dict[str, str]] | None = None  # Generated image metadata
    language: str | None = None  # ISO 639-1 language code (e.g., "en", "cs") for TTS
    # Per-call digests of the turn's non-web tool outputs ({tool, args, result}),
    # rendered into MSG_CONTEXT so later turns can recall them
    tool_outputs: list[dict[str, str]] | None = None
    # Why the reply ended early: "user" = the user pressed Stop (None otherwise)
    stop_reason: str | None = None
    # Grounding-check claims and the footer summary; None when never checked
    annotations: list[ClaimAnnotation] | None = None
    grounding: GroundingSummary | None = None
    # Deep research: {"offer": {...}} or {"run": {...}} (src/agent/deep_research/)
    research: dict[str, Any] | None = None
    # A user message the app sent on the user's behalf
    # (docs/features/deep-research-data.md "Action messages")
    action: MessageAction | None = None
    # Artifact versions shown under the reply
    artifacts: list[ArtifactShown] | None = None
    # Topic notes the turn opened or changed (src/agent/note_uses.py)
    topic_notes: list[NoteShown] | None = None
    # Delivered by a scheduled item (check-in, watcher, recurring)
    delivery: MessageDelivery | None = None
    # What the background memory review saved after this reply
    memory_note: str | None = None
    # The model that wrote the reply when the turn's own model was down
    # (src/agent/chat_node.py fallback); None when it answered itself
    model_fallback: str | None = None


@dataclass
class Artifact:
    """Agent-made HTML/JS shown inline under a reply (docs/features/artifacts.md)."""

    id: str
    conversation_id: str
    user_id: str
    title: str
    latest_version: int
    # Saved by the artifact through the bridge (mp.state; any JSON value);
    # shared by all versions
    state: Any
    created_at: datetime
    updated_at: datetime


@dataclass
class ArtifactVersion:
    """One version of an artifact's HTML."""

    artifact_id: str
    version: int
    html: str
    # The reply that made this version (None until the turn is saved)
    created_by_message_id: str | None
    created_at: datetime


@dataclass
class Memory:
    """A user memory entry for context retention."""

    id: str
    user_id: str
    content: str
    category: str | None
    created_at: datetime
    updated_at: datetime
    # Protected memories are exempt from LLM and defrag deletion (identity
    # facts, family, allergies). Only the user can remove them.
    protected: bool = False
    # Conversation the memory was learned in, for "why do you know this?".
    source_conversation_id: str | None = None
    # Set when soft-deleted; the row is purged after the retention window.
    deleted_at: datetime | None = None
    # A short version for the per-turn context (None: short, new, or just
    # edited - the full text is shown; src/agent/memory_summaries.py)
    summary: str | None = None
    # Last local day the memory holds ("until Friday"); the nightly sweep
    # soft-deletes it after that, and it leaves the model's context at once
    valid_until: date | None = None
    # The text before the last content change (any writer), for undo
    previous_content: str | None = None
    # Set for a project memory (user_id is then its author); None = personal
    project_id: str | None = None

    def expired(self, today: date) -> bool:
        """Past its last day: the nightly sweep deletes it (protected ones stay)."""
        return self.valid_until is not None and self.valid_until < today and not self.protected


@dataclass
class Document:
    """A saved document: a file the agent keeps on purpose, with what it holds
    (summary) and when it matters (use_for). Bytes: doc/<id> in the blob store."""

    id: str
    user_id: str
    title: str
    summary: str
    use_for: str
    filename: str
    mime_type: str
    size_bytes: int
    created_at: datetime
    updated_at: datetime
    # Last local day the document holds; it leaves the chat context the day
    # after and the nightly sweep soft-deletes it
    valid_until: date | None = None
    source_conversation_id: str | None = None
    source_message_id: str | None = None
    deleted_at: datetime | None = None
    last_opened_at: datetime | None = None
    # Set for a project document (user_id is then its author); None = personal
    project_id: str | None = None

    def expired(self, today: date) -> bool:
        """Past its last day."""
        return self.valid_until is not None and self.valid_until < today


@dataclass
class NoteDecision:
    """A dated decision of a topic note: what, why, and what would change it."""

    id: str
    decided_on: date
    text: str
    why: str
    revisit: str


@dataclass
class Note:
    """A topic note: where a lasting topic stands, and its decisions, oldest first."""

    id: str
    user_id: str
    title: str
    body: str
    links: list[str]
    decisions: list[NoteDecision]
    created_at: datetime
    updated_at: datetime
    # The text before the last change (any writer)
    previous_body: str | None = None
    source_conversation_id: str | None = None
    deleted_at: datetime | None = None
    last_opened_at: datetime | None = None


@dataclass
class Project:
    """A folder of chats with its own instructions, memory and documents.
    Members share those; each member's chats stay their own."""

    id: str
    owner_id: str
    name: str
    instructions: str
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None = None
    member_ids: list[str] = field(default_factory=list)

    @property
    def shared(self) -> bool:
        """More members than the owner: family members read its memory."""
        return len(self.member_ids) > 1


@dataclass(frozen=True)
class Person:
    """A user as others see them: who a project can be shared with."""

    id: str
    name: str
    picture: str | None = None


@dataclass
class ProjectSummary:
    """A project as one user's sidebar shows it: counts are of their own chats."""

    project: Project
    member_names: list[str]
    chat_count: int
    unread_count: int


@dataclass
class ConversationFact:
    """A fact settled in one conversation, owned by the reply that last set it."""

    key: str
    text: str
    message_id: str
    updated_at: datetime


@dataclass
class MessagePagination:
    """Pagination info for messages.

    Contains cursors for navigating in both directions (older and newer messages).
    """

    older_cursor: str | None  # Cursor to fetch older messages
    newer_cursor: str | None  # Cursor to fetch newer messages
    has_older: bool  # True if there are older messages
    has_newer: bool  # True if there are newer messages
    total_count: int  # Total message count in conversation


@dataclass
class SearchResult:
    """A single search result from full-text search.

    Can be either a conversation title match or a message content match.
    """

    conversation_id: str
    conversation_title: str
    message_id: str | None  # None if match is on conversation title
    message_content: str | None  # Snippet with highlight markers
    match_type: str  # "conversation", "message" or "artifact" (a title it built)
    rank: float  # BM25 relevance score (lower is better)
    created_at: datetime | None  # Message timestamp (None for title matches)
    match_mode: str = "all"  # "all": every word matched; "any": the any-word fallback
    project_name: str | None = None  # The project the chat is filed under


@dataclass
class RecentConversation:
    """A conversation active in a date range (the past-chat listing)."""

    conversation_id: str
    title: str | None
    last_message_at: datetime
    first_user_message: str


# ============ Job Dataclasses ============


ProposalState = Literal[
    "pending", "applying", "approved", "declined", "expired", "superseded", "failed"
]


class ProposalOption(TypedDict):
    """One choice on a proposal card: its label, a line about it, and exactly
    what choosing it applies (kept server-side)."""

    label: str
    description: str
    payload: dict[str, object]


@dataclass
class Proposal:
    """Something awaiting the user's yes, shown as a card under its reply
    (docs/features/proposals.md)."""

    id: str
    user_id: str
    conversation_id: str
    message_id: str | None  # the reply that shows it (set when the reply is saved)
    request_id: str  # the turn that filed it
    kind: str
    summary: str
    details: dict[str, object]
    options: list[ProposalOption]
    state: ProposalState
    chosen: int | None
    result: str | None  # what applying did, or why it failed
    resolved_by: str | None  # "button" | "typed" | "system"
    reported: bool  # the agent has been told the outcome
    created_at: datetime
    resolved_at: datetime | None
    # "chat": the user is here; "run": an unattended run paused on it
    origin: Literal["chat", "run"] = "chat"
    job_id: str | None = None  # the run's job (origin "run")
    execution_id: str | None = None  # the paused run
    expires_at: datetime | None = None  # runs wait AGENT_APPROVAL_TTL_HOURS
    consumed: bool = False  # an approved run call that already ran


@dataclass
class JobRun:
    """One run of a job (a standing job or a watcher / recurring item)."""

    id: str
    item_id: str
    status: str  # "running", "completed", "failed", "waiting_approval"
    trigger_type: str  # "scheduled", "manual", "agent" (another job), "approval"
    triggered_by_job_id: str | None  # the job that started this one
    started_at: datetime
    completed_at: datetime | None
    error_message: str | None
    cost_usd: float | None = None  # read with the job list (recent_runs); None: not recorded


@dataclass
class PushSubscription:
    """A Web Push subscription for one of a user's devices/browsers."""

    id: str
    user_id: str
    endpoint: str
    p256dh: str
    auth: str
    user_agent: str | None
    created_at: datetime
    last_used_at: datetime | None


ItemKind = Literal["reminder", "check_in", "watcher", "recurring"]
ItemStatus = Literal["active", "paused", "running"]


@dataclass
class ScheduledItem:
    """A lightweight item set from chat (docs/features/agents.md): a reminder,
    a check-in, a watcher or a recurring check. It lives with its chat - runs
    and shows only while the chat is live, and is deleted with it."""

    id: str
    user_id: str
    conversation_id: str
    kind: ItemKind
    text: str  # reminder text / check-in question / what to check or do
    end_condition: str | None  # watcher: when to stop
    schedule: str | None  # recurring: cron in the household timezone
    interval_hours: int | None  # watcher: hours between checks
    next_run_at: datetime
    expires_at: datetime | None
    status: ItemStatus
    last_result: str | None  # watcher: the last report, for "what changed"
    quiet_runs: int
    failures: int
    created_at: datetime
    claimed_at: datetime | None = None
    # Standing jobs (an agent's schedule) carry grants; light items leave
    # them None. Grants are tool names, or ["*"] for all tools
    grants: list[str] | None = None
    model: str | None = None
    budget_usd: float | None = None  # daily, the job's own runs only
    fresh_context: bool = True
    timezone: str | None = None  # the cron's zone; None = APP_TIMEZONE
    paused_reason: str | None = None  # "failures", "disabled"
    # A run's continuation after its cards were answered: the outcome the
    # scheduler's next pass runs it with (src/agent/run_approvals.py)
    resume_message: str | None = None
    resume_requested_at: datetime | None = None

    @property
    def standing(self) -> bool:
        return self.grants is not None


_NEVER_YEAR = 9999  # NEVER_RUN_AT's year: a job run only on demand


@dataclass
class StandingChat:
    """An agent: its chat's standing settings and its standing job (same id)."""

    job: ScheduledItem
    name: str
    instructions: str | None  # None on a built-in (stock prompt from code)
    description: str | None
    standing_type: str | None  # built-in marker ("daily_briefing", ...)
    updated_at: datetime
    last_run_at: datetime | None = None

    @property
    def id(self) -> str:
        return self.job.id

    @property
    def user_id(self) -> str:
        return self.job.user_id

    @property
    def conversation_id(self) -> str:
        return self.job.conversation_id

    @property
    def enabled(self) -> bool:
        return self.job.paused_reason != "disabled"

    @property
    def grants(self) -> list[str]:
        return self.job.grants or []

    @property
    def schedule(self) -> str | None:
        return self.job.schedule

    @property
    def timezone(self) -> str:
        return self.job.timezone or "UTC"

    @property
    def model(self) -> str | None:
        return self.job.model

    @property
    def fresh_context(self) -> bool:
        return self.job.fresh_context

    @property
    def budget_usd(self) -> float | None:
        return self.job.budget_usd

    @property
    def next_run_at(self) -> datetime | None:
        """The next scheduled run; None when paused or run only on demand."""
        if not self.enabled or self.job.next_run_at.year == _NEVER_YEAR:
            return None
        return self.job.next_run_at


FeedbackReason = Literal["wrong", "not_asked", "too_long", "other"]


@dataclass(frozen=True)
class MessageFeedback:
    """A person's thumbs-down on a reply (message_feedback, migration 0110)."""

    message_id: str
    user_id: str
    conversation_id: str
    reason: FeedbackReason
    note: str | None
    # The reply's answering model, copied from message_costs when rated
    model: str | None
    # An unattended job run wrote the reply (message_costs.job_id set)
    job_run: bool
    created_at: datetime
    updated_at: datetime
