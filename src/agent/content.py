"""Content extraction utilities for chat agent responses.

This module handles extracting text, thinking content, and structured metadata
from various response formats (strings, dicts, lists).
"""

import functools
import json
import re
from pathlib import Path
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage
from langdetect.detector_factory import PROFILES_DIRECTORY, DetectorFactory
from langdetect.lang_detect_exception import LangDetectException

from src.config import Config
from src.utils.logging import get_logger
from src.utils.threat_patterns import find_injection

logger = get_logger(__name__)


def _text_part(part: Any) -> str | None:
    """The text of one list part, or None for metadata parts ('extras', 'signature', ...)."""
    if isinstance(part, str):
        return part
    if not isinstance(part, dict):
        return None
    if part.get("type") == "text":
        return str(part.get("text", ""))
    # OpenAI Responses: a refusal is the reply (Dec 9 2026 review: it was dropped)
    if part.get("type") == "refusal":
        return str(part.get("refusal", ""))
    if "text" in part and "type" not in part:
        return str(part["text"])
    return None


def extract_text_content(content: str | list[Any] | dict[str, Any]) -> str:
    """Extract text from message content, handling various formats from Gemini."""
    if isinstance(content, str):
        return content

    # Handle dict format (e.g., {'type': 'text', 'text': '...'})
    if isinstance(content, dict):
        if content.get("type") == "text":
            return str(content.get("text", ""))
        # If it has a 'text' key directly, use that
        if "text" in content:
            return str(content["text"])
        # Otherwise skip non-text content
        return ""

    # Handle list format from Gemini (e.g., [{'type': 'text', 'text': '...'}])
    if isinstance(content, list):
        return "".join(text for part in content if (text := _text_part(part)) is not None)

    return str(content)


def _thinking_part(part: dict[str, Any]) -> str | None:
    """The thinking text of a part, or None when the part is not a thought."""
    # Old format: {'thought': true, 'text': '...'}
    if part.get("thought"):
        return str(part.get("text", ""))
    # Gemini format: {'type': 'thinking', 'thinking': '...'}
    if part.get("type") == "thinking":
        return str(part.get("thinking", ""))
    # OpenAI Responses format: {'type': 'reasoning', 'summary': [{'text': '...'}]}
    if part.get("type") == "reasoning":
        summary = part.get("summary") or []
        return "".join(str(s.get("text", "")) for s in summary if isinstance(s, dict))
    return None


def _split_thinking_parts(content: list[Any]) -> tuple[str | None, str]:
    """Separate thought parts from regular text parts of list content."""
    thinking_parts = []
    text_parts = []
    for part in content:
        thinking = _thinking_part(part) if isinstance(part, dict) else None
        if thinking is not None:
            thinking_parts.append(thinking)
        elif (text := _text_part(part)) is not None:
            text_parts.append(text)
    return ("".join(thinking_parts) if thinking_parts else None), "".join(text_parts)


def extract_thinking_and_text(
    content: str | list[Any] | dict[str, Any],
) -> tuple[str | None, str]:
    """Extract thinking content and regular text from message content.

    Gemini thinking models return content with parts that have 'thought': true.

    Args:
        content: The message content (string, dict, or list of parts)

    Returns:
        Tuple of (thinking_text, regular_text)
        - thinking_text: The model's reasoning/thinking (None if not present)
        - regular_text: The regular response text
    """
    if isinstance(content, str):
        return None, content

    # Handle dict format
    if isinstance(content, dict):
        thinking = _thinking_part(content)
        if thinking is not None:
            return thinking, ""
        if content.get("type") == "text":
            return None, str(content.get("text", ""))
        if "text" in content:
            return None, str(content["text"])
        return None, ""

    # Handle list format - separate thought parts from regular text parts
    if isinstance(content, list):
        return _split_thinking_parts(content)

    return None, str(content)


# Pattern to match Gemini's tool call JSON format that sometimes leaks into response text
# This happens when the model outputs the tool call description as text alongside the actual tool call
# Format: {"action": "tool_name", "action_input": "..."} or {"action": "tool_name", "action_input": {...}}
# Note: Properly handles escaped quotes in string values. For object values, matches balanced braces
# up to 2 levels deep (sufficient for typical tool call artifacts like {"prompt": "..."}).
# The pattern is specific enough (requires "action" and "action_input" keys) to avoid false matches.
TOOL_CALL_JSON_PATTERN = re.compile(
    r'\n*\{\s*"action":\s*"(?:[^"\\]|\\.)+"\s*,\s*"action_input":\s*(?:"(?:[^"\\]|\\.)*"|\{(?:[^{}]|\{[^}]*\})*\})\s*\}',
    re.DOTALL,
)


