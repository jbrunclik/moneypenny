"""Persistence pipeline for a completed chat turn.

Orchestrates metadata extraction, generated-file collection, message
persistence, cost accounting and title generation. Called from the batch
endpoint, the stream generator and the stream cleanup thread.

Memory operations are not handled here: manage_memory writes during the turn so
the model can read the outcome, rather than having its arguments replayed after
the fact.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, TypedDict

from src.agent.artifact_refs import extract_artifact_refs
from src.agent.cancellation import STOPPED_EMPTY_TEXT
from src.agent.content import (
    detect_response_language,
    extract_image_prompts_from_messages,
    extract_read_sources,
)
from src.agent.deep_research.offer import extract_offer, file_offer_card
from src.agent.grounding_check import GroundingResult
from src.agent.note_uses import extract_note_uses
from src.agent.tool_outputs import build_tool_outputs
from src.agent.tool_results import (
    get_full_tool_results,
    set_current_request_id,
    store_tool_result,
)
from src.agent.tools import (
    set_conversation_context,
    set_current_message_files,
    set_location_context,
)
from src.api.helpers.conversation_facts import record_turn_facts
from src.api.helpers.conversation_title import resolve_title_update
from src.api.helpers.memory_review_trigger import note_turn as note_memory_review_turn
from src.api.helpers.project_notes import note_shared_project_writes
from src.config import Config
from src.db.models import Message, db
from src.db.models.dataclasses import ArtifactShown, ClaimAnnotation, GroundingSummary, NoteShown
from src.enums import MessageRole
from src.services.costs import calculate_and_save_message_cost, convert_currency
from src.services.model_provider import resolve
from src.utils.files import UploadedFile
from src.utils.images import (
    extract_code_output_files_from_tool_results,
    extract_generated_images_from_tool_results,
)
from src.utils.logging import get_logger
from src.utils.model_roles import SLOTS, provider_or_none

logger = get_logger(__name__)


class _ReplyFields(TypedDict):
    """The reply's stored fields, as add_message and update_message_content take them."""

    files: list[UploadedFile] | None
    sources: list[dict[str, Any]] | None
    generated_images: list[dict[str, Any]] | None
    language: str | None
    tool_outputs: list[dict[str, str]] | None
    stop_reason: str | None
    annotations: list[ClaimAnnotation] | None
    grounding: GroundingSummary | None
    research: dict[str, Any] | None
    artifacts: list[ArtifactShown] | None
    model_fallback: str | None
    topic_notes: list[NoteShown] | None


class SaveResult:
    """Result from save_message_to_db with extracted data for done event."""

    def __init__(
        self,
        message_id: str,
        sources: list[dict[str, str]],
        generated_images_meta: list[dict[str, str]],
        all_generated_files: list[UploadedFile],
        generated_title: str | None,
        language: str | None,
    ) -> None:
        self.message_id = message_id
        self.sources = sources
        self.generated_images_meta = generated_images_meta
        self.all_generated_files = all_generated_files
        self.generated_title = generated_title
        self.language = language


def _extract_stream_metadata(
    content: str,
    result_messages: list[Any],
    tools: list[dict[str, Any]],
    user_id: str,
    conv_id: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str | None]:
    """Extract sources, image prompts and language from the turn."""
    # Source chips = pages the turn read (no cite_sources tool any more)
    sources: list[dict[str, Any]] = list(extract_read_sources(result_messages))
    generated_images_meta = extract_image_prompts_from_messages(result_messages)
    language = detect_response_language(content)

    logger.debug(
        "Extracted metadata from stream",
        extra={
            "user_id": user_id,
            "conversation_id": conv_id,
            "sources_count": len(sources) if sources else 0,
            "generated_images_count": len(generated_images_meta) if generated_images_meta else 0,
            "language": language,
        },
    )
    return sources, generated_images_meta, language


