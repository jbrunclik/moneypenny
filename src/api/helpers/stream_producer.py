"""Producer side of a chat stream: the agent thread and the cleanup thread.

stream_events() runs the agent in a background thread and feeds its events
into a queue (journaling them for resume); cleanup_and_save() saves the turn
when the client-facing generator could not (client disconnected).
"""

from __future__ import annotations

import queue
import threading
import time
from collections.abc import Callable, Generator
from typing import TYPE_CHECKING, Any

from src.agent.cancellation import (
    CancelToken,
    adopt_pending_stop,
    clear_finish_request,
    clear_stop_request,
    finish_now_requested,
    register_token,
    run_poller,
    stop_requested,
    sweep_stale_flags,
    unregister_token,
)
from src.agent.deep_research.briefs import recent_turns_text
from src.agent.deep_research.pipeline import run_deep_research
from src.agent.interjection import clear_interjection, pop_interjection
from src.api.helpers.chat_turn import recording_lost_usage
from src.api.helpers.stream_consumer import STREAM_TIMEOUT_MARKER, interruption_marker
from src.api.helpers.stream_resume import JOURNALED_EVENT_TYPES, StreamJournal
from src.api.helpers.turn_steering import defer_unanswered_steering
from src.config import Config
from src.db.blob_store import get_blob_store
from src.db.models import db
from src.services.push import notification_lines, send_push_to_user
from src.utils.logging import carry_request_id, get_logger

if TYPE_CHECKING:
    from src.agent.agent import ChatAgent
    from src.api.helpers.chat_save import SaveResult
    from src.api.helpers.chat_turn import TurnContext

logger = get_logger(__name__)


def notify_response_ready(
    user_id: str, conv_id: str, content: str, title: str = "Your answer is ready"
) -> None:
    """Web-push "answer ready" for a finished turn no connected client saw.

    Fire-and-forget (no-op without VAPID keys). The service worker
    suppresses the notification when a focused window is already viewing
    the conversation, so a quick foreground+resume doesn't also show a
    stray banner.
    """
    # Agent conversations share the executor's tag so an agent-finished
    # push and a turn-finished push about the same agent replace each
    # other instead of stacking as two notifications
    tag = f"turn-{conv_id}"
    try:
        conv = db.get_conversation(conv_id, user_id)
        if conv and conv.job_id:
            tag = f"agent-{conv.job_id}"
    except Exception:  # tag fallback must never block the push
        logger.debug("Conversation lookup for push tag failed", exc_info=True)

    lines = notification_lines(content)
    body = lines[0][:160] if lines else "Open the app to view it."
    send_push_to_user(
        user_id,
        title,
        body,
        url=f"/#/conversations/{conv_id}",
        tag=tag,
    )


def push_title(usage_info: dict[str, Any]) -> str:
    """The push title: a report, a run that found nothing, or a chat answer."""
    if usage_info.get("research_failed"):
        return "Your research could not finish"
    return "Your research is ready" if usage_info.get("research_run") else "Your answer is ready"


def _turn_events(agent: ChatAgent, turn: TurnContext, stop_key: str) -> Generator[dict[str, Any]]:
    """The agent's events, or a deep-research run's for a turn that starts one."""
    plan = turn.deep_research
    if plan is None:
        return agent.stream_chat_events(**turn.agent_call_kwargs())
    user_id, conv_id = turn.user_id, turn.conv_id
    return run_deep_research(
        plan,
        recent_turns_text(turn.history),
        turn.request_id,
        finish_requested=lambda: finish_now_requested(user_id, conv_id, stop_key),
    )


def _close_thread_db_connections() -> None:
    """Close DB pool connections for the current thread.

    Called when a short-lived background thread is about to exit so the
    ConnectionPool doesn't keep a reference to the connection forever.
    """
    try:
        db._pool.close_thread_connection()
    except Exception:
        logger.debug("Closing thread-local db connection failed", exc_info=True)
    try:
        get_blob_store()._pool.close_thread_connection()
    except Exception:
        logger.debug("Closing thread-local blob connection failed", exc_info=True)


def _poll_stop_flag(
    token: CancelToken, user_id: str, conv_id: str, message_id: str, done: threading.Event
) -> None:
    """Poller thread: cancel the turn's token once POST /chat/stop named this turn."""
    try:
        run_poller(
            token,
            lambda: stop_requested(user_id, conv_id, message_id),
            done,
            Config.CANCEL_POLL_INTERVAL_SECONDS,
        )
    finally:
        _close_thread_db_connections()


