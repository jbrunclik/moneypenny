"""Tool calls that stream in pieces, put back together.

OpenAI streams a call's id and name first and then its arguments in pieces, so
a turn's chunks hold a call with no arguments followed by nameless fragments.
Gemini sends each call complete. The one assembler serves both readers: the
live trace (a call's detail, once its arguments are complete) and the save
step, which reads a deep research offer, a chat's facts and title, image
prompts and read pages off the calls.
"""

import json
from dataclasses import dataclass

from langchain_core.messages import AIMessageChunk, BaseMessage
from langchain_core.messages.tool import tool_call


@dataclass
class StreamedCall:
    id: str
    name: str
    args_text: str
    # Set once args_text is complete JSON
    args: dict[str, object] | None = None


def _parsed_args(text: str) -> dict[str, object] | None:
    """The args object once ``text`` is complete JSON, else None."""
    try:
        args = json.loads(text)
    except ValueError:
        return None
    return args if isinstance(args, dict) else None


class CallAssembler:
    """Collects one turn's streamed calls from its chunks, in order."""

    def __init__(self) -> None:
        self._calls: dict[str, StreamedCall] = {}
        # By chunk index, all a later piece carries; an id starts a new call
        # there (indices restart every model round)
        self._open: dict[int, StreamedCall] = {}

    def add(self, chunk: AIMessageChunk) -> list[StreamedCall]:
        """Take the chunk's pieces; the calls a later piece just completed."""
        completed: list[StreamedCall] = []
        for piece in chunk.tool_call_chunks:
            index, text = piece.get("index"), piece.get("args") or ""
            if index is None:
                continue
            if call_id := piece.get("id"):
                call = StreamedCall(call_id, piece.get("name") or "", text, _parsed_args(text))
                self._calls[call_id] = self._open[index] = call
                continue
            open_call = self._open.get(index)
            if open_call is None or open_call.args is not None:
                continue
            open_call.args_text += text
            open_call.args = _parsed_args(open_call.args_text)
            if open_call.args is not None:
                completed.append(open_call)
        return completed

    def with_whole_calls(self, messages: list[BaseMessage]) -> list[BaseMessage]:
        """The messages with each call complete on the chunk it began in."""
        return [self._whole(m) if isinstance(m, AIMessageChunk) else m for m in messages]

    def _whole(self, chunk: AIMessageChunk) -> AIMessageChunk:
        began = [self._calls.get(piece.get("id") or "") for piece in chunk.tool_call_chunks]
        whole = {c.id: c.args for c in began if c and c.args is not None}
        if not whole:
            return chunk
        rest = [c for c in chunk.tool_calls if c["id"] not in whole]
        rebuilt = [tool_call(name=self._calls[i].name, args=a, id=i) for i, a in whole.items()]
        return chunk.model_copy(update={"tool_calls": [*rest, *rebuilt]})
