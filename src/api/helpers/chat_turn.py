"""Turn setup shared by the batch and streaming chat endpoints.

Both endpoints validate the request, save the user message, build history and
set up per-turn agent context the same way. They used to carry separate copies
that drifted: batch mode built interactive-agent goals without
resolve_agent_system_prompt(), never cleared the request contextvars when the
turn raised, and the streaming producer thread re-set a hand-picked subset of
them.

- prepare_turn(): request validation + user message persistence + history.
- build_turn_context(): program/agent context and compacted history, as a
  TurnContext whose apply()/clear() own every per-turn contextvar. Contextvars
  don't cross threads, so the streaming producer calls apply() again.
"""

from __future__ import annotations

import base64
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, replace
from typing import Any, cast

from src.agent import freshness
from src.agent.agent import ChatAgent, planner_dashboard_context
from src.agent.conversation_compaction import build_compacted_history
from src.agent.deep_research.offer import PlanError
from src.agent.deep_research.plan import (
    DeepResearchPlan,
    OfferConflictError,
    OfferNotFoundError,
    start_plan,
    typed_start_plan,
)
from src.agent.filtered_messages import hide_filtered
from src.agent.gemini_files import attach_gemini_file_uris
from src.agent.guidance import with_guidance
from src.agent.history import enrich_history
from src.agent.interjection import clear_interjection
from src.agent.message_content import annotate_history_file_ids, attachment_count
from src.agent.note_hint import start_note_hint
from src.agent.note_uses import chat_note_ids, notes_reminder
from src.agent.project_context import ProjectContext, load_project_context
from src.agent.proposals import answers_only_runs, start_turn
from src.agent.standing import StandingContext
from src.agent.standing_context import load_standing_context
from src.agent.tool_results import set_current_request_id
from src.agent.tools import (
    set_conversation_context,
    set_current_message_files,
    set_location_context,
    set_standing_namespace,
)
from src.agent.turn_usage import UNKNOWN_MODEL, TokenTotals, collecting_model_usage
from src.api.errors import raise_conflict_error, raise_not_found_error, raise_validation_error
from src.api.helpers.conversation_facts import load_turn_facts
from src.api.helpers.lost_actions import pop_lost_actions_note
from src.api.helpers.turn_steering import discard_dead_placeholders, running_turn_id
from src.api.schemas.chat import ChatRequest, DeepResearchStart
from src.api.utils import is_empty_placeholder
from src.auth.google_calendar import get_valid_calendar_access_token
from src.config import Config
from src.db.blob_store import get_blob_store
from src.db.models import (
    Conversation,
    ConversationFact,
    Message,
    Proposal,
    User,
    db,
    make_blob_key,
)
from src.db.models.dataclasses import MessageAction
from src.enums import MessageRole
from src.services.background_thumbnails import (
    mark_files_for_thumbnail_generation,
    queue_pending_thumbnails,
)
from src.services.model_provider import resolve_slot
from src.services.planner.dashboard import build_planner_dashboard
from src.services.side_costs import record_side_tokens
from src.utils.files import UploadedFile, validate_files
from src.utils.logging import get_logger, log_payload_snippet
from src.utils.model_access import turn_slot
from src.utils.model_roles import Slot

logger = get_logger(__name__)


@dataclass
class PreparedTurn:
    """A validated chat request whose user message is saved."""

    conv: Conversation
    user_msg: Message
    message_text: str
    files: list[UploadedFile]
    history: list[dict[str, Any]]
    force_tools: list[str] | None
    anonymous_mode: bool
    client_location: dict[str, Any] | None
    deep_research: DeepResearchPlan | None = None
    # What the conversation's lost turn already did (lost_actions.py)
    lost_actions_note: str | None = None
    # What happened to the conversation's proposal cards (src/agent/proposals.py)
    proposal_note: str | None = None
    # The cards this message answered; only run cards = an answer-only turn
    answered_proposals: list[Proposal] = field(default_factory=list)
    # The notes the reply this regenerate replaced had used: their changes stay
    replaced_note_ids: list[str] = field(default_factory=list)
    # The turn's empty reply, saved as the turn starts (None: it could not be)
    reply_id: str | None = None

    @property
    def answer_only(self) -> bool:
        """The message only answered run cards: no agent turn (the run reports)."""
        return answers_only_runs(self.answered_proposals)


