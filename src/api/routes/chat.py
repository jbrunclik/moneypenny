"""Chat routes: Batch and streaming chat endpoints.

This module handles chat interactions with the AI agent, supporting both
batch (complete response) and streaming (SSE) modes.
"""

import json
import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import NoReturn

from apiflask import APIBlueprint
from flask import Response

from src.agent.agent import BatchResult
from src.agent.cancellation import (
    STOP_REASON_USER,
    TurnCancelled,
    request_finish_now,
    request_stop,
    request_stop_by_client_id,
)
from src.agent.filtered_messages import record_filtered
from src.agent.interjection import clear_interjection, pop_interjection
from src.agent.retry import is_content_filter_error, is_provider_overloaded
from src.api.errors import (
    raise_conflict_error,
    raise_content_filtered_error,
    raise_llm_error,
    raise_not_found_error,
    raise_provider_overloaded_error,
    raise_server_error,
    raise_validation_error,
)
from src.api.helpers.answer_only import answer_only_body, answer_only_stream
from src.api.helpers.chat_save import SaveResult, save_message_to_db
from src.api.helpers.chat_streaming import create_stream_generator
from src.api.helpers.chat_turn import (
    PreparedTurn,
    TurnContext,
    build_turn_context,
    prepare_turn,
    recording_lost_usage,
    refuse_if_read_only,
)
from src.api.helpers.stream_producer import end_batch_stop_watch, watch_batch_stop
from src.api.helpers.stream_resume import stream_resume_events
from src.api.helpers.turn_steering import (
    can_steer,
    defer_unanswered_steering,
    discard_unused_placeholder,
    mark_turn_in_flight,
    running_turn_id,
    steer_running_turn,
    wait_for_reply,
)
from src.api.rate_limiting import rate_limit_chat
from src.api.schemas.chat import (
    ChatBatchResponse,
    ChatRequest,
    FinishNowRequest,
    InterjectRequest,
    ResumeStreamQuery,
    StopChatRequest,
)
from src.api.schemas.common import StatusResponse
from src.api.utils import build_chat_response, streaming_message_id
from src.api.validation import validate_query, validate_request
from src.auth.jwt_auth import require_auth
from src.db.models import User, db
from src.enums import MessageRole
from src.utils.logging import get_logger
from src.utils.model_roles import shown_model

logger = get_logger(__name__)


api = APIBlueprint("chat", __name__, url_prefix="/api", tag="Chat")


# ============================================================================
# Chat Routes
# ============================================================================


@api.route("/conversations/<conv_id>/chat/batch", methods=["POST"])
@api.output(ChatBatchResponse)
@api.doc(responses=[400, 404, 429, 500])
@rate_limit_chat
@require_auth
@validate_request(ChatRequest)
def chat_batch(user: User, data: ChatRequest, conv_id: str) -> tuple[Mapping[str, object], int]:
    """Send a message and get a complete response (non-streaming).

    Accepts JSON body with:
    - message: str (optional if files present) - the text message
    - files: list[dict] (optional if message present) - array of {name, type, data} file objects
    - force_tools: list[str] (optional) - list of tool names to force (e.g. ["web_search"])
    """
    logger.info("Batch chat request", extra={"user_id": user.id, "conversation_id": conv_id})
    if data.deep_research:
        # A multi-minute run cannot live in one HTTP request; the stream has resume
        raise_validation_error("Deep research runs on the stream endpoint", field="deep_research")
    running = _steerable_running_turn(user, data, conv_id)
    if running is not None:
        return _steer_batch_send(user, data, conv_id, running)
    turn = prepare_turn(user, data, conv_id, streaming=False)
    if turn.answer_only:  # a typed answer to a run's card: the run is the reply
        return answer_only_body(turn), 200
    return _batch_response(turn, _run_batch_turn(user, conv_id, turn)), 200


@dataclass(frozen=True)
class _BatchTurn:
    """A finished batch turn: the saved reply and what the response reports."""

    saved: SaveResult
    stopped_early: bool
    model_fallback: str | None
    unanswered_steering_id: str | None