# The model sometimes echoes the <!-- MSG_CONTEXT: {...} --> prefix it sees on
# history messages; the streaming path strips it, so it is not answer text.
ECHOED_MSG_CONTEXT_PATTERN = re.compile(r"<!--\s*MSG_CONTEXT:.*?-->", re.DOTALL)


def strip_echoed_msg_context(text: str) -> str:
    """Remove echoed MSG_CONTEXT comments from model output."""
    return ECHOED_MSG_CONTEXT_PATTERN.sub("", text)


def clean_tool_call_json(response: str) -> str:
    """Remove tool call JSON artifacts that sometimes leak into LLM response text.

    Gemini may output tool call descriptions as text alongside actual function calls.
    This removes those JSON blocks to keep only natural language content.

    Args:
        response: The LLM response text

    Returns:
        Response with tool call JSON removed
    """
    return TOOL_CALL_JSON_PATTERN.sub("", response).strip()


# normalized_finish_reason (both providers) -> what to tell the user
_CUT_SHORT = {
    "length": "it reached its length limit",
    "content_filter": "its safety filter stopped it",
    "refusal": "its safety filter stopped it",
}


def cut_short_note(messages: list[BaseMessage]) -> str | None:
    """A line telling the user the last reply was cut off by the provider, or None.

    Dec 9 2026 review: an OpenAI reply ended by the output filter or the length
    limit, and Gemini's MAX_TOKENS / SAFETY, were saved as if whole."""
    last = next((m for m in reversed(messages) if isinstance(m, AIMessage)), None)
    reason = last.response_metadata.get("normalized_finish_reason") if last else None
    why = _CUT_SHORT.get(str(reason)) if reason else None
    if why is None:
        return None
    logger.warning("Reply cut short by the provider", extra={"reason": reason})
    return f"\n\n_(The AI provider cut this reply off: {why}.)_"


def final_response_text(messages: list[BaseMessage]) -> str:
    """Text of the last AI message with actual (non-tool-call) content."""
    for msg in reversed(messages):
        if isinstance(msg, AIMessage):
            text_content = extract_text_content(msg.content)
            if msg.tool_calls and not text_content:
                continue
            text_content = clean_tool_call_json(text_content)
            if text_content:
                return text_content
    return ""


def strip_full_result_from_tool_content(content: str) -> str:
    """Strip the _full_result field from tool result JSON to avoid sending large data to LLM.

    The generate_image tool returns image data in a _full_result field that should be
    extracted server-side but not sent back to the LLM (to avoid ~650K tokens of base64).

    Args:
        content: The tool result content (JSON string)

    Returns:
        The content with _full_result removed, or original content if not JSON
    """
    try:
        data = json.loads(content)
        if isinstance(data, dict) and "_full_result" in data:
            # Remove the _full_result field before sending to LLM
            data_for_llm = {k: v for k, v in data.items() if k != "_full_result"}
            return json.dumps(data_for_llm)
        return content
    except json.JSONDecodeError, TypeError:
        return content


# ============ Structured Metadata Extraction ============
# These functions replace the old text-based <!-- METADATA: --> parsing.
# Metadata is now extracted from tool calls and tool results, and deterministic
# server-side analysis. Memory operations are NOT extracted here - manage_memory
# performs its own writes and reports the outcome to the model.


@functools.cache
def _language_factory(languages: tuple[str, ...]) -> DetectorFactory:
    """A langdetect factory holding only `languages`' profiles, built once per worker.

    langdetect's own `detect` loads all 55 profiles (~55 MB per worker).
    """
    factory = DetectorFactory()
    factory.load_json_profile(
        [(Path(PROFILES_DIRECTORY) / code).read_text(encoding="utf-8") for code in languages]
    )
    return factory