def _collect_generated_files(
    stream_request_id: str, user_id: str, conv_id: str
) -> tuple[list[UploadedFile], list[dict[str, Any]]]:
    """Pop the full tool results, clean up request context, extract files.

    Returns (all_generated_files, full_tool_results). NOTE:
    get_full_tool_results() POPS the results - callable only once per request.
    """
    full_tool_results = get_full_tool_results(stream_request_id)
    set_current_request_id(None)  # Clean up
    set_current_message_files(None)  # Clean up
    set_conversation_context(None, None)  # Clean up
    set_location_context(None)  # Clean up

    # Extract generated files from FULL tool results (before stripping)
    gen_image_files = extract_generated_images_from_tool_results(full_tool_results)
    code_output_files = extract_code_output_files_from_tool_results(full_tool_results)

    all_generated_files = gen_image_files + code_output_files
    if all_generated_files:
        logger.info(
            "Generated files extracted from stream",
            extra={
                "user_id": user_id,
                "conversation_id": conv_id,
                "image_count": len(gen_image_files),
                "code_output_count": len(code_output_files),
            },
        )
    return all_generated_files, full_tool_results


def _persist_assistant_message(
    conv_id: str,
    user_id: str,
    content: str,
    assistant_message_id: str | None,
    all_generated_files: list[UploadedFile],
    sources: list[dict[str, Any]],
    generated_images_meta: list[dict[str, Any]],
    language: str | None,
    tool_outputs: list[dict[str, str]] | None = None,
    stop_reason: str | None = None,
    grounding: GroundingResult | None = None,
    research: dict[str, Any] | None = None,
    artifacts: list[ArtifactShown] | None = None,
    model_fallback: str | None = None,
    topic_notes: list[NoteShown] | None = None,
) -> Message:
    """UPDATE the stream-start placeholder, or INSERT when it is gone/absent.

    `grounding` is usage_info["grounding"] ({"annotations", "summary"}) from the
    post-answer check (src/agent/grounding_check.py), or None.
    """
    logger.debug(
        "Saving assistant message from stream",
        extra={"user_id": user_id, "conversation_id": conv_id},
    )
    kwargs: _ReplyFields = {
        "files": all_generated_files if all_generated_files else None,
        "sources": sources if sources else None,
        "generated_images": generated_images_meta if generated_images_meta else None,
        "language": language,
        "tool_outputs": tool_outputs,
        "stop_reason": stop_reason,
        "annotations": grounding["annotations"] if grounding else None,
        "grounding": grounding["summary"] if grounding else None,
        "research": research,
        "artifacts": artifacts or None,
        "model_fallback": model_fallback,
        "topic_notes": topic_notes or None,
    }
    if assistant_message_id:
        assistant_msg = db.update_message_content(assistant_message_id, content, **kwargs)
        if assistant_msg:
            return assistant_msg
        # Placeholder was deleted (user deleted while processing) — fall back to INSERT
        logger.info(
            "Placeholder message deleted during processing, falling back to INSERT",
            extra={"user_id": user_id, "conversation_id": conv_id},
        )
    return db.add_message(conv_id, MessageRole.ASSISTANT, content, **kwargs)


def _research_for_turn(
    conv_id: str,
    user_id: str,
    result_messages: list[Any],
    usage: dict[str, Any],
    message_text: str,
    request_id: str,
) -> dict[str, Any] | None:
    """Deep-research data for this reply - a report's run - and the card of
    an offer made this turn (or a report's follow-up offer), filed for the
    reply to link."""
    run = usage.get("research_run")
    offer = extract_offer(result_messages, message_text) if not run else run.pop("followup", None)
    if offer is not None:
        file_offer_card(offer, conv_id, user_id, request_id)
        logger.info(
            "Deep research offered",
            extra={
                "user_id": user_id,
                "conversation_id": conv_id,
                "sub_questions": len(offer["sub_questions"]),
                "estimate": offer["estimate"],
                "kind": offer["kind"],
                "autostart": offer["autostart"],
            },
        )
    return {"run": run} if run else None