def prepare_turn(
    user: User, data: ChatRequest, conv_id: str, *, streaming: bool = True
) -> PreparedTurn:
    """Validate a chat request, save the user message, build enriched history.

    A typed yes to a deep-research card makes this (streamed) turn the run.

    A re-run (regenerate) inserts no new user message: the existing
    message it anchors on stands in for it in responses and stream events.
    """
    conv = _get_chat_conversation(user, conv_id)
    message_text = data.message.strip()
    # OR the persisted flag with the request flag: a conversation marked
    # anonymous stays anonymous even if a stale client omits the flag, and a
    # brand-new conversation can be anonymous before the toggle is persisted.
    anonymous_mode = conv.anonymous_mode or data.anonymous_mode
    if data.anonymous_mode and not conv.anonymous_mode:
        db.set_conversation_anonymous_mode(conv_id, user.id, True)
    uploads: list[UploadedFile] = [
        {"name": f.name, "type": f.type, "data": f.data} for f in data.files
    ]
    files = _validate_files(user, conv_id, uploads)
    log_payload_snippet(
        logger,
        {
            "message_length": len(message_text),
            "file_count": len(files),
            "force_tools": data.force_tools,
            "anonymous_mode": anonymous_mode,
        },
    )

    # Validated (and the offer marked started) before the user message is
    # saved: an unrunnable plan must leave nothing behind. A retry of a start
    # that already landed is a duplicate (409) before it is a decided offer
    plan = None
    if data.deep_research:
        _dedupe_client_message_id(conv_id, data.client_message_id)
        plan = _start_deep_research(conv_id, user.id, data.deep_research)

    # A worker killed mid-turn left its empty reply: out of the history, and
    # out of the regenerate's way
    discard_dead_placeholders(conv_id, user.id)
    replaced_note_ids: list[str] = []
    if data.rerun_mode:
        if data.replaces_message_id:
            replaced_note_ids = _replace_last_reply(conv_id, user.id, data.replaces_message_id)
        message_text, history_messages, user_msg = _resolve_rerun(conv_id)
        files = _stored_turn_files(user_msg)
    else:
        user_msg = _save_user_message(
            conv_id, message_text, files, data.client_message_id, _action(data, plan)
        )
        history_messages = db.get_messages(conv_id)[:-1]  # Exclude the just-added message

    # A stale interjection from a previous turn must never steer this one
    clear_interjection(user.id, conv_id)
    # What a dead or failed turn already did (its reply is gone): told to
    # this turn, so a retry does not repeat a write. Taken only once the turn
    # is accepted - a refused rerun leaves it for the next one
    lost_actions_note = pop_lost_actions_note(user.id, conv_id)
    proposal_note, answered = _proposal_note(conv_id, data, message_text, user_msg, streaming)
    if plan is None and (plan := typed_start_plan(answered)) is not None:
        # The typed yes is the run's start: it links to its report like Start's row
        user_msg = _record_action(user_msg, _action(data, plan))

    # File DATA is left out of history (only metadata: name, type, message_id,
    # file_index) so large base64 isn't re-sent; tools fetch it on demand.
    return PreparedTurn(
        conv=conv,
        user_msg=user_msg,
        message_text=message_text,
        files=files,
        # A message the provider's filter blocked would block every later turn
        history=enrich_history(hide_filtered(user.id, conv_id, history_messages)),
        force_tools=data.force_tools,
        anonymous_mode=anonymous_mode,
        client_location=data.client_location.model_dump() if data.client_location else None,
        deep_research=plan,
        lost_actions_note=lost_actions_note,
        proposal_note=proposal_note,
        answered_proposals=answered,
        replaced_note_ids=replaced_note_ids,
    )


def _start_deep_research(conv_id: str, user_id: str, start: DeepResearchStart) -> DeepResearchPlan:
    """The run's plan, or the matching API error."""
    # Offers made before the switch was turned off are still on screen
    if not Config.DEEP_RESEARCH_ENABLED:
        raise_validation_error("Deep research is turned off", field="deep_research")
    try:
        return start_plan(conv_id, user_id, start.proposal_id, start.sub_questions, start.context)
    except PlanError as e:
        raise_validation_error(str(e), field="deep_research")
    except OfferNotFoundError:
        raise_not_found_error("Research offer")
    except OfferConflictError as e:
        # Not 409: the client reads 409 as "this message already landed"
        raise_validation_error(str(e), field="deep_research")