def _watch_for_stop(
    token: CancelToken,
    journal: StreamJournal | None,
    event_queue: queue.Queue[dict[str, Any] | Exception | None],
    turn: TurnContext,
    stop_key: str,
    turn_done: threading.Event,
) -> None:
    """Acknowledge a Stop at once and poll for the stop route's flag."""

    # Tell the client at once that the Stop landed: no events flow while
    # a tool runs, and its grace abort must not fire during long tools.
    # Journaled too, so a reader resumed after a reload learns it as well
    def _ack_stop() -> None:
        event: dict[str, Any] = {"type": "stopping"}
        if journal:
            journal.record(event)
        event_queue.put(event)

    token.add_callback(_ack_stop)
    threading.Thread(
        target=carry_request_id(_poll_stop_flag),
        args=(token, turn.user_id, turn.conv_id, stop_key, turn_done),
        daemon=True,
        name="stop-poller",
    ).start()


def watch_batch_stop(
    user_id: str,
    conv_id: str,
    user_message_id: str,
    reply_id: str | None,
    request_id: str,
    turn_done: threading.Event,
) -> None:
    """A batch turn's Stop, as a stream's: a token for the request, a Stop
    pressed before the turn started adopted, and the stop flag polled.
    Untracked (no placeholder saved): no Stop can name the turn."""
    token = register_token(request_id)
    if reply_id is None:
        return
    adopt_pending_stop(user_id, conv_id, user_message_id, reply_id)
    threading.Thread(
        target=carry_request_id(_poll_stop_flag),
        args=(token, user_id, conv_id, reply_id, turn_done),
        daemon=True,
        name="batch-stop-poller",
    ).start()


def end_batch_stop_watch(
    user_id: str, conv_id: str, reply_id: str | None, request_id: str, turn_done: threading.Event
) -> None:
    """The batch turn ended: stop polling, drop its token and its Stop flag."""
    turn_done.set()
    unregister_token(request_id)
    if reply_id is not None:
        clear_stop_request(user_id, conv_id, reply_id)


def _store_final_results(final_results: dict[str, Any], event: dict[str, Any]) -> None:
    """Keep the final event's results for the cleanup thread."""
    final_results["clean_content"] = event.get("content", "")
    final_results["result_messages"] = event.get("result_messages", [])
    final_results["tool_results"] = event.get("tool_results", [])
    final_results["usage_info"] = event.get("usage_info", {})
    final_results["stop_reason"] = event.get("stop_reason")
    final_results["ready"] = True


def keep_partial(final_results: dict[str, object], marker: str, turn: TurnContext) -> None:
    """Make a cut-off turn's streamed text its result, for whoever saves it.

    The client may have dropped its connection and be reading the resume
    endpoint: then no generator is left to keep the text, and the cleanup
    thread saves only what is ready (Dec 16 2026: two half-written answers
    were lost and the app waited on an empty reply). Nothing to do when no
    text streamed, or the turn had its final result.
    """
    partial = str(final_results.get("partial_content", ""))
    if final_results["ready"] or not partial:
        return
    final_results.update(
        clean_content=partial + marker,
        result_messages=[],
        tool_results=[],
        usage_info={},
        interrupted=True,
        ready=True,
    )
    logger.info(
        "Turn cut off mid-answer - keeping partial content",
        extra={
            "user_id": turn.user_id,
            "conversation_id": turn.conv_id,
            "partial_chars": len(partial),
            "marker": marker.strip(),
        },
    )


def _pump_events(
    agent: ChatAgent,
    turn: TurnContext,
    stop_key: str,
    event_queue: queue.Queue[dict[str, Any] | Exception | None],
    final_results: dict[str, Any],
    journal: StreamJournal | None,
) -> tuple[int, bool]:
    """Move the turn's events into the queue (and journal); return (count, timed out)."""
    event_count = 0
    deadline = time.monotonic() + turn.timeout_seconds
    gen = _turn_events(agent, turn, stop_key)
    try:
        for event in gen:
            event_count += 1
            if event.get("type") == "final":
                _store_final_results(final_results, event)
            elif event.get("type") == "token":
                final_results["partial_content"] = final_results.get(
                    "partial_content", ""
                ) + event.get("text", "")
            if journal and event.get("type") in JOURNALED_EVENT_TYPES:
                journal.record(event)
            event_queue.put(event)
            if not final_results["ready"] and time.monotonic() > deadline:
                logger.warning(
                    "Chat stream exceeded its timeout; stopping agent",
                    extra={
                        "user_id": turn.user_id,
                        "conversation_id": turn.conv_id,
                        "timeout_seconds": turn.timeout_seconds,
                        "event_count": event_count,
                    },
                )
                return event_count, True
    finally:
        # Cooperatively stop the agent generator (raises GeneratorExit at its
        # current yield point). Idempotent / safe after normal exhaustion.
        gen.close()
    return event_count, False


