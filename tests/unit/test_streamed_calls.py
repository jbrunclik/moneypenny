"""A tool call streamed in pieces (OpenAI) is whole again when the turn is saved.

Dec 17 2026: the pieces were kept as they came, the first with the tool's name
and no arguments. Everything read off the calls at the save was lost on OpenAI
models: a deep research offer (no card), a chat's facts, its title.
"""

from typing import Any

import pytest
from langchain_core.messages import AIMessageChunk, BaseMessage, ToolMessage
from langchain_core.messages.tool import ToolCallChunk

from src.agent.content import extract_conversation_title, extract_fact_edits
from src.agent.deep_research.offer import extract_offer
from src.agent.stream_events import StreamEventProcessor
from src.agent.turn_usage import tool_telemetry


def _pieces(call_id: str, name: str, args: str, index: int = 0, size: int = 7) -> list[BaseMessage]:
    """One call as OpenAI streams it: id and name first, then pieces of args.
    The first chunk carries the response's id, the others the run's."""
    chunks = [ToolCallChunk(name=name, args="", id=call_id, index=index)]
    chunks += [
        ToolCallChunk(name=None, args=args[i : i + size], id=None, index=index)
        for i in range(0, len(args), size)
    ]
    return [
        AIMessageChunk(content="", id="run-1" if i else "resp_1", tool_call_chunks=[chunk])
        for i, chunk in enumerate(chunks)
    ]


def _saved(chunks: list[BaseMessage]) -> list[BaseMessage]:
    """The messages the save step gets after streaming these."""
    processor = StreamEventProcessor([])
    for chunk in chunks:
        list(processor.process("messages", (chunk, {"langgraph_node": "chat"})))
    final: dict[str, Any] = list(processor.finish(0.0))[-1]
    messages: list[BaseMessage] = final["result_messages"]
    return messages


OFFER = '{"question": "Is it safe?", "context": "Home, two pets", "sub_questions": ["Which?", "How much?"], "run_now": true}'


def test_a_deep_research_offer_is_read() -> None:
    messages = _saved(
        [
            *_pieces("c1", "propose_deep_research", OFFER),
            ToolMessage("Offer recorded.", tool_call_id="c1", name="propose_deep_research"),
            AIMessageChunk(content="The plan is below.", id="run-2"),
        ]
    )
    offer = extract_offer(messages)
    assert offer is not None
    assert offer["sub_questions"] == ["Which?", "How much?"]
    assert tool_telemetry(messages)[1] == 1


def test_parallel_calls_and_a_later_round_keep_their_own() -> None:
    first = _pieces("c1", "set_conversation_title", '{"title": "Diffusers"}', index=0)
    second = _pieces(
        "c2", "record_conversation_facts", '{"set": [{"key": "pets", "text": "Two"}]}', 1
    )
    interleaved = [chunk for pair in zip(first, second, strict=False) for chunk in pair]
    interleaved += second[len(first) :] + first[len(second) :]
    messages = _saved(
        [
            *interleaved,
            ToolMessage("ok", tool_call_id="c1", name="set_conversation_title"),
            ToolMessage("ok", tool_call_id="c2", name="record_conversation_facts"),
            *_pieces("c3", "set_conversation_title", '{"title": "Safe diffusers"}', index=0),
        ]
    )
    assert extract_conversation_title(messages) == "Safe diffusers"
    assert extract_fact_edits(messages) == ([("pets", "Two")], [])


def test_a_call_cut_off_midway_is_left_alone() -> None:
    messages = _saved(_pieces("c1", "set_conversation_title", '{"title": "Half'))
    assert extract_conversation_title(messages) in (None, "Half")


def test_a_call_sent_whole_stays_as_it_was() -> None:
    whole = AIMessageChunk(
        content="",
        id="run-1",
        tool_call_chunks=[
            ToolCallChunk(
                name="set_conversation_title", args='{"title": "Whole"}', id="c1", index=0
            )
        ],
    )
    assert extract_conversation_title(_saved([whole])) == "Whole"


def test_an_offer_that_cannot_be_filed_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    call = {"name": "propose_deep_research", "args": {}, "id": "c1", "type": "tool_call"}
    with caplog.at_level("WARNING"):
        assert extract_offer([AIMessageChunk(content="", tool_calls=[call])]) is None
    assert "Deep research offer dropped" in caplog.text
