"""Graph stream -> client output translation for ChatAgent's streaming turns.

StreamEventProcessor (ChatAgent.stream_chat_events) consumes the
(mode, payload) pairs of a LangGraph stream(stream_mode=["messages",
"custom"]) and yields the structured events the SSE layer forwards
(thinking, tool_start/tool_end, token, retry, final), while accumulating the
turn's response text, tool results, messages and token usage.
"""

import json
import time
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessageChunk, BaseMessage, ToolMessage

from src.agent.artifact_refs import artifact_ref_from_tool_content
from src.agent.content import (
    clean_tool_call_json,
    cut_short_note,
    extract_thinking_and_text,
)
from src.agent.graph_state import CHAT_NODE_NAME
from src.agent.tool_display import TOOL_METADATA, extract_tool_detail
from src.agent.turn_usage import TokenTotals, build_usage_info
from src.utils.logging import get_logger

logger = get_logger(__name__)

_MSG_CONTEXT_MARKER = "<!-- MSG_CONTEXT:"
_END_MARKER = "-->"


def _partial_suffix(text: str, marker: str) -> str:
    """Longest proper prefix of marker that text ends with ("" if none)."""
    for i in range(len(marker) - 1, 0, -1):
        if text.endswith(marker[:i]):
            return marker[:i]
    return ""


class MsgContextFilter:
    """Strips echoed <!-- MSG_CONTEXT: ... --> blocks from streamed text.

    The model occasionally echoes the history metadata prefix. A block may
    span several chunks and either marker may be split across a chunk
    boundary, so a partial marker at a chunk's end is held back as carryover
    until the next chunk decides what it was.
    """

    def __init__(self) -> None:
        # Inside an echoed MSG_CONTEXT block (spans multiple chunks)
        self.in_msg_context = False
        # Carryover buffer for cross-chunk boundary marker detection
        self.carryover = ""

    def feed(self, text_content: str) -> str:
        """Return the displayable part of a chunk's text ("" for none)."""
        # Prepend any carryover from previous chunk for marker detection
        if self.carryover:
            text_content = self.carryover + text_content
            self.carryover = ""

        # Check if we're currently inside a MSG_CONTEXT block
        if self.in_msg_context:
            if _END_MARKER not in text_content:
                # Still inside MSG_CONTEXT block - check for partial end marker
                self.carryover = _partial_suffix(text_content, _END_MARKER)
                return ""
            # Block ended - extract content after it
            end_pos = text_content.find(_END_MARKER)
            text_content = text_content[end_pos + 3 :].lstrip()
            self.in_msg_context = False
            logger.info("MSG_CONTEXT block ended (multi-chunk)")
            if not text_content:
                return ""

        # Check if MSG_CONTEXT starts in this chunk
        if _MSG_CONTEXT_MARKER in text_content:
            return self._strip_block_start(text_content)

        # Check if MSG_CONTEXT marker might be split at chunk boundary
        partial = _partial_suffix(text_content, _MSG_CONTEXT_MARKER)
        if partial:
            self.carryover = partial
            text_content = text_content[: -len(partial)]
        return text_content

    def _strip_block_start(self, text_content: str) -> str:
        """Handle a chunk in which a MSG_CONTEXT block starts."""
        marker_pos = text_content.find(_MSG_CONTEXT_MARKER)
        # Check if block completes in this chunk
        end_pos = text_content.find(_END_MARKER, marker_pos)
        if end_pos != -1:
            # Complete block in one chunk - strip it
            before = text_content[:marker_pos]
            after = text_content[end_pos + 3 :]
            text_content = (before + after).strip()
            logger.info(
                "Stripped echoed MSG_CONTEXT from output",
                extra={"remaining_len": len(text_content)},
            )
            return text_content
        # Block starts but doesn't end - check for partial end marker
        self.carryover = _partial_suffix(text_content[marker_pos:], _END_MARKER)
        self.in_msg_context = True
        logger.info("MSG_CONTEXT block started (will span chunks)")
        return text_content[:marker_pos].rstrip()


@dataclass
class _StreamedCall:
    """A tool call's args as they stream in, until they parse."""

    name: str
    args_text: str
    done: bool


def _parsed_args(text: str) -> dict[str, object] | None:
    """The args object once ``text`` is complete JSON, else None."""
    try:
        args = json.loads(text)
    except ValueError:
        return None
    return args if isinstance(args, dict) else None