def stream_events(
    agent: ChatAgent,
    event_queue: queue.Queue[dict[str, Any] | Exception | None],
    final_results: dict[str, Any],
    turn: TurnContext,
    journal_message_id: str | None = None,
) -> None:
    """Background thread that streams events into the queue.

    Args:
        agent: ChatAgent instance
        event_queue: Queue to push events into
        final_results: Shared dict to store final results
        turn: The turn's inputs and context
        journal_message_id: Assistant message id for the resumable-stream
            journal (None disables journaling)
    """
    user_id, conv_id = turn.user_id, turn.conv_id
    journal: StreamJournal | None = None
    if journal_message_id and Config.STREAM_JOURNAL_ENABLED:
        journal = StreamJournal(journal_message_id)
    # Contextvars don't cross threads: re-set the turn's (agent context for
    # kv_store and permission checks, request id for tool results, ...)
    turn.apply()
    # Server-side Stop: a token for this request, flipped by a poller when
    # the stop route's kv flag appears (the route may run on another worker)
    stop_key = journal_message_id or turn.request_id  # the turn's assistant message id
    turn_done = threading.Event()
    try:
        token = register_token(turn.request_id)
        _watch_for_stop(token, journal, event_queue, turn, stop_key, turn_done)
        logger.debug(
            "Stream thread started", extra={"user_id": user_id, "conversation_id": conv_id}
        )
        with recording_lost_usage(
            turn.model, user_id, delivered=lambda: "usage_info" in final_results
        ):
            event_count, timed_out = _pump_events(
                agent, turn, stop_key, event_queue, final_results, journal
            )

        if timed_out:
            keep_partial(final_results, STREAM_TIMEOUT_MARKER, turn)
            timeout_event: dict[str, Any] = {"type": "timeout"}
            if journal:
                journal.record(timeout_event)
            event_queue.put(timeout_event)

        logger.debug(
            "Stream thread completed",
            extra={
                "user_id": user_id,
                "conversation_id": conv_id,
                "event_count": event_count,
            },
        )

        # Steering sent while the final answer wrote was never read: the
        # save moves it after the reply and the done event flags it
        final_results["unanswered_steering"] = pop_interjection(user_id, conv_id)
        event_queue.put(None)  # Signal completion
    except Exception as e:
        logger.exception(
            "Stream thread error",
            extra={"user_id": user_id, "conversation_id": conv_id, "error": str(e)},
        )
        keep_partial(final_results, interruption_marker(e), turn)
        event_queue.put(e)  # Signal error
    except BaseException as e:
        # SystemExit & co. (e.g. interpreter/worker shutdown) must still
        # signal the consumer - otherwise it idles until the backstop
        # deadline and any partial content is lost with it (X1)
        logger.error(  # noqa: TRY400 - re-raised below; SystemExit and co. carry no useful stack
            "Stream thread killed",
            extra={"user_id": user_id, "conversation_id": conv_id, "error": repr(e)},
        )
        event_queue.put(RuntimeError(f"stream producer killed: {e!r}"))
        raise
    finally:
        turn_done.set()
        unregister_token(turn.request_id)
        clear_stop_request(user_id, conv_id, stop_key)
        clear_finish_request(user_id, conv_id, stop_key)
        # Flags whose turn had already ended (a late Stop) have no other clear
        sweep_stale_flags(user_id)
        # Steering that arrived after the last tool round was never popped
        clear_interjection(user_id, conv_id)
        if journal:
            journal.finish()
        # Close thread-local DB connections so the pool doesn't leak them
        _close_thread_db_connections()


# The producer stops at its turn's deadline, then wraps up (a research
# writer's cut grace, the save): the cleanup waits that long past it
CLEANUP_GRACE_SECONDS = 120


