"""API response building utilities."""

from collections.abc import Sequence
from datetime import timedelta
from typing import Any

from flask import Request
from werkzeug.exceptions import HTTPException

from src.agent.deep_research.offer import KIND as RESEARCH_KIND
from src.config import Config
from src.db.models import Message, MessagePagination, Proposal, db
from src.enums import MessageRole
from src.services.planner.time_blocks import moment
from src.utils.clock import to_api, utc_now
from src.utils.files import StoredFile, UploadedFile
from src.utils.logging import get_logger
from src.utils.model_roles import shown_model

logger = get_logger(__name__)


def get_request_json(request: Request) -> dict[str, Any] | None:
    """Safely get JSON from request body.

    Args:
        request: Flask request object

    Returns:
        Parsed JSON dict, or None if parsing fails or request has no JSON.
        Returns empty dict if silent=True and no JSON body.

    Note:
        This function catches JSONDecodeError to prevent 500 errors from
        malformed JSON requests. Callers should handle None return by
        using the invalid_json_error() response.

        HTTPException subclasses (like RequestEntityTooLarge for 413) are
        re-raised so Flask can handle them with proper error responses.
    """

    try:
        return request.get_json(silent=True) or {}
    except HTTPException:
        # Re-raise HTTP exceptions (e.g., 413 Request Entity Too Large)
        # so Flask's error handler can return the appropriate response
        raise
    except ValueError:
        # JSON parsing errors (silent=True already swallows most of them)
        return None


def normalize_generated_images(
    generated_images: list[Any] | None,
) -> list[dict[str, str]]:
    """Normalize generated_images to ensure each item has proper structure.

    The LLM sometimes returns just prompt strings instead of {"prompt": "..."}
    objects. This function normalizes both formats.

    Args:
        generated_images: List of generated image metadata, may contain strings or dicts

    Returns:
        List of dicts with "prompt" key
    """
    if not generated_images:
        return []

    normalized = []
    for item in generated_images:
        if isinstance(item, str):
            # LLM returned just the prompt string
            normalized.append({"prompt": item})
        elif isinstance(item, dict) and "prompt" in item:
            # Already in correct format
            normalized.append(item)
        # Skip invalid items silently
    return normalized


def build_response_files(
    gen_image_files: Sequence[UploadedFile | StoredFile], message_id: str
) -> list[dict[str, Any]]:
    """Build file metadata list for API response.

    Args:
        gen_image_files: List of generated image file dicts
        message_id: The message ID to associate files with

    Returns:
        List of file metadata dicts with name, type, messageId, fileIndex
    """
    response_files = []
    for idx, f in enumerate(gen_image_files):
        response_files.append(
            {
                "name": f.get("name", ""),
                "type": f.get("type", ""),
                "messageId": message_id,
                "fileIndex": idx,
            }
        )
    return response_files


def add_grounding(data: dict[str, Any], msg: Any) -> None:
    """Grounding-check annotations and their summary, when the message has them
    (a check that could not run has a summary only)."""
    annotations = getattr(msg, "annotations", None)
    grounding = getattr(msg, "grounding", None)
    if annotations:
        data["annotations"] = annotations
    if annotations or grounding:
        data["grounding"] = grounding


def add_action(data: dict[str, Any], msg: Any) -> None:
    """What a user message sent on the user's behalf was, when it has one."""
    action = getattr(msg, "action", None)
    if action:
        data["action"] = action


def add_delivery(data: dict[str, object], msg: Message) -> None:
    """The scheduled item that delivered this turn, when one did."""
    if msg.delivery:
        data["delivery"] = msg.delivery


def add_memory_note(data: dict[str, object], msg: Message) -> None:
    """What the background memory review saved after this reply, when it did."""
    if msg.memory_note:
        data["memory_note"] = msg.memory_note


def add_model_fallback(data: dict[str, object], msg: Message) -> None:
    """The slot that wrote the reply when the turn's own model was down (the
    message records the model id: its cost is priced with it)."""
    if msg.model_fallback:
        data["model_fallback"] = shown_model(msg.model_fallback)


def add_research(data: dict[str, Any], msg: Any) -> None:
    """Deep-research offer or run data, when the message has it."""
    research = getattr(msg, "research", None)
    if research:
        data["research"] = research