def detect_response_language(text: str) -> str | None:
    """Detect the language of a response using langdetect.

    Args:
        text: The response text to analyze

    Returns:
        ISO 639-1 language code (e.g., "en", "cs") or None if detection fails
    """
    if not text or len(text.strip()) < 10:
        return None

    try:
        detector = _language_factory(tuple(Config.LANGDETECT_LANGUAGES)).create()
        detector.append(text)
        lang = detector.detect()
        # langdetect returns codes like "en", "cs", "zh-cn" etc.
        # Normalize to 2-char ISO 639-1
        return str(lang).lower().split("-")[0][:2]
    except LangDetectException:
        # Raised for short/ambiguous text (unknown languages are rejected at startup)
        return None


def extract_image_prompts_from_messages(messages: list[BaseMessage]) -> list[dict[str, str]]:
    """Extract image generation prompts from generate_image tool calls in message history.

    Scans AIMessage tool_calls for generate_image calls and returns the prompts used.

    Args:
        messages: List of LangChain messages from the graph result

    Returns:
        List of dicts with "prompt" key, e.g. [{"prompt": "a sunset over mountains"}]
    """
    prompts: list[dict[str, str]] = []
    for msg in messages:
        if isinstance(msg, AIMessage) and msg.tool_calls:
            for tc in msg.tool_calls:
                if tc.get("name") == "generate_image":
                    prompt = tc.get("args", {}).get("prompt")
                    if prompt:
                        prompts.append({"prompt": prompt})
    return prompts


# Source chips per turn: pages actually read, else the top search results
def extract_read_sources(messages: list[BaseMessage]) -> list[dict[str, str]]:
    """Source chips for a turn: the pages it read, numbered as in turn_pages().

    See src/agent/source_pages.py for which pages count as read.
    """
    from src.agent.source_pages import turn_pages  # noqa: PLC0415 - cycle: source_pages imports this module

    return [{"title": p.title, "url": p.url} for p in turn_pages(messages)]


def _set_fact(edits: dict[str, str | None], key: str, text: str) -> None:
    """Record a fact set, unless it reads as a prompt injection: facts are
    injected into every later turn of the conversation."""
    # Key and text apart: a prefix would break the line-anchored markup rule
    if reason := find_injection(key) or find_injection(text):
        logger.warning("Conversation fact dropped", extra={"key": key[:40], "reason": reason})
        return
    edits[key] = text


def extract_fact_edits(messages: list[BaseMessage]) -> tuple[list[tuple[str, str]], list[str]]:
    """The turn's record_conversation_facts edits as (sets, removes).

    Every call of the turn counts, in order: a later set of a key replaces an
    earlier one, and a later remove cancels an earlier set of that key.
    """
    edits: dict[str, str | None] = {}
    for msg in messages:
        if not isinstance(msg, AIMessage) or not msg.tool_calls:
            continue
        for tc in msg.tool_calls:
            if tc.get("name") != "record_conversation_facts":
                continue
            args = tc.get("args") or {}
            for key in args.get("remove") or []:
                edits[str(key)] = None
            for fact in args.get("set") or []:
                if isinstance(fact, dict) and fact.get("key") and fact.get("text"):
                    _set_fact(edits, str(fact["key"]), str(fact["text"]))
    sets = [(key, text) for key, text in edits.items() if text is not None]
    return sets, [key for key, text in edits.items() if text is None]


def extract_conversation_title(messages: list[BaseMessage]) -> str | None:
    """Extract the title arg from the turn's set_conversation_title calls.

    The agent retitles a conversation when its scope has drifted from the
    current title. This is an extract-only tool: the args
    are read straight off the AIMessage tool calls. When a multi-step turn
    retitles more than once, the last call wins.

    Args:
        messages: List of LangChain messages from the graph result

    Returns:
        The cleaned title (quotes stripped, clamped to TITLE_MAX_LENGTH),
        or None when the tool wasn't called or the title was blank.
    """
    title: str | None = None
    for msg in messages:
        if not isinstance(msg, AIMessage) or not msg.tool_calls:
            continue
        for tc in msg.tool_calls:
            if tc.get("name") != "set_conversation_title":
                continue
            candidate = str(tc.get("args", {}).get("title", "")).strip().strip("\"'").strip()
            if candidate:
                title = candidate

    if title is None:
        return None
    if len(title) > Config.TITLE_MAX_LENGTH:
        title = title[: Config.TITLE_TRUNCATE_LENGTH] + "..."
    return title