def cleanup_and_save(
    stream_thread: threading.Thread,
    final_results: dict[str, Any],
    save_lock: threading.Lock,
    generator_done_event: threading.Event,
    conv_id: str,
    user_id: str,
    save_func: Callable[[], SaveResult | None],
    discard_func: Callable[[], None] | None = None,
    turn_timeout_s: float = 0,
) -> None:
    """Wait for stream thread to complete, then save message if generator stopped early.

    This is a fallback mechanism - the generator path is preferred because it can
    send the done event to the client. The cleanup thread only saves if the generator
    didn't (e.g., because the client disconnected before the generator could save).

    The cleanup thread waits for the generator to signal completion via an Event.
    This ensures the generator always has priority over the cleanup thread.

    Args:
        stream_thread: Threading thread to wait for
        final_results: Shared dict with final results (includes "ready" and "saved" flags)
        save_lock: Lock to prevent race condition with generator's save
        generator_done_event: Event that generator sets when done with save attempt
        conv_id: Conversation ID
        user_id: User ID
        save_func: Function to call to save the message (no args, uses final_results)
        discard_func: Deletes the empty reply of a turn that ended with nothing to
            save after its client had gone, so a resumed reader learns it at once
    """
    try:
        # Wait for stream thread to complete (with timeout to prevent hanging forever)
        # At least the turn's own deadline: a 900 s deep-research run was
        # abandoned at 600 s and its report lost when the client had gone
        # (codebase review, Dec 18 2026)
        stream_thread.join(
            timeout=max(
                Config.STREAM_CLEANUP_THREAD_TIMEOUT_SECONDS,
                turn_timeout_s + CLEANUP_GRACE_SECONDS if turn_timeout_s else 0,
            )
        )
        if stream_thread.is_alive():
            logger.error(
                "Stream thread did not complete within timeout",
                extra={"user_id": user_id, "conversation_id": conv_id},
            )
            return

        # Wait for generator to signal it's done with its save attempt
        # This gives the generator priority - it can send the done event to the client
        # Timeout ensures we still save if generator gets stuck or client disconnects early
        generator_finished = generator_done_event.wait(
            timeout=Config.STREAM_CLEANUP_WAIT_DELAY_SECONDS
        )

        # Use lock to prevent race condition with generator's save
        # NOTE: We must check saved status even if generator_finished is True, because
        # GeneratorExit (raised when client disconnects) can kill the generator before
        # it reaches finalize_stream. The finally block sets generator_done_event, but
        # the save never happened. This commonly occurs on mobile when the screen locks.
        with save_lock:
            # Only save if:
            # 1. Final results are ready (stream completed successfully)
            # 2. Message hasn't been saved yet (generator didn't save)
            if final_results["ready"] and not final_results["saved"]:
                if generator_finished:
                    logger.info(
                        "Generator exited without saving (likely GeneratorExit from client disconnect), "
                        "saving message in cleanup thread",
                        extra={"user_id": user_id, "conversation_id": conv_id},
                    )
                else:
                    logger.info(
                        "Generator stopped early (client disconnected), saving message in cleanup thread",
                        extra={"user_id": user_id, "conversation_id": conv_id},
                    )
                # Save the message and mark as saved
                saved = save_func()
                if saved is None:  # logged by the save; nothing is ready to announce
                    return
                final_results["saved"] = True
                defer_final_steering(final_results, conv_id, saved.message_id)
                # The turn finished but no client was connected to see it
                # (typically mobile screen lock) - nudge the user's devices.
                # Not after Stop: the user was there and ended it themselves
                if not final_results.get("stop_reason"):
                    notify_response_ready(
                        user_id,
                        conv_id,
                        str(final_results.get("clean_content") or ""),
                        "Your answer was cut off"
                        if final_results.get("interrupted")
                        else push_title(final_results.get("usage_info") or {}),
                    )
            elif generator_finished and not final_results["ready"]:
                if discard_func:
                    discard_func()
            elif generator_finished:
                logger.debug(
                    "Generator completed, cleanup thread not needed",
                    extra={
                        "user_id": user_id,
                        "conversation_id": conv_id,
                        "ready": final_results["ready"],
                        "saved": final_results["saved"],
                    },
                )
    except Exception as e:
        logger.exception(
            "Error in cleanup thread",
            extra={
                "user_id": user_id,
                "conversation_id": conv_id,
                "error": str(e),
            },
        )
    finally:
        # Close thread-local DB connections so the pool doesn't leak them
        _close_thread_db_connections()


def defer_final_steering(final_results: dict[str, Any], conv_id: str, reply_id: str) -> None:
    """Order the turn's unread steering after its saved reply (once)."""
    text = final_results.pop("unanswered_steering", None)
    if text:
        final_results["unanswered_steering_id"] = defer_unanswered_steering(conv_id, reply_id, text)