def _run_batch_turn(user: User, conv_id: str, turn: PreparedTurn) -> _BatchTurn:
    """Run the agent and save its reply.

    Raises the route's error responses; whatever happens, the turn's context,
    leftover steering and an unused empty placeholder are cleaned up.
    """
    ctx = build_turn_context(user, turn, request_id=str(uuid.uuid4()))
    ctx.apply()
    # After the history was read: the empty reply must not be part of it
    placeholder_id = mark_turn_in_flight(conv_id)
    saved = None
    turn_done = threading.Event()
    watch_batch_stop(user.id, conv_id, turn.user_msg.id, placeholder_id, ctx.request_id, turn_done)
    try:
        stop_reason = None
        try:
            raw_response, tool_results, usage_info, result_messages = _call_agent(ctx, user.id)
        except TurnCancelled:
            # Stopped before answering: the cut turn's spend went to lost usage
            raw_response, tool_results, usage_info, result_messages = "", [], {}, []
            stop_reason = STOP_REASON_USER
        logger.debug(
            "Chat agent completed",
            extra={
                "user_id": user.id,
                "conversation_id": conv_id,
                "response_length": len(raw_response),
                "tool_results_count": len(tool_results),
                "input_tokens": usage_info.get("input_tokens", 0),
                "output_tokens": usage_info.get("output_tokens", 0),
            },
        )
        saved = save_message_to_db(
            raw_response,
            result_messages,
            tool_results,
            usage_info,
            conv_id,
            user.id,
            turn.conv.model,
            turn.message_text,
            ctx.request_id,
            client_connected=True,
            assistant_message_id=placeholder_id,
            mode="batch",
            stop_reason=stop_reason,
        )
        # Steering sent while the answer wrote was never read: after the
        # reply, for the client's follow-up turn
        unanswered_steering_id = (
            defer_unanswered_steering(conv_id, saved.message_id, pop_interjection(user.id, conv_id))
            if saved
            else None
        )
    except TimeoutError:
        logger.exception(
            "Timeout in chat_batch",
            extra={"user_id": user.id, "conversation_id": conv_id},
        )
        raise_llm_error("Request timed out. The AI took too long to respond. Please try again.")
    except Exception as e:
        # Log the error but don't expose internal details to users
        logger.exception(
            "Error in chat_batch",
            extra={"user_id": user.id, "conversation_id": conv_id, "error": str(e)},
        )
        if is_content_filter_error(e):
            record_filtered(user.id, conv_id, turn.user_msg.id)
        raise_chat_error(e)
    finally:
        end_batch_stop_watch(user.id, conv_id, placeholder_id, ctx.request_id, turn_done)
        ctx.clear()
        # Steering that arrived after the last tool round was never popped
        clear_interjection(user.id, conv_id)
        if saved is None:
            discard_unused_placeholder(placeholder_id)
    if saved is None:
        raise_server_error("Failed to generate response. Please try again.")
    return _BatchTurn(
        saved=saved,
        stopped_early=bool(usage_info.get("stopped_by")),
        model_fallback=usage_info.get("model_fallback"),
        unanswered_steering_id=unanswered_steering_id,
    )


def _call_agent(ctx: TurnContext, user_id: str) -> BatchResult:
    """Run the batch agent; a usage the turn spent without returning is recorded."""
    returned = False
    with recording_lost_usage(ctx.model, user_id, delivered=lambda: returned):
        result = ctx.create_agent().chat_batch(**ctx.agent_call_kwargs())
        returned = True
    return result