def _proposal_note(
    conv_id: str, data: ChatRequest, message_text: str, user_msg: Message, streaming: bool
) -> tuple[str | None, list[Proposal]]:
    """Answer the latest reply's cards from this message, before the agent
    runs, and what the agent should hear about them.

    Only the user's own typing answers: an app-sent message (an artifact's
    or a card's button) is no answer, so it only expires them. A rerun
    answers nothing and hears again what its user message answered. Continue
    finishes the reply that carries the cards: they stay open.
    """
    if data.rerun_mode:
        return start_turn(conv_id, None, since=user_msg.created_at)
    if data.action and data.action.type == "continue":
        return start_turn(conv_id, None)
    # A send that isn't steering (attachments) can arrive while a turn runs:
    # the cards that turn filed are not shown yet and must not expire
    running = running_turn_id(conv_id) is not None
    text = "" if data.app_sent else message_text
    return start_turn(conv_id, text, turn_running=running, streaming=streaming)


def refuse_if_read_only(conv: Conversation) -> None:
    """The What's new chat takes no turns, interjections or edits."""
    if conv.is_whats_new:
        raise_validation_error("The What's new chat is read-only.")


def _get_chat_conversation(user: User, conv_id: str) -> Conversation:
    conv = db.get_conversation(conv_id, user.id)
    if not conv:
        logger.warning(
            "Conversation not found for chat",
            extra={"user_id": user.id, "conversation_id": conv_id},
        )
        raise_not_found_error("Conversation")
    refuse_if_read_only(conv)

    return conv


def _validate_files(user: User, conv_id: str, files: list[UploadedFile]) -> list[UploadedFile]:
    """Content validation (base64 decoding, size); Pydantic checked structure."""
    if not files:
        return files
    is_valid, error = validate_files(files)
    if not is_valid:
        logger.warning(
            "File validation failed",
            extra={
                "user_id": user.id,
                "conversation_id": conv_id,
                "error": error,
                "file_count": len(files),
            },
        )
        raise_validation_error(error or "File validation failed", field="files")
    return mark_files_for_thumbnail_generation(files)


def _dedupe_client_message_id(conv_id: str, client_message_id: str | None) -> None:
    """Make sends idempotent: reject a retry whose original POST already landed.

    409 tells the client the message exists (reconcile, don't re-send); a hit in
    another conversation means an ID collision and is a plain validation error.
    """
    if not client_message_id:
        return
    existing = db.get_message_by_id(client_message_id)
    if existing is None:
        return
    if existing.conversation_id == conv_id:
        raise_conflict_error("Message already received", details={"message_id": client_message_id})
    raise_validation_error("client_message_id is already in use", field="client_message_id")


def _action(data: ChatRequest, plan: DeepResearchPlan | None) -> MessageAction | None:
    """The user message's action: a started run's comes from its final plan."""
    if plan is not None:
        return {
            "type": "deep_research",
            "offer_message_id": plan.offer_message_id,
            "items": len(plan.sub_questions),
            "minutes": int(plan.estimate.get("minutes") or 0),
        }
    if data.action and data.action.type == "deep_research":
        # Only the server records a started run; a bare one would render a
        # "Deep research started" row for a run that never ran
        raise_validation_error("A deep_research action needs a deep_research start", field="action")
    if data.action is None:
        return None
    # The request models mirror the stored shapes field for field
    return cast("MessageAction", data.action.model_dump())


def _record_action(user_msg: Message, action: MessageAction | None) -> Message:
    """Store what a saved user message turned out to be (a typed research start)."""
    if action is None:
        return user_msg
    db.set_message_action(user_msg.id, action)
    return replace(user_msg, action=action)