class StreamEventProcessor:
    """Accumulates one streamed turn and yields its client events."""

    def __init__(self, messages: list[BaseMessage]) -> None:
        # Accumulate full response text
        self.full_response = ""
        # Capture tool results for server-side extraction
        self.tool_results: list[dict[str, Any]] = []
        # Collect all messages for metadata tool arg extraction
        self.all_messages: list[BaseMessage] = list(messages)
        self.totals = TokenTotals()
        self.chunk_count = 0
        # Track active tool calls by tool_call_id (NOT name: two parallel calls
        # to the same tool must emit separate tool_start/tool_end events)
        self.pending_tool_calls: set[str] = set()
        # Calls whose args stream in pieces (OpenAI), by chunk index: the
        # first piece (id + name) sends tool_start without detail; the
        # detail goes out as tool_detail once the args are complete
        self.streamed_calls: dict[int, _StreamedCall] = {}
        # Accumulate thinking text across chunks
        self.accumulated_thinking = ""
        # Track token yields for debugging
        self.token_yield_count = 0
        # When the first reply text went to the client (turn_timing)
        self.first_token_at: float | None = None
        # Why the turn stopped early (chat_node writes it with the final reply)
        self.stopped_by: str | None = None
        self.msg_context = MsgContextFilter()

    def process(self, mode: str, event: Any) -> Iterator[dict[str, Any]]:
        """Events for one (mode, payload) pair from the graph stream."""
        if mode == "custom":
            if isinstance(event, dict) and event.get("type") == "retry":
                yield {
                    "type": "retry",
                    "attempt": event.get("attempt"),
                    "max_retries": event.get("max_retries"),
                }
            elif isinstance(event, dict) and event.get("type") == "turn_stop":
                # Turn budgets (chat_node._tell_the_stream): usage_info carries it
                yield from self._turn_stop(event)
            elif isinstance(event, dict) and event.get("type") == "model_fallback":
                # The other model tier took over (chat_node.chat_node); client notes it
                yield {"type": "model_fallback", "to": event.get("to")}
            return
        # Guard clause: a non-tuple event must not fall through to the
        # processing below with an unbound/stale message_chunk
        if not (isinstance(event, tuple) and len(event) >= 1):
            return
        message_chunk = event[0]
        event_meta = event[1] if len(event) >= 2 and isinstance(event[1], dict) else {}
        source_node = event_meta.get("langgraph_node", "")

        # Capture tool messages (results from tool execution)
        if isinstance(message_chunk, ToolMessage):
            yield from self._tool_message(message_chunk)
            return

        # Process AI message chunks
        if isinstance(message_chunk, AIMessageChunk):
            yield from self._ai_chunk(message_chunk, source_node)

    def _turn_stop(self, event: dict[str, object]) -> Iterator[dict[str, object]]:
        """The final reply's changes the chunks did not carry: its dropped tool
        calls end (they never run, nor count as made) and an empty reply gets
        the fallback line."""
        self.stopped_by = str(event.get("reason"))
        ids = event.get("dropped")
        dropped = {str(i) for i in ids} if isinstance(ids, list) else set()
        if dropped:
            yield from self._drop_tool_calls(dropped)
        fallback = event.get("fallback")
        if isinstance(fallback, str) and fallback:
            text = f"\n\n{fallback}" if self.full_response.strip() else fallback
            self.full_response += text
            self.token_yield_count += 1
            yield {"type": "token", "text": text}

    def _drop_tool_calls(self, dropped: set[str]) -> Iterator[dict[str, object]]:
        names: dict[str, str] = {}
        kept: list[BaseMessage] = []
        for message in self.all_messages:
            if isinstance(message, AIMessageChunk) and message.tool_calls:
                names.update({c["id"]: c["name"] for c in message.tool_calls if c["id"]})
                calls = [c for c in message.tool_calls if c["id"] not in dropped]
                chunks = [c for c in message.tool_call_chunks if c.get("id") not in dropped]
                message = message.model_copy(
                    update={"tool_calls": calls, "tool_call_chunks": chunks}
                )
            kept.append(message)
        self.all_messages = kept
        for call_id in dropped & self.pending_tool_calls:
            self.pending_tool_calls.discard(call_id)
            yield {"type": "tool_end", "tool": names.get(call_id, "")}

    def _tool_message(self, message_chunk: ToolMessage) -> Iterator[dict[str, Any]]:
        self.tool_results.append(
            {
                "type": "tool",
                "content": message_chunk.content,
            }
        )
        self.all_messages.append(message_chunk)
        # Signal tool execution ended (matched by call id)
        tool_call_id = getattr(message_chunk, "tool_call_id", None)
        tool_name = getattr(message_chunk, "name", None)
        if tool_call_id and tool_call_id in self.pending_tool_calls:
            self.pending_tool_calls.discard(tool_call_id)
            if tool_name:
                yield {"type": "tool_end", "tool": tool_name}
            # An artifact version is ready: the client places its frame now
            ref = artifact_ref_from_tool_content(tool_name, message_chunk.content)
            if ref:
                yield {"type": "artifact", **ref}

    def _ai_chunk(
        self, message_chunk: AIMessageChunk, source_node: str
    ) -> Iterator[dict[str, Any]]:
        # Extract usage metadata immediately
        self.chunk_count += 1
        self.totals.add_from(message_chunk)

        # Filter out non-chat node output (plan classifier, plan generation)
        if source_node and source_node != CHAT_NODE_NAME:
            return

        # Collect AIMessage chunks for metadata extraction (chat node only)
        self.all_messages.append(message_chunk)

        # Check for tool calls starting
        if message_chunk.tool_calls or message_chunk.tool_call_chunks:
            yield from self._tool_starts(message_chunk)
            yield from self._streamed_details(message_chunk)
            return

        # Process content
        if message_chunk.content:
            yield from self._content(message_chunk)

    def _tool_starts(self, message_chunk: AIMessageChunk) -> Iterator[dict[str, Any]]:
        """tool_start events for tool calls first seen in this chunk."""
        # Get tool names and args from tool_calls or tool_call_chunks
        # tool_calls has complete args as dict, tool_call_chunks has partial args as string
        if message_chunk.tool_calls:
            yield from self._complete_tool_starts(message_chunk)
        elif message_chunk.tool_call_chunks:
            yield from self._chunk_tool_starts(message_chunk)

    def _streamed_details(self, message_chunk: AIMessageChunk) -> Iterator[dict[str, str]]:
        """tool_detail for a call whose args just became complete JSON."""
        for piece in message_chunk.tool_call_chunks:
            index = piece.get("index")
            if index is None:
                continue
            if piece.get("id"):
                # A new call at this index (indices restart every model round);
                # args complete in this first piece went out with tool_start
                args_text = piece.get("args") or ""
                self.streamed_calls[index] = _StreamedCall(
                    piece.get("name") or "", args_text, _parsed_args(args_text) is not None
                )
                continue
            call = self.streamed_calls.get(index)
            if call is None or call.done:
                continue
            call.args_text += piece.get("args") or ""
            args = _parsed_args(call.args_text)
            if args is None:
                continue
            call.done = True
            detail = extract_tool_detail(call.name, args)
            if detail:
                yield {"type": "tool_detail", "tool": call.name, "detail": detail}

    def _chunk_tool_starts(self, message_chunk: AIMessageChunk) -> Iterator[dict[str, Any]]:
        """tool_start events from tool_call_chunks, which have partial args.

        We just emit tool_start when we see the call id + name (continuation
        chunks carry neither). Details come from tool_calls later.
        """
        for tc_chunk in message_chunk.tool_call_chunks:
            chunk_id: str | None = tc_chunk.get("id")
            chunk_name: str | None = tc_chunk.get("name")
            if chunk_id and chunk_name and chunk_id not in self.pending_tool_calls:
                self.pending_tool_calls.add(chunk_id)
                tool_start_event: dict[str, Any] = {
                    "type": "tool_start",
                    "tool": chunk_name,
                }
                if chunk_name in TOOL_METADATA:
                    tool_start_event["metadata"] = TOOL_METADATA[chunk_name]
                yield tool_start_event

    def _complete_tool_starts(self, message_chunk: AIMessageChunk) -> Iterator[dict[str, Any]]:
        """tool_start events, with their detail, from complete tool_calls."""
        tool_infos: list[tuple[str, str, dict[str, Any]]] = []
        for tool_call in message_chunk.tool_calls:
            tc_id = tool_call.get("id")
            tc_name = tool_call.get("name")
            tc_args = tool_call.get("args", {})
            if tc_id and tc_name is not None and isinstance(tc_args, dict):
                tool_infos.append((tc_id, tc_name, tc_args))

        for tc_id, tool_name, tool_args in tool_infos:
            if tc_id not in self.pending_tool_calls:
                self.pending_tool_calls.add(tc_id)
                # Include relevant detail based on tool type
                tool_event: dict[str, Any] = {
                    "type": "tool_start",
                    "tool": tool_name,
                }
                # Add tool-specific detail (only available from complete tool_calls)
                detail = extract_tool_detail(tool_name, tool_args)
                if detail:
                    tool_event["detail"] = detail
                # Include metadata for frontend display
                if tool_name in TOOL_METADATA:
                    tool_event["metadata"] = TOOL_METADATA[tool_name]
                yield tool_event

    def _content(self, message_chunk: AIMessageChunk) -> Iterator[dict[str, Any]]:
        """thinking/token events for a content-bearing chat chunk."""
        chunk_count = self.chunk_count
        # Debug: Log raw content structure occasionally
        if chunk_count <= 5:
            content_type = type(message_chunk.content).__name__
            content_preview = str(message_chunk.content)[:200]
            logger.debug(
                "Raw chunk content",
                extra={
                    "chunk_number": chunk_count,
                    "content_type": content_type,
                    "content_preview": content_preview,
                },
            )

        # Extract thinking and text separately
        thinking, text_content = extract_thinking_and_text(message_chunk.content)

        # Log extraction for first few chunks to diagnose streaming issues
        if chunk_count <= 3:
            logger.info(
                "Chunk extraction result",
                extra={
                    "chunk_count": chunk_count,
                    "has_thinking": bool(thinking),
                    "thinking_len": len(thinking) if thinking else 0,
                    "has_text": bool(text_content),
                    "text_len": len(text_content) if text_content else 0,
                    "text_preview": text_content[:100] if text_content else None,
                    "raw_type": type(message_chunk.content).__name__,
                },
            )

        # Accumulate thinking content and yield updates
        if thinking:
            self.accumulated_thinking += thinking
            yield {"type": "thinking", "text": self.accumulated_thinking}

        # Process regular text content
        if text_content:
            # Handle echoed MSG_CONTEXT (history context) - may span multiple chunks
            text_content = self.msg_context.feed(text_content)
            # Add to full response and yield token
            self.full_response += text_content
            if text_content:
                if self.first_token_at is None:
                    self.first_token_at = time.monotonic()
                self.token_yield_count += 1
                yield {"type": "token", "text": text_content}

    def finish(
        self, turn_started: float, stop_reason: str | None = None
    ) -> Iterator[dict[str, Any]]:
        """Flush held-back text, then the final event with the turn's totals."""
        # Handle any remaining carryover (wasn't part of a marker)
        carryover = self.msg_context.carryover
        if carryover and not self.msg_context.in_msg_context:
            self.full_response += carryover
            self.token_yield_count += 1
            yield {"type": "token", "text": carryover}
        # A reply the provider cut off says so, live and saved alike
        if note := cut_short_note(self.all_messages):
            self.full_response += note
            yield {"type": "token", "text": note}

        # Apply tool call JSON cleanup to the full response
        clean_content = clean_tool_call_json(self.full_response)

        # Log token streaming summary
        if self.token_yield_count > 0 or len(self.full_response) > 0:
            logger.info(
                "Token streaming summary",
                extra={
                    "token_yield_count": self.token_yield_count,
                    "full_response_length": len(self.full_response),
                    "clean_content_length": len(clean_content),
                    "chunk_count": self.chunk_count,
                },
            )

        usage_info = build_usage_info(
            self.totals,
            self.all_messages,
            round((time.monotonic() - turn_started) * 1000),
            stopped_by=self.stopped_by,
        )

        # Final yield with all accumulated data
        final: dict[str, Any] = {
            "type": "final",
            "content": clean_content,
            "tool_results": self.tool_results,
            "usage_info": usage_info,
            "result_messages": self.all_messages,
        }
        if stop_reason:
            final["stop_reason"] = stop_reason
        yield final