def _batch_response(turn: PreparedTurn, done: _BatchTurn) -> dict[str, str]:
    """The batch endpoint's body for a saved reply."""
    saved = done.saved
    assistant_msg = db.get_message_by_id(saved.message_id)
    if assistant_msg is None:
        raise_server_error("Failed to generate response. Please try again.")

    response_data = build_chat_response(
        assistant_msg,
        assistant_msg.content,
        saved.all_generated_files,
        saved.sources,
        saved.generated_images_meta,
        conversation_title=saved.generated_title,
        user_message_id=turn.user_msg.id,
        language=saved.language,
        stopped_early=done.stopped_early,
    )
    if done.unanswered_steering_id:
        response_data["unanswered_steering_id"] = done.unanswered_steering_id
    if done.model_fallback:
        # The conversation's model was down; the other tier answered
        response_data["model_fallback"] = shown_model(done.model_fallback)
    return response_data


def _steerable_running_turn(user: User, data: ChatRequest, conv_id: str) -> str | None:
    """The live turn (another device's) this send should steer, if any.

    A retry of a send that already landed falls through to the normal
    path's duplicate check (409).
    """
    if not can_steer(data) or not db.get_conversation(conv_id, user.id):
        return None
    if data.client_message_id and db.get_message_by_id(data.client_message_id):
        return None
    return running_turn_id(conv_id)


def _steer_batch_send(
    user: User, data: ChatRequest, conv_id: str, running: str
) -> tuple[dict[str, str], int]:
    """Steer the live turn and answer with its reply once it lands."""
    steering = steer_running_turn(user.id, conv_id, data.message.strip(), data.client_message_id)
    reply = wait_for_reply(running)
    if reply is None:
        raise_llm_error("The reply in progress didn't finish. Please try again.")
    response_data = build_chat_response(
        reply,
        reply.content,
        reply.files or [],
        reply.sources or [],
        reply.generated_images or [],
        user_message_id=steering.id,
        language=reply.language,
    )
    return response_data, 200


def _steer_stream_send(user: User, data: ChatRequest, conv_id: str, running: str) -> Response:
    """Steer the live turn; the client then follows it like a remote stream."""
    steering = steer_running_turn(user.id, conv_id, data.message.strip(), data.client_message_id)
    events = [
        {"type": "user_message_saved", "user_message_id": steering.id},
        {
            "type": "interjected",
            "message_id": running,
            "message_count": db.count_messages(conv_id),
        },
    ]
    body = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
    return Response(body, mimetype="text/event-stream", headers={"Cache-Control": "no-cache"})


def raise_chat_error(error: Exception) -> NoReturn:
    """Map an agent failure to a user-facing error without internal details."""
    if is_content_filter_error(error):
        raise_content_filtered_error()
    if is_provider_overloaded(error):
        raise_provider_overloaded_error()
    error_str = str(error).lower()
    if "timeout" in error_str or "timed out" in error_str:
        raise_llm_error("Request timed out. Please try again.")
    if "rate limit" in error_str or "quota" in error_str:
        raise_llm_error("AI service is busy. Please try again in a moment.")
    raise_server_error("Failed to generate response. Please try again.")