def proposal_to_response(proposal: Proposal) -> dict[str, object]:
    """A proposal as the client sees it: never the options' payloads."""
    return {
        "id": proposal.id,
        "kind": proposal.kind,
        "summary": proposal.summary,
        "details": [
            {"label": label, "value": str(value)} for label, value in proposal.details.items()
        ],
        "options": [
            {"label": o["label"], "description": o.get("description", "")} for o in proposal.options
        ],
        "state": proposal.state,
        "chosen": proposal.chosen,
        "result": proposal.result,
        "research": _research_plan(proposal) if proposal.kind == RESEARCH_KIND else None,
        "changes": _change_rows(proposal),
        "blocks": _time_blocks(proposal) if proposal.kind == "time_blocks" else None,
    }


def _time_blocks(proposal: Proposal) -> list[dict[str, object]]:
    """A time_blocks card's blocks, for its editor."""
    rows = proposal.options[0]["payload"].get("blocks") if proposal.options else None
    blocks = []
    for row in rows if isinstance(rows, list) else []:
        start, end = moment(row["start"]), moment(row["end"])
        if start is None or end is None:
            continue
        blocks.append(
            {
                "id": row["event_id"],
                "title": row["title"],
                "start": row["start"],
                "minutes": round((end - start).total_seconds() / 60),
            }
        )
    return blocks


def _change_rows(proposal: Proposal) -> list[dict[str, str]] | None:
    """A setup change card's field rows (field, before, after), or None (other
    cards, and cards filed before the rows were stored)."""
    payload = proposal.options[0]["payload"] if proposal.options else {}
    rows = payload.get("changes")
    if not isinstance(rows, list):
        return None
    return [
        {
            "field": str(r.get("field", "")),
            "before": str(r.get("before", "")),
            "after": str(r.get("after", "")),
        }
        for r in rows
        if isinstance(r, dict)
    ]


def _research_plan(proposal: Proposal) -> dict[str, object]:
    """The plan a deep-research card's editor shows (the run's, once started)."""
    offer = proposal.options[0]["payload"]
    final = offer.get("final_sub_questions")
    return {
        "question": offer.get("question", ""),
        "context": offer.get("final_context", offer.get("context", "")),
        "sub_questions": final if final is not None else offer.get("sub_questions", []),
        "rates": offer.get("rates", {}),
        "autostart": bool(offer.get("autostart")),
        "kind": offer.get("kind", "initial"),
    }


def add_proposals(
    data: dict[str, object], msg: Message, by_message: dict[str, list[Proposal]] | None = None
) -> None:
    """The proposal cards the reply shows, when it has any (by_message: prefetched)."""
    found = by_message if by_message is not None else db.proposals_for_messages([msg.id])
    shown = [p for p in found.get(msg.id, []) if p.state != "superseded"]
    if shown:
        data["proposals"] = [proposal_to_response(p) for p in shown]


def add_note_changes(data: dict[str, object], msg: Message) -> None:
    """The topic notes the reply saved, updated or deleted, when it did (one it
    only read is not shown)."""
    changes = [n for n in getattr(msg, "topic_notes", None) or [] if n["action"] != "opened"]
    if changes:
        data["note_changes"] = changes


def add_artifacts(data: dict[str, Any], msg: Any) -> None:
    """Artifacts shown under the message ([{id, version, title}]), when it has any."""
    artifacts = getattr(msg, "artifacts", None)
    if artifacts:
        data["artifacts"] = artifacts


def _reply_fields(msg: Message, stopped_early: bool) -> dict[str, Any]:
    """What every form of a saved reply carries (history row, batch response,
    done event), so a new field reaches all of them."""
    fields: dict[str, Any] = {
        "id": msg.id,
        "content": msg.content or "",
        "created_at": to_api(msg.created_at),
    }
    if msg.sources:
        fields["sources"] = msg.sources
    if msg.generated_images:
        fields["generated_images"] = normalize_generated_images(msg.generated_images)
    if msg.language:
        fields["language"] = msg.language
    if stopped_early:
        fields["stopped_early"] = True
    if msg.stop_reason:
        fields["stop_reason"] = msg.stop_reason
    add_grounding(fields, msg)
    add_research(fields, msg)
    add_artifacts(fields, msg)
    add_note_changes(fields, msg)
    add_model_fallback(fields, msg)
    return fields


