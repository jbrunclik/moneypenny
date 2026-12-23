"""Conversation history enrichment with temporal context.

This module enriches conversation history before passing to the LLM,
adding timestamps, session gap indicators, file metadata, and tool summaries.
"""

from datetime import datetime, timedelta
from typing import Any, NotRequired, TypedDict

from src.agent.grounding_annotations import format_grounding_context, verified_claims
from src.agent.tool_outputs import format_tool_outputs
from src.config import Config
from src.db.models.dataclasses import Message
from src.services.file_retention import is_file_expired
from src.utils.clock import to_local
from src.utils.office_text import OFFICE_KINDS


class FileMetadata(TypedDict):
    """File metadata for direct tool access."""

    name: str
    type: str  # Simplified type: "image", "video", "PDF", "text file", etc.
    message_id: str
    file_index: int
    expired: NotRequired[bool]  # Media past its retention window (not retrievable)


class MessageMetadata(TypedDict, total=False):
    """Structured metadata for enriched history messages."""

    timestamp: str  # Absolute with timezone: "2024-06-15 14:30 CET"
    session_gap: str | None  # "6 hours", "2 days" or None
    files: list[FileMetadata] | None  # With message_id for direct access
    tools_used: list[str] | None  # ["web_search", "generate_image"]
    tool_summary: str | None  # "searched 3 sources, generated 1 image"
    tool_digest: str | None  # "read: Title (url); ..." - enables precise re-fetch
    tool_outputs: str | None  # 'garmin_connect({...}) -> {...}; ...' - non-web tool results
    grounding: str | None  # "unsourced: X (reason); ..." - claims not to repeat as fact
    research: str | None  # "deep research round N: q1; q2" - this reply is a research report
    # Claims a page supported (quote, source_quote, title, url): the grounding
    # check's evidence for follow-ups; not serialized into MSG_CONTEXT
    verified_claims: list[dict[str, str]]
    # Topic notes the reply's turn used: for the turn's reminder (note_uses.py),
    # not serialized into MSG_CONTEXT
    note_ids: list[str]
    artifacts: str | None  # "<id> v<n> '<title>'; ..." - artifacts shown under this reply


def format_timestamp(dt: datetime) -> str:
    """Format a datetime as an absolute timestamp with timezone.

    Args:
        dt: The datetime to format

    Returns:
        Formatted string like "2024-06-15 14:30 CET"
    """
    # In the household's timezone, with its abbreviation: "2024-06-15 14:30 CET"
    return to_local(dt).strftime("%Y-%m-%d %H:%M %Z")


def detect_session_gap(prev_msg: Message, curr_msg: Message) -> timedelta | None:
    """Detect if there's a session gap between two messages.

    Args:
        prev_msg: The previous message in the conversation
        curr_msg: The current message

    Returns:
        The gap duration if it exceeds the threshold, None otherwise
    """
    gap = curr_msg.created_at - prev_msg.created_at
    threshold = timedelta(hours=Config.HISTORY_SESSION_GAP_HOURS)

    if gap >= threshold:
        return gap
    return None


def format_session_gap(gap: timedelta) -> str:
    """Format a session gap duration as a human-readable string.

    Args:
        gap: The gap timedelta

    Returns:
        Formatted string like "6 hours", "2 days"
    """
    hours = gap.total_seconds() / 3600

    if hours < 24:
        if hours < 2:
            return "1 hour"
        return f"{int(hours)} hours"

    days = hours / 24
    if days < 2:
        return "1 day"
    return f"{int(days)} days"


def simplify_mime_type(mime_type: str) -> str:
    """Simplify a MIME type to a user-friendly description.

    Args:
        mime_type: The MIME type (e.g., "image/png", "application/pdf")

    Returns:
        Simplified description like "image", "PDF", "text file"
    """
    if mime_type.startswith("image/"):
        return "image"
    if mime_type.startswith("video/"):
        return "video"
    if mime_type.startswith("audio/"):
        return "audio"
    if mime_type == "application/pdf":
        return "PDF"
    if mime_type.startswith("text/"):
        ext_map = {
            "text/plain": "text file",
            "text/markdown": "Markdown",
            "text/csv": "CSV",
        }
        return ext_map.get(mime_type, "text file")
    if mime_type == "application/json":
        return "JSON"
    return OFFICE_KINDS.get(mime_type, "file")