def _save_user_message(
    conv_id: str,
    message_text: str,
    files: list[UploadedFile],
    client_message_id: str | None,
    action: MessageAction | None = None,
) -> Message:
    _dedupe_client_message_id(conv_id, client_message_id)
    user_msg = db.add_message(
        conv_id,
        MessageRole.USER,
        message_text,
        files=files if files else None,
        message_id=client_message_id,
        action=action,
    )
    if files:
        # Transient, like the Files API URIs below: lets the turn name each file by id
        annotate_history_file_ids(user_msg.id, files)
        queue_pending_thumbnails(user_msg.id, files)
        # Upload videos to the Gemini Files API and annotate files with URIs
        # (annotations are transient: the message was already saved without them)
        attach_gemini_file_uris(user_msg.id, files)
    return user_msg


def _replace_last_reply(conv_id: str, user_id: str, reply_id: str) -> list[str]:
    """Delete the reply a regenerate replaces, now that its turn has started;
    the topic notes it had used.

    The client used to delete it first, then send the re-run: a re-run lost
    on the way (a network drop before the first event) left the chat ending
    on the question, with no reply and nothing offering a retry after a
    reload. Only the conversation's last message, an assistant reply, may go;
    one already gone (a retry whose first attempt got this far) is fine.
    """
    if running_turn_id(conv_id) is not None:
        raise_conflict_error("Please wait for the current response to finish.")
    target = db.get_message_by_id(reply_id)
    if target is None or target.conversation_id != conv_id:
        return []
    existing = db.get_last_messages(conv_id, 2)
    last = existing[-1]
    # Checked before anything is deleted: the re-run must then find the chat
    # ending on the question it answers (two replies in a row - a continue from
    # before Dec 16 2026 - would leave the first one last, and _resolve_rerun
    # refuse after the delete)
    answers_a_question = len(existing) >= 2 and existing[-2].role == MessageRole.USER
    if (
        last.id != reply_id
        or last.role != MessageRole.ASSISTANT
        or is_empty_placeholder(last)
        or not answers_a_question
    ):
        raise_validation_error("Regenerate replaces only a reply to the last question")
    db.delete_message(reply_id, user_id)
    logger.info(
        "Regenerate replaced the reply",
        extra={"conversation_id": conv_id, "message_id": reply_id},
    )
    return [note["id"] for note in last.topic_notes or []]


def _resolve_rerun(conv_id: str) -> tuple[str, list[Message], Message]:
    """Inputs for a regenerate turn: no new user message is inserted.

    Returns (message_text, history_messages, anchor_msg). anchor_msg is the
    existing message that stands in for the "current user message" in
    response payloads/stream events.
    """
    existing = db.get_messages(conv_id)
    if not existing:
        raise_validation_error("Nothing to re-run in an empty conversation")
    last = existing[-1]
    if last.role != MessageRole.USER:
        raise_validation_error(
            "Regenerate requires the conversation to end with a user message "
            "(delete the assistant response first)"
        )
    return last.content, existing[:-1], last


def _stored_turn_files(message: Message) -> list[UploadedFile]:
    """A saved user message's attachments as a turn carries them, for a
    regenerate that answers it again (Nov 27 2026: a Retry sent no files, so
    the model said nothing was attached). A file whose bytes are gone (the
    retention sweep) is left out; the history still names it."""
    blob_store = get_blob_store()
    files: list[UploadedFile] = []
    for index, stored in enumerate(message.files):
        blob = blob_store.get(make_blob_key(message.id, index))
        data = base64.b64encode(blob[0]).decode("ascii") if blob else stored.get("data")
        if not data:
            logger.warning(
                "Regenerate: attachment bytes missing",
                extra={"message_id": message.id, "file_index": index},
            )
            continue
        file: UploadedFile = {
            "name": stored["name"],
            "type": stored["type"],
            "data": data,
            # Its stored index, as annotate_history_file_ids names a fresh upload
            "history_file_id": f"{message.id}:{index}",
        }
        if uri := stored.get("gemini_file_uri"):
            file["gemini_file_uri"] = uri
        files.append(file)
    return files