def _log_research_run(run: dict[str, Any], cost_usd: float, message_id: str) -> None:
    """One line per run for the two-week review (with messages.research)."""
    statuses = [item.get("status") for item in run.get("items") or []]
    logger.info(
        "Deep research run",
        extra={
            "message_id": message_id,
            "round": run.get("round"),
            "items": len(statuses),
            "failed": statuses.count("failed"),
            "timed_out": statuses.count("timed_out"),
            "skipped": statuses.count("skipped"),
            "pages_read": run.get("pages_read"),
            "board_entries": len(run.get("board") or []),
            "cache_hits": run.get("cache_hits"),
            "duration_ms": run.get("duration_ms"),
            "finished_early": run.get("finished_early"),
            "cost_usd": cost_usd,
            "cost_czk": convert_currency(cost_usd, Config.COST_CURRENCY),
            "estimate": run.get("estimate"),
        },
    )


def _visible_content(
    content: str, all_generated_files: list[UploadedFile], stop_reason: str | None
) -> str:
    """The reply text to save: never empty for a files-only or stopped turn."""
    # A turn that only produced files still needs visible text
    if not content and all_generated_files:
        content = Config.DEFAULT_IMAGE_GENERATION_MESSAGE
    # Stopped before any text: keep the turn visible so Continue works
    if stop_reason and not content.strip():
        content = STOPPED_EMPTY_TEXT
    return content


def _answering_model(usage: Mapping[str, object], model: str) -> str:
    """The model that wrote the answer: the other tier when the turn's model
    was down, the deep-research writer for a report."""
    return str(usage.get("model_fallback") or usage.get("answer_model") or model)


def _price_reply(
    message_id: str,
    conv_id: str,
    user_id: str,
    model: str,
    usage: dict[str, Any],
    full_tool_results: list[dict[str, Any]],
    content: str,
    mode: str,
    research: dict[str, Any] | None,
) -> None:
    """Record the reply's cost, and a deep-research run's cost on its spec."""
    # Calculate and save cost for streaming (use full_tool_results for image cost)
    cost_usd = calculate_and_save_message_cost(
        message_id,
        conv_id,
        user_id,
        _answering_model(usage, model),
        usage,
        full_tool_results,
        len(content),
        mode=mode,
    )
    if usage.get("research_run"):
        _log_research_run(usage["research_run"], cost_usd, message_id)
        # The spec's run.cost_usd, known only once the message is priced
        db.set_message_research(
            message_id,
            {**(research or {}), "run": {**usage["research_run"], "cost_usd": cost_usd}},
        )


def _follow_up[T](message_id: str, step: str, run: Callable[[], T]) -> T | None:
    """Run one thing that follows a stored reply; a failure is logged, no more.

    It used to fail the save, and a batch turn then deleted the stored reply as
    an unused placeholder (Astra's review, Dec 17 2026).
    """
    try:
        return run()
    except Exception:
        logger.exception(
            "Reply saved, but a follow-up step failed",
            extra={"message_id": message_id, "step": step},
        )
        return None


def _log_saved(
    message_id: str,
    conv_id: str,
    user_id: str,
    usage: Mapping[str, object],
    answering_model: str,
    turn: Mapping[str, object],
) -> None:
    logger.info(
        "Chat turn completed and saved",
        extra={
            "user_id": user_id,
            "conversation_id": conv_id,
            "message_id": message_id,
            **turn,
            # The freshness gate's level (low/medium/high; absent = the
            # model's own): joins the turn's message_costs row for review
            "thinking": usage.get("thinking"),
            # Per-provider review (docs/regular-review.md)
            "model": answering_model,
            "provider": provider_or_none(answering_model),
        },
    )