def format_file_metadata(msg: Message) -> list[FileMetadata] | None:
    """Extract file metadata from a message for context.

    Args:
        msg: The message containing file attachments

    Returns:
        List of file metadata dicts, or None if no files
    """
    if not msg.files:
        return None

    files: list[FileMetadata] = []
    for idx, file in enumerate(msg.files):
        name = file.get("name", f"file_{idx}")
        mime_type = file.get("type", "application/octet-stream")
        entry = FileMetadata(
            name=name,
            type=simplify_mime_type(mime_type),
            message_id=msg.id,
            file_index=idx,
        )
        # NOTE: this flag flips once when the file crosses its retention
        # window — a one-time history byte change; acceptable for caching.
        if is_file_expired(mime_type, msg.created_at):
            entry["expired"] = True
        files.append(entry)

    return files if files else None


def infer_tools_used(
    sources: list[dict[str, str]] | None, generated_images: list[dict[str, str]] | None
) -> list[str]:
    """Infer which tools were used based on message metadata.

    Args:
        sources: List of web sources from the message
        generated_images: List of generated image metadata

    Returns:
        List of tool names that were used
    """
    tools: list[str] = []

    if sources:
        tools.append("web_search")
    if generated_images:
        tools.append("generate_image")

    return tools


_TOOL_DIGEST_MAX_CHARS = 300
_TOOL_DIGEST_TITLE_MAX_CHARS = 48


def format_tool_digest(sources: list[dict[str, str]] | None) -> str | None:
    """Compact digest of which sources an assistant turn actually read.

    Prior turns' raw tool results are discarded after the turn; without the
    URLs the model can only re-SEARCH when asked "what did that article
    say?". The digest lists title + URL per source so a follow-up needs at
    most one precise fetch_url. Deterministic (derived from persisted
    sources) so the history prefix stays byte-stable for caching. The text
    is embedded in an HTML-comment MSG_CONTEXT marker, so '-->' must never
    appear in it.

    Returns:
        "read: Title (url); Title2 (url2); +N more" capped at 300 chars,
        or None when the turn had no sources.
    """
    if not sources:
        return None

    entries: list[str] = []
    used = len("read: ")
    for i, source in enumerate(sources):
        title = (source.get("title") or "").replace("-->", "").strip()
        url = (source.get("url") or "").replace("-->", "").strip()
        if not url:
            continue
        if len(title) > _TOOL_DIGEST_TITLE_MAX_CHARS:
            title = title[: _TOOL_DIGEST_TITLE_MAX_CHARS - 1] + "…"
        entry = f"{title} ({url})" if title else url
        # "; " separator + room for a "; +N more" tail
        if used + len(entry) + 2 > _TOOL_DIGEST_MAX_CHARS - 12:
            remaining = len(sources) - i
            entries.append(f"+{remaining} more")
            break
        entries.append(entry)
        used += len(entry) + 2

    if not entries:
        return None
    return "read: " + "; ".join(entries)


def format_tool_summary(
    sources: list[dict[str, str]] | None, generated_images: list[dict[str, str]] | None
) -> str | None:
    """Format a summary of tools used in an assistant message.

    Args:
        sources: List of web sources from the message
        generated_images: List of generated image metadata

    Returns:
        Summary string like "searched 3 sources, generated 1 image", or None
    """
    parts: list[str] = []

    if sources:
        count = len(sources)
        if count == 1:
            parts.append("searched 1 web source")
        else:
            parts.append(f"searched {count} web sources")

    if generated_images:
        count = len(generated_images)
        if count == 1:
            parts.append("generated 1 image")
        else:
            parts.append(f"generated {count} images")

    return ", ".join(parts) if parts else None