@contextmanager
def recording_lost_usage(model: str, user_id: str, delivered: Callable[[], bool]) -> Iterator[None]:
    """Count the turn's completed model calls; when the turn ends without
    delivering its usage (a crash or a timeout), record them as a `lost_turn`
    side cost per model that answered. Nov 27 2026: a 504 on the last call of
    a 13-tool turn left every billed call unrecorded."""
    totals = TokenTotals()
    try:
        with collecting_model_usage(totals):
            yield
    finally:
        if totals.any and not delivered():
            logger.warning(
                "Turn lost its usage; recorded as a side cost",
                extra={
                    "user_id": user_id,
                    "model": model,
                    "input_tokens": totals.input_tokens,
                    "output_tokens": totals.output_tokens,
                },
            )
            for name, used in totals.by_model.items():
                record_side_tokens(
                    "lost_turn",
                    model if name == UNKNOWN_MODEL else name,
                    (used.input_tokens, used.cached_tokens, used.output_tokens),
                    user_id,
                    cache_write_tokens=used.cache_write_tokens,
                )


@dataclass
class TurnContext:
    """Everything the agent needs for one turn, plus the contextvars tools read."""

    request_id: str
    conv_id: str
    user_id: str
    message_text: str
    user_name: str | None = None
    custom_instructions: str | None = None
    model: str = ""  # the model id the turn's slot resolved to (build_turn_context)
    conversation_title: str | None = None
    files: list[UploadedFile] = field(default_factory=list)
    history: list[dict[str, Any]] = field(default_factory=list)
    force_tools: list[str] | None = None
    anonymous_mode: bool = False
    client_location: dict[str, Any] | None = None
    is_planning: bool = False
    dashboard_data: dict[str, Any] | None = None
    # A standing chat (agent / sports / language): an ordinary turn plus its
    # standing instructions, data and kv namespace (standing_context.py)
    standing: StandingContext | None = None
    # The project the chat is filed under (project_context.py)
    project: ProjectContext | None = None
    # Set for a deep-research turn (the stream producer runs the pipeline)
    deep_research: DeepResearchPlan | None = None
    lost_actions_note: str | None = None
    proposal_note: str | None = None
    # The topic note a first message is about (note_hint.py), later the notes
    # the chat used (note_uses.py)
    note_hint: str | None = None
    # The cards this message answered (shown early, in user_message_saved)
    answered_proposals: list[Proposal] = field(default_factory=list)
    # None where the conversation keeps no facts list (conversation_facts.py)
    conversation_facts: list[ConversationFact] | None = None
    # The freshness gate, started when the turn was accepted (None: not started)
    freshness_gate: freshness.PendingGate | None = None

    @property
    def timeout_seconds(self) -> int:
        """How long this turn may run (a deep-research run outlasts a chat turn)."""
        return (
            Config.DEEP_RESEARCH_RUN_TIMEOUT_SECONDS
            if self.deep_research
            else Config.CHAT_TIMEOUT_SECONDS
        )

    def apply(self) -> None:
        """Set this turn's contextvars in the current thread."""
        set_current_request_id(self.request_id)
        set_current_message_files(self.files if self.files else None)
        set_conversation_context(self.conv_id, self.user_id)
        set_location_context(self.client_location)
        if self.dashboard_data is not None:
            # Initial dashboard for potential refresh_planner_dashboard calls
            planner_dashboard_context.set(self.dashboard_data)
        if self.standing is not None:
            set_standing_namespace(self.standing.kv_namespace)

    def clear(self) -> None:
        """Reset every contextvar apply() set (threads are reused across requests)."""
        set_current_request_id(None)
        set_current_message_files(None)
        set_conversation_context(None, None)
        set_location_context(None)
        if self.dashboard_data is not None:
            planner_dashboard_context.set(None)
        if self.standing is not None:
            set_standing_namespace(None)

    def create_agent(self, include_thoughts: bool = False) -> ChatAgent:
        return ChatAgent(
            model_name=self.model,
            include_thoughts=include_thoughts,
            anonymous_mode=self.anonymous_mode,
            is_planning=self.is_planning,
            standing=self.standing,
            user_id=self.user_id,
            project=self.project,
        )

    def _agent_text(self) -> str:
        """The user's text, plus guidance notes: what a lost attempt at it
        already did, and what happened to the conversation's proposal cards.

        Only the agent sees the notes: the saved message, the title and the
        rest of the turn use message_text.
        """
        return with_guidance(
            self.message_text, [self.lost_actions_note, self.proposal_note, self.note_hint]
        )

    def agent_call_kwargs(self) -> dict[str, Any]:
        """Arguments for ChatAgent.chat_batch / stream_chat_events."""
        return {
            "text": self._agent_text(),
            "files": self.files,
            "history": self.history,
            "force_tools": self.force_tools,
            "user_name": self.user_name,
            "user_id": self.user_id,
            "custom_instructions": self.custom_instructions,
            "is_planning": self.is_planning,
            "dashboard_data": self.dashboard_data,
            "conversation_title": self.conversation_title,
            "conversation_facts": self.conversation_facts,
            "freshness_gate": self.freshness_gate,
        }


