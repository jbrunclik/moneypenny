"""One deep-research subagent: the delegate loop on one sub-question."""

from dataclasses import dataclass, field
from typing import Any, Literal

from src.agent.agent import ChatAgent
from src.agent.deep_research.board import ResearchBoard, share_finding_tool, wrap_research_tools
from src.agent.prompt_texts.deep_research import DEEP_RESEARCH_SUBAGENT_PROMPT
from src.agent.round_cap import round_cap_override
from src.agent.source_pages import SourcePage, turn_pages
from src.agent.tool_results import get_full_tool_results, set_current_request_id
from src.agent.tools import fetch_url, research, web_search
from src.agent.tools.delegate import in_delegate
from src.config import Config
from src.services.model_provider import resolve

Status = Literal["done", "failed", "skipped", "timed_out"]


@dataclass
class ItemResult:
    index: int
    status: Status
    digest: str
    pages: list[SourcePage] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)


def subagent_model() -> str:
    """The model subagents run on; their spend is priced at it (pipeline.py)."""
    return resolve("fast")


def run_subagent(brief: str, board: ResearchBoard, index: int, request_id: str) -> ItemResult:
    """Research one sub-question. Raises TurnCancelled when its token is cancelled."""
    tools: list[Any] = [
        *wrap_research_tools([research, web_search, fetch_url], board, index),
        share_finding_tool(board, index),
    ]
    set_current_request_id(request_id)
    nested = in_delegate.set(True)  # no delegate_task / propose_deep_research inside
    try:
        with round_cap_override(Config.DEEP_RESEARCH_SUBAGENT_MAX_ROUNDS):
            agent = ChatAgent(
                model_name=subagent_model(),
                with_tools=True,
                tools=tools,
                system_prompt_override=DEEP_RESEARCH_SUBAGENT_PROMPT,
                # The tools are this run's board closures: a memoized graph
                # (keyed by tool names) would run an earlier run's board
                memoize_graph=False,
            )
            text, _tools, usage, messages = agent.chat_batch(text=brief)
    finally:
        in_delegate.reset(nested)
        get_full_tool_results(request_id)  # pops this subagent's tool results
        set_current_request_id(None)
    pages = {p.url: p for p in [*turn_pages(messages), *board.pages_of(index)]}
    return ItemResult(
        index,
        "done",
        text or "",
        list(pages.values()),
        {
            "input_tokens": int(usage.get("input_tokens", 0)),
            "output_tokens": int(usage.get("output_tokens", 0)),
            "cached_input_tokens": int(usage.get("cached_input_tokens", 0)),
        },
    )