def save_message_to_db(
    content: str,
    result_messages: list[Any],
    tools: list[dict[str, Any]],
    usage: dict[str, Any],
    conv_id: str,
    user_id: str,
    model: str,
    message_text: str,
    stream_request_id: str,
    client_connected: bool,
    assistant_message_id: str | None = None,
    mode: str = "stream",
    stop_reason: str | None = None,
) -> SaveResult | None:
    """Save message to database. Called from batch, generator and cleanup thread.

    Orchestrates the sub-steps: metadata extraction, generated-file collection,
    message persistence, cost accounting and title generation.

    Args:
        content: Message content to save
        result_messages: All messages from the graph for metadata extraction
        tools: Tool results list
        usage: Usage info dictionary
        conv_id: Conversation ID
        user_id: User ID string (for logging)
        model: Model name
        message_text: Original user message text (for title generation)
        stream_request_id: Streaming request ID (for full tool results)
        client_connected: Whether client is still connected (for logging)
        assistant_message_id: Pre-generated message ID for streaming recovery
        mode: "batch" or "stream" (recorded with the cost)
        stop_reason: "user" when the user pressed Stop (partial reply kept)

    Returns:
        SaveResult with extracted data for building done event, or None on error.
    """
    # A conversation stores a slot ("fast"): price and log the model it ran on
    # (a model id given as such stays). Dec 9 2026: the slot itself was
    # priced - an unknown name, so as Hydrogen
    if model in SLOTS:
        model = resolve(model)
    taken: list[str] = []
    try:
        sources, generated_images_meta, language = _extract_stream_metadata(
            content, result_messages, tools, user_id, conv_id
        )
        all_generated_files, full_tool_results = _collect_generated_files(
            stream_request_id, user_id, conv_id
        )
        taken = [str(result["content"]) for result in full_tool_results]
        content = _visible_content(content, all_generated_files, stop_reason)
        research = _research_for_turn(
            conv_id, user_id, result_messages, usage, message_text, stream_request_id
        )
        artifacts = extract_artifact_refs(result_messages)
        if usage.get("research_sources") is not None:
            # A deep-research report cites the run's merged pages, not tool calls
            sources = usage["research_sources"]
        assistant_msg = _persist_assistant_message(
            conv_id,
            user_id,
            content,
            assistant_message_id,
            all_generated_files,
            sources,
            generated_images_meta,
            language,
            build_tool_outputs(result_messages, stopped=bool(usage.get("stopped_by"))),
            stop_reason,
            usage.get("grounding"),
            research,
            artifacts,
            usage.get("model_fallback"),
            extract_note_uses(result_messages, user_id, stream_request_id),
        )
        # Stored: whatever fails from here on is logged and the rest still runs
        reply_id = assistant_msg.id
        refs = [(a["id"], a["version"]) for a in artifacts]
        priced = (model, usage, full_tool_results, content, mode, research)
        steps: dict[str, Callable[[], object]] = {
            # The versions follow this reply (cleanup on delete/regenerate)
            "versions": lambda: db.link_artifact_versions(reply_id, refs),
            # The cards this turn filed show under this reply
            "cards": lambda: db.link_proposals(stream_request_id, reply_id),
            "cost": lambda: _price_reply(reply_id, conv_id, user_id, *priced),
            "facts": lambda: record_turn_facts(conv_id, user_id, reply_id, result_messages),
            "memory_review": lambda: note_memory_review_turn(
                conv_id, user_id, reply_id, result_messages
            ),
            "shared_project": lambda: note_shared_project_writes(conv_id, user_id, reply_id),
        }
        for step, run in steps.items():
            _follow_up(reply_id, step, run)
        generated_title = _follow_up(
            reply_id,
            "title",
            lambda: resolve_title_update(conv_id, user_id, message_text, content, result_messages),
        )
        _log_saved(
            reply_id,
            conv_id,
            user_id,
            usage,
            _answering_model(usage, model),
            {"mode": mode, "response_length": len(content), "client_connected": client_connected},
        )

        # Return extracted data for building done event
        return SaveResult(
            message_id=reply_id,
            sources=sources,
            generated_images_meta=generated_images_meta,
            all_generated_files=all_generated_files,
            generated_title=generated_title,
            language=language,
        )
    except Exception as e:
        logger.exception(
            "Error saving stream message to DB",
            extra={
                "user_id": user_id,
                "conversation_id": conv_id,
                "error": str(e),
            },
        )
        # Taken above: the cleanup thread's second try needs the files again
        for result_text in taken:
            store_tool_result(stream_request_id, result_text)
        return None