def _turn_slot(user: User, conv: Conversation) -> Slot:
    """The slot this turn runs on. An admin-only slot the account may not use
    (a chat from before the gate) moves the chat to the default for good, so
    the picker shows what answered."""
    slot = turn_slot(user.email, conv.model)
    if slot != conv.model:
        db.update_conversation(conv.id, user.id, model=slot)
        logger.info(
            "Chat moved to another slot",
            extra={"user_id": user.id, "conversation_id": conv.id, "from": conv.model, "to": slot},
        )
        conv.model = slot
    return slot


def _start_freshness_gate(turn: PreparedTurn) -> freshness.PendingGate | None:
    """The turn's freshness gate, started now so it runs while the context is
    loaded, the history compacted and the prompt built (Nov 16 2026: in series
    it added a median 943 ms before every turn). None where the agent runs no
    gate: the planner and deep-research runs."""
    if turn.deep_research is not None or turn.conv.is_planning:
        return None
    text = with_guidance(turn.message_text, [turn.lost_actions_note, turn.proposal_note])
    previous = next(
        (str(m["content"]) for m in reversed(turn.history) if m.get("role") == "assistant"), ""
    )
    return freshness.start_gate(text, previous, attachment_count(turn.files))


def chat_notes_reminder(user_id: str, turn: PreparedTurn) -> str | None:
    """The line about the notes this chat used, where the agent may change them."""
    conv = turn.conv
    if turn.anonymous_mode or conv.is_planning or conv.is_sports or conv.is_language:
        return None
    return notes_reminder(user_id, [*chat_note_ids(turn.history), *turn.replaced_note_ids])


def build_turn_context(user: User, turn: PreparedTurn, request_id: str) -> TurnContext:
    """Load program/agent context and compact history for this turn."""
    gate = _start_freshness_gate(turn)
    conv = turn.conv
    hint = start_note_hint(user.id, conv, turn.message_text, turn.history, turn.anonymous_mode)
    # Resolved once: the agent and the turn's cost records agree on the model
    # even when the admin switches provider mid-turn
    model = resolve_slot(_turn_slot(user, conv))
    ctx = TurnContext(
        request_id=request_id,
        conv_id=conv.id,
        user_id=user.id,
        message_text=turn.message_text,
        user_name=user.name,
        custom_instructions=user.custom_instructions,
        model=model,
        conversation_title=conv.title,
        files=turn.files,
        history=turn.history,
        force_tools=turn.force_tools,
        anonymous_mode=turn.anonymous_mode,
        client_location=turn.client_location,
        deep_research=turn.deep_research,
        lost_actions_note=turn.lost_actions_note,
        proposal_note=turn.proposal_note,
        answered_proposals=turn.answered_proposals,
        conversation_facts=load_turn_facts(conv, turn.anonymous_mode),
        is_planning=conv.is_planning,
        standing=load_standing_context(conv, user),
        project=load_project_context(conv, user, turn.anonymous_mode),
        freshness_gate=gate,
    )
    if conv.is_planning:
        ctx.dashboard_data = _load_planner_dashboard(user)
    ctx.note_hint = hint.result() if hint else chat_notes_reminder(user.id, turn)
    # Every chat compacts its long history the same way (non-destructive)
    ctx.history = build_compacted_history(user.id, conv.id, ctx.history)
    return ctx


def _load_planner_dashboard(user: User) -> dict[str, Any]:
    # Refresh calendar token if needed (expires hourly)
    calendar_token = get_valid_calendar_access_token(user)
    dashboard = build_planner_dashboard(
        todoist_token=user.todoist_access_token,
        calendar_token=calendar_token,
        garmin_token=user.garmin_token,
        user_id=user.id,
        force_refresh=False,
        db=db,
    )
    return asdict(dashboard)