def _add_tool_usage(metadata: MessageMetadata, msg: Message) -> None:
    """Add which tools an assistant message used, a summary and the pages it read."""
    tools_used = infer_tools_used(msg.sources, msg.generated_images)
    if tools_used:
        metadata["tools_used"] = tools_used

    tool_summary = format_tool_summary(msg.sources, msg.generated_images)
    if tool_summary:
        metadata["tool_summary"] = tool_summary

    tool_digest = format_tool_digest(msg.sources)
    if tool_digest:
        metadata["tool_digest"] = tool_digest


def _add_answer_context(metadata: MessageMetadata, msg: Message) -> None:
    """Add an assistant message's artifacts, research round and grounding."""
    if msg.artifacts:
        metadata["artifacts"] = "; ".join(
            f"{a['id']} v{a['version']} '{a['title']}'" for a in msg.artifacts
        )

    if msg.topic_notes:
        metadata["note_ids"] = [n["id"] for n in msg.topic_notes]

    run = (msg.research or {}).get("run")
    if run:
        items = "; ".join(run.get("sub_questions") or [])
        metadata["research"] = f"deep research round {run.get('round', 1)}: {items}"

    grounding = format_grounding_context(msg.annotations)
    if grounding:
        metadata["grounding"] = grounding
    # For the grounding check only (not serialized into MSG_CONTEXT)
    verified = verified_claims(msg.annotations, msg.sources)
    if verified:
        metadata["verified_claims"] = verified


def _add_tool_outputs(metadata: MessageMetadata, msg: Message, latest: bool) -> None:
    """Add an assistant message's tool outputs, counting their tools as used.

    The latest reply's digest is rendered in full: a stopped turn saved a
    larger one for the Continue that follows it (tool_outputs.STOPPED_*).
    """
    tool_outputs = format_tool_outputs(msg.tool_outputs, full=latest)
    if not tool_outputs:
        return
    metadata["tool_outputs"] = tool_outputs
    used = list(metadata.get("tools_used") or [])
    for output in msg.tool_outputs or []:
        if output["tool"] != "…" and output["tool"] not in used:
            used.append(output["tool"])
    metadata["tools_used"] = used


def _add_role_metadata(metadata: MessageMetadata, msg: Message, latest: bool = False) -> None:
    """Add the metadata specific to the message's role."""
    # Uploads and the agent's own outputs (code files, generated images) alike:
    # "make that image darker" needs the id of what the agent made
    files = format_file_metadata(msg)
    if files:
        metadata["files"] = files
    if msg.role.value == "assistant":
        _add_tool_usage(metadata, msg)
        _add_answer_context(metadata, msg)
        _add_tool_outputs(metadata, msg, latest)


def enrich_history(messages: list[Message]) -> list[dict[str, Any]]:
    """Enrich conversation history with temporal context and metadata.

    Args:
        messages: List of Message objects from the database

    Returns:
        List of enriched message dicts with metadata
    """
    if not messages:
        return []

    enriched: list[dict[str, Any]] = []
    prev_msg: Message | None = None
    # The latest reply renders its full tool outputs (a stopped turn's, for Continue)
    latest_reply = next((m.id for m in reversed(messages) if m.role.value == "assistant"), None)

    for msg in messages:
        # Build base metadata.
        # NOTE: Only stable, message-derived fields go here. A relative time
        # ("5 minutes ago") would be recomputed against `now` every turn,
        # changing each historical message's serialized bytes and defeating
        # Gemini's implicit prefix caching of the history. The model can derive
        # elapsed time from the absolute `timestamp` plus the current time
        # provided in the dynamic context block.
        metadata: MessageMetadata = {
            "timestamp": format_timestamp(msg.created_at),
        }

        # Check for session gap
        if prev_msg is not None:
            gap = detect_session_gap(prev_msg, msg)
            if gap is not None:
                metadata["session_gap"] = format_session_gap(gap)

        _add_role_metadata(metadata, msg, latest=msg.id == latest_reply)

        enriched.append(
            {
                # Never sent: it tells the compaction which messages a summary covers
                "id": msg.id,
                "role": msg.role.value,
                "content": msg.content,
                "metadata": metadata,
            }
        )

        prev_msg = msg

    return enriched