@api.route("/conversations/<conv_id>/chat/stream", methods=["POST"])
@api.doc(
    summary="Stream chat response via SSE",
    description="""Send a message and stream the response via Server-Sent Events.

Returns text/event-stream with the following event types:
- `thinking`: LLM thinking text (if enabled) - `{"type": "thinking", "text": "..."}`
- `tool_start`: Tool starting - `{"type": "tool_start", "tool": "web_search", "detail": "..."}`
- `tool_end`: Tool completed - `{"type": "tool_end", "tool": "web_search"}`
- `token`: Content token - `{"type": "token", "text": "..."}`
- `artifact`: An artifact version is ready under the reply - `{"type": "artifact", "id": "...", "version": 1, "title": "..."}`
- `error`: Error occurred - `{"type": "error", "message": "...", "code": "...", "retryable": bool}`
- `done`: Stream complete with metadata - `{"type": "done", "id": "...", "created_at": "...", ...}`
- `interjected`: Another device's turn was running in this conversation: the (plain text)
  message was saved as steering for it and no turn of its own runs; follow that reply
  via the resume endpoint - `{"type": "interjected", "message_id": "...", "message_count": N}`

Uses SSE keepalive heartbeats (`: keepalive` comments) to prevent proxy timeouts.
""",
    responses=[429],
)
@rate_limit_chat
@require_auth
@validate_request(ChatRequest)
def chat_stream(
    user: User, data: ChatRequest, conv_id: str
) -> Response | tuple[dict[str, str], int]:
    """Send a message and stream the response via Server-Sent Events.

    Accepts JSON body with:
    - message: str (optional if files present) - the text message
    - files: list[dict] (optional if message present) - array of {name, type, data} file objects
    - force_tools: list[str] (optional) - list of tool names to force (e.g. ["web_search"])

    Uses SSE keepalive heartbeats to prevent proxy timeouts during long LLM thinking phases.
    Keepalives are sent as SSE comments (: keepalive) which clients ignore but proxies see as activity.
    """

    logger.info("Stream chat request", extra={"user_id": user.id, "conversation_id": conv_id})
    running = _steerable_running_turn(user, data, conv_id)
    if running is not None:
        return _steer_stream_send(user, data, conv_id, running)
    turn = prepare_turn(user, data, conv_id)
    if turn.answer_only:  # a typed answer to a run's card: the run is the reply
        return Response(
            answer_only_stream(turn),
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-cache"},
        )
    ctx = build_turn_context(user, turn, request_id=str(uuid.uuid4()))
    logger.debug(
        "Starting stream chat agent",
        extra={
            "user_id": user.id,
            "conversation_id": conv_id,
            "model": turn.conv.model,
            "history_length": len(ctx.history),
            "force_tools": turn.force_tools,
        },
    )
    generator = create_stream_generator(user=user, turn=turn, ctx=ctx)

    return Response(
        generator,
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",  # Disable nginx buffering
        },
    )


@api.route("/conversations/<conv_id>/chat/interject", methods=["POST"])
@api.output(StatusResponse)
@api.doc(
    summary="Steer a turn that is currently generating",
    description=(
        "Mid-run steering: stores guidance that the agent picks up between "
        "tool rounds of the in-flight turn (cross-worker via kv_store). The "
        "text is also persisted as a regular user message so future turns "
        "see it in history. Best-effort: if the turn finishes before the "
        "next tool round, the guidance still lands in history."
    ),
    responses=[400, 401, 404],
)
@rate_limit_chat
@require_auth
@validate_request(InterjectRequest)
def chat_interject(user: User, data: InterjectRequest, conv_id: str) -> dict[str, str]:
    """Inject user guidance into a running multi-round turn."""
    conv = db.get_conversation(conv_id, user.id)
    if not conv:
        raise_not_found_error("Conversation")
    refuse_if_read_only(conv)

    text = data.message.strip()
    # A retry of the same client id is a no-op
    existing = db.get_message_by_id(data.client_message_id) if data.client_message_id else None
    if existing is not None:
        if existing.conversation_id != conv_id:
            raise_not_found_error("Conversation")
        return {"status": "interjected"}
    # The turn's reply is there but its turn is dead (worker gone, journal
    # stalled): steered, the text would never be answered - the client sends
    # it as a new message instead (Nov 14 2026). No reply yet is a turn
    # still starting, steered as before.
    if streaming_message_id(conv_id) is not None and running_turn_id(conv_id) is None:
        raise_conflict_error(
            "The reply in progress stopped - send your message again.",
            {"reason": "turn_not_running"},
        )
    steer_running_turn(user.id, conv_id, text, data.client_message_id)
    return {"status": "interjected"}


