"""A reply the provider cut short says so, and a refusal is not an empty reply.

Dec 9 2026 review: an OpenAI reply stopped by the output filter or the length
limit (status "incomplete") streamed and was saved as if whole; Gemini's
MAX_TOKENS / SAFETY ends went the same way. A Responses "refusal" block was
skipped as metadata, so a refusal saved an empty reply.
"""

from __future__ import annotations

import pytest
from langchain_core.messages import AIMessage

from src.agent.content import cut_short_note, extract_text_content


def _ended(reason: str) -> AIMessage:
    return AIMessage(content="Half a repl", response_metadata={"normalized_finish_reason": reason})


def test_a_length_cut_names_the_length_limit() -> None:
    note = cut_short_note([_ended("length")])
    assert note is not None and "length limit" in note


@pytest.mark.parametrize("reason", ["content_filter", "refusal"])
def test_a_filter_cut_names_the_filter(reason: str) -> None:
    note = cut_short_note([_ended(reason)])
    assert note is not None and "safety filter" in note


@pytest.mark.parametrize("reason", ["stop", "tool_call"])
def test_a_whole_reply_gets_no_note(reason: str) -> None:
    assert cut_short_note([_ended(reason)]) is None


def test_no_reply_no_note() -> None:
    assert cut_short_note([]) is None


def test_a_refusal_block_is_reply_text() -> None:
    content = [{"type": "refusal", "refusal": "I can't help with that."}]
    assert extract_text_content(content) == "I can't help with that."


def test_a_streamed_reply_cut_off_gets_the_note_live_and_saved() -> None:
    from langchain_core.messages import HumanMessage

    from src.agent.stream_events import StreamEventProcessor

    processor = StreamEventProcessor([HumanMessage(content="go"), _ended("content_filter")])
    events = list(processor.finish(0.0))
    tokens = "".join(e["text"] for e in events if e.get("type") == "token")
    [final] = [e for e in events if e.get("type") == "final"]
    assert "safety filter" in tokens
    assert "safety filter" in final["content"]