def _finished_reply(
    msg: Message, conversation_title: str | None, user_message_id: str | None
) -> dict[str, Any]:
    """A turn's saved reply, for the client that sent or follows it."""
    stopped_early = msg.id in db.get_stopped_early_message_ids([msg.id])
    data = _reply_fields(msg, stopped_early)
    if msg.files:
        data["files"] = build_response_files(msg.files, msg.id)
    if conversation_title:
        data["title"] = conversation_title
    if user_message_id:
        data["user_message_id"] = user_message_id
    add_proposals(data, msg)
    data["message_count"] = conversation_message_count(msg)
    return data


def build_chat_response(
    msg: Message, *, conversation_title: str | None = None, user_message_id: str | None = None
) -> dict[str, Any]:
    """The batch endpoint's body for a saved reply.

    user_message_id replaces the client's temporary id of the message it sent.
    """
    return {"role": "assistant", **_finished_reply(msg, conversation_title, user_message_id)}


def conversation_message_count(assistant_msg: Any) -> int:
    """The conversation's exact message count after a turn finished.

    Other devices notice new messages by comparing counts, so the sending
    client takes this as its baseline instead of guessing +2 (regenerate and
    continue change the count by 0/+1, and the drift hid the other device's
    next messages).
    """
    return db.count_messages(assistant_msg.conversation_id)


def is_empty_placeholder(message: Any) -> bool:
    """An assistant message saved empty at stream start, not filled in yet."""
    return bool(
        message.role == MessageRole.ASSISTANT
        and not message.content
        and not message.files
        and not message.sources
        and not message.generated_images
    )


def streaming_message_id(conversation_id: str) -> str | None:
    """The reply still being generated in this conversation, if any.

    Its empty placeholder is filtered from responses, so another device
    learns about the in-flight turn only through this id - and follows it
    via the resume endpoint. Looked up in the conversation, not the returned
    page: steering saves user messages after the placeholder (it fell out of
    a "newest rows" scan), and a search jump loads an older window. Only one
    younger than the longest a turn can run counts: an old empty reply is
    just empty.
    """
    # A deep-research run outlasts a chat turn
    longest = max(Config.CHAT_TIMEOUT_SECONDS, Config.DEEP_RESEARCH_RUN_TIMEOUT_SECONDS)
    cutoff = utc_now() - timedelta(seconds=longest + 60)
    return db.get_streaming_placeholder_id(conversation_id, cutoff)


def serialize_messages_for_response(messages: list[Any], user_id: str) -> list[dict[str, Any]]:
    """Convert Message objects to optimized response format.

    Only includes file metadata (name, type, messageId, fileIndex), not full data.
    Filters out empty placeholder messages that are still being processed by stream.
    Assistant replies cut off by a turn budget get ``stopped_early: true``.
    Shared by the conversation, planner and program routes (the planner once
    kept its own copy that lacked the placeholder filter).
    """
    # Filter out empty placeholder messages (still being processed by stream)
    messages = [m for m in messages if not is_empty_placeholder(m)]

    reply_ids = [m.id for m in messages if m.role == MessageRole.ASSISTANT]
    capped_ids = db.get_stopped_early_message_ids(reply_ids)
    proposals = db.proposals_for_messages(reply_ids)
    # The viewer's own thumbs-down only (answer feedback)
    feedback = db.feedback_for_messages(reply_ids, user_id)
    priced = db.priced_message_ids(reply_ids)

    optimized_messages = []
    for m in messages:
        msg_data = {
            "role": m.role,
            "files": build_response_files(m.files or [], m.id),
            **_reply_fields(m, m.id in capped_ids),
        }
        add_action(msg_data, m)
        add_delivery(msg_data, m)
        add_memory_note(msg_data, m)
        add_proposals(msg_data, m, proposals)
        msg_data["ratable"] = m.id in priced
        if given := feedback.get(m.id):
            msg_data["feedback"] = {"reason": given.reason, "note": given.note}

        optimized_messages.append(msg_data)
    return optimized_messages


def build_stream_done_event(
    msg: Message, *, conversation_title: str | None = None, user_message_id: str | None = None
) -> dict[str, Any]:
    """The stream's done event for a saved reply, live or resumed.

    It carries the text too: token events may have been lost on the way.
    """
    return {"type": "done", **_finished_reply(msg, conversation_title, user_message_id)}


def message_pagination_fields(pagination: MessagePagination) -> dict[str, str | bool | int | None]:
    """A page of messages' cursors and counts (MessagesPaginationResponse)."""
    return {
        "older_cursor": pagination.older_cursor,
        "newer_cursor": pagination.newer_cursor,
        "has_older": pagination.has_older,
        "has_newer": pagination.has_newer,
        "total_count": pagination.total_count,
    }