@api.route("/conversations/<conv_id>/chat/stop", methods=["POST"])
@api.output(StatusResponse)
@api.doc(
    summary="Stop the running chat turn",
    description=(
        "Ask the in-flight turn of this conversation to stop at its next "
        "checkpoint (cross-worker via kv_store). message_id names the turn "
        "(its assistant message id from user_message_saved). The stream then ends with a "
        "done event carrying stop_reason 'user' and the partial reply saved. "
        "Harmless when no turn is running."
    ),
    responses=[401, 404],
)
@rate_limit_chat
@require_auth
@validate_request(StopChatRequest)
def chat_stop(user: User, data: StopChatRequest, conv_id: str) -> dict[str, str]:
    """Request that the running turn stops."""
    conv = db.get_conversation(conv_id, user.id)
    if not conv:
        raise_not_found_error("Conversation")
    if data.message_id is not None:
        request_stop(user.id, conv_id, data.message_id)
    else:
        _stop_by_client_id(user.id, conv_id, str(data.client_message_id))
    logger.info(
        "Stop requested",
        extra={
            "user_id": user.id,
            "conversation_id": conv_id,
            "message_id": data.message_id,
            "by_client_id": data.message_id is None,
        },
    )
    return {"status": "stopping"}


def _stop_by_client_id(user_id: str, conv_id: str, client_message_id: str) -> None:
    """Stop the turn answering the client's message: running already (its
    first event had not reached the client), or adopted when it starts."""
    request_stop_by_client_id(user_id, conv_id, client_message_id)
    running = running_turn_id(conv_id)
    if running is not None and _answers(conv_id, running, client_message_id):
        request_stop(user_id, conv_id, running)


def _answers(conv_id: str, reply_id: str, user_message_id: str) -> bool:
    """Whether the reply answers that message: it is the last user message
    before the reply (a stale or other message's Stop must not stop it)."""
    messages = db.get_messages(conv_id)
    index = next((i for i, m in enumerate(messages) if m.id == reply_id), None)
    if index is None:
        return False
    before = [m for m in messages[:index] if m.role == MessageRole.USER]
    return bool(before) and before[-1].id == user_message_id


@api.route("/conversations/<conv_id>/chat/finish-now", methods=["POST"])
@api.output(StatusResponse)
@api.doc(
    summary="Finish a deep-research run now",
    description=(
        "Cut the remaining research of the running deep-research turn and write "
        "the report from what was gathered (cross-worker via kv_store). message_id "
        "names the turn (its assistant message id)."
    ),
    responses=[401, 404],
)
@rate_limit_chat
@require_auth
@validate_request(FinishNowRequest)
def chat_finish_now(user: User, data: FinishNowRequest, conv_id: str) -> dict[str, str]:
    """Request that a running deep-research turn writes its report now."""
    if not db.get_conversation(conv_id, user.id):
        raise_not_found_error("Conversation")
    request_finish_now(user.id, conv_id, data.message_id)
    logger.info(
        "Deep research finish-now requested",
        extra={"user_id": user.id, "conversation_id": conv_id, "message_id": data.message_id},
    )
    return {"status": "finishing"}


@api.route("/conversations/<conv_id>/chat/stream/<message_id>/resume", methods=["GET"])
@api.doc(
    summary="Resume an interrupted chat stream",
    description="""Resume a chat stream from the event journal after a connection loss.

Pass `after_seq` (the `seq` of the last SSE event the client rendered; 0 for
none). The server replays journaled events with a higher seq, continues live
while generation is still running, and finishes with a `done` event built
from the saved message. Emits `{"type": "error", "code": "RESUME_FAILED"}`
when the turn failed and nothing was saved.
""",
    responses=[404],
)
@rate_limit_chat
@require_auth
@validate_query(ResumeStreamQuery)
def chat_stream_resume(
    user: User, query: ResumeStreamQuery, conv_id: str, message_id: str
) -> Response:
    """Resume streaming for an in-flight or recently finished assistant message."""

    conv = db.get_conversation(conv_id, user.id)
    if not conv:
        raise_not_found_error("Conversation")

    msg = db.get_message_by_id(message_id)
    if not msg or msg.conversation_id != conv_id:
        raise_not_found_error("Message")

    after_seq = query.after_seq
    logger.info(
        "Resuming chat stream",
        extra={
            "user_id": user.id,
            "conversation_id": conv_id,
            "message_id": message_id,
            "after_seq": after_seq,
        },
    )

    return Response(
        stream_resume_events(message_id, after_seq),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",  # Disable nginx buffering
        },
    )
