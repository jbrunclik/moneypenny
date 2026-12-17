"""The deep-research report: Pro writes it from digests, the board and pages.

The report carries no citation markers - the grounding check numbers its claims
afterwards against the same numbered pages. A small Flash call then extracts
follow-up questions for the next round (no heading to parse, any language).
"""

from collections.abc import Iterator
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from src.agent.chat_model import create_chat_model
from src.agent.content import extract_text_content
from src.agent.deep_research.board import ResearchBoard, agent_label
from src.agent.deep_research.plan import DeepResearchPlan
from src.agent.deep_research.subagent import ItemResult
from src.agent.prompt_texts.deep_research import (
    FOLLOWUP_PROMPT,
    FOLLOWUP_REPORT_RULES,
    REPORT_PROMPT,
)
from src.agent.source_pages import SourcePage
from src.agent.tools.web_content import wrap_untrusted_content
from src.agent.turn_usage import TokenTotals
from src.config import Config
from src.services.model_provider import resolve
from src.utils.logging import get_logger

logger = get_logger(__name__)

_UNTRUSTED_MARK = "[UNTRUSTED WEB CONTENT"


class FollowUps(BaseModel):
    """Follow-up research questions for the next round."""

    could_change_recommendation: bool = Field(
        description="Whether more web research could change what the report recommends"
    )
    questions: list[str] = Field(default_factory=list, description="1-4 questions, or none")


def _page_block(number: int, page: SourcePage) -> str:
    text = (
        page.text
        if page.text.startswith(_UNTRUSTED_MARK)
        else wrap_untrusted_content(page.text, page.url)
    )
    return f"[{number}] {page.title} ({page.url})\n{text}"


def _read_label(status: str, result: ItemResult | None) -> str:
    """Status plus pages read: a digest from no page is unverified (snippets or memory)."""
    n = len(result.pages) if result else 0
    if n == 0:
        return f"{status}, no pages read"
    return f"{status}, {n} {'page' if n == 1 else 'pages'} read"


def _items_block(plan: DeepResearchPlan, results: list[ItemResult]) -> str:
    by_index = {r.index: r for r in results}
    lines = []
    for i, question in enumerate(plan.sub_questions):
        result = by_index.get(i)
        status = result.status if result else "skipped"
        digest = result.digest.strip() if result and result.digest.strip() else "(no digest)"
        if not (result and result.pages) and digest != "(no digest)":
            # Snippets or memory only: nothing in it can be checked against a page
            digest = "(digest withheld: this agent read no pages, so none of its specifics can be sourced)"
        lines.append(
            f"## Sub-question {i + 1} [{_read_label(status, result)}]: {question}\n{digest}"
        )
    return "\n\n".join(lines)


def report_messages(
    plan: DeepResearchPlan,
    results: list[ItemResult],
    board: ResearchBoard,
    pages: list[SourcePage],
    today: str,
) -> tuple[SystemMessage, HumanMessage]:
    """The writer's input: question, context, digests, board, numbered pages."""
    rules = REPORT_PROMPT.format(today=today, max_words=Config.DEEP_RESEARCH_REPORT_MAX_WORDS)
    if plan.previous_report:
        rules += "\n" + FOLLOWUP_REPORT_RULES
    system = SystemMessage(content=rules)
    board_lines = [
        f"{agent_label(e.agent)} {'lead: ' if e.kind == 'lead' else ''}{e.text}"
        for e in board.entries()
    ]
    parts = [
        f"QUESTION: {plan.question}",
        f"ABOUT THE USER: {plan.context or '(nothing specific)'}",
    ]
    if plan.previous_report:
        parts.append(f"EARLIER ROUND'S REPORT (build on it):\n{plan.previous_report}")
    parts += [
        f"AGENT DIGESTS:\n{_items_block(plan, results)}",
        "SHARED BY THE AGENTS:\n"
        + wrap_untrusted_content("\n".join(board_lines) or "(nothing)", "the research agents"),
        "PAGES:\n" + "\n\n".join(_page_block(i, p) for i, p in enumerate(pages, 1)),
    ]
    return system, HumanMessage(content="\n\n".join(parts))


def writer_model(model_id: str | None = None) -> BaseChatModel:
    """The report writer: the writer role's model, or the given fallback,
    at the writer's reasoning effort either way."""
    return create_chat_model(model_id or resolve("writer"), with_tools=False, role="writer")


def stream_report(messages: Any, model: Any, totals: TokenTotals) -> Iterator[str]:
    """Text chunks of the report; usage is added to totals."""
    for chunk in model.stream(messages):
        totals.add_from(chunk)
        text = extract_text_content(chunk.content)
        if text:
            yield text


def extract_followups(report: str, plan: DeepResearchPlan) -> tuple[list[str], dict[str, int]]:
    """The follow-up questions that could change the report's recommendation
    (usually none after a round that changed nothing), and the call's usage.

    ([], {}) on any failure.
    """
    earlier = plan.previous_report
    try:
        llm = create_chat_model(
            resolve("standard"),
            with_tools=False,
            temperature=0,
            thinking_level=Config.DEEP_RESEARCH_FOLLOWUP_THINKING_LEVEL,
            role="standard",
        )
        out = llm.with_structured_output(FollowUps, include_raw=True).invoke(
            FOLLOWUP_PROMPT.format(
                question=plan.question,
                earlier_note=f" (round {plan.round} on it)" if earlier else "",
                earlier=f"\nEARLIER ROUND'S REPORT:\n{earlier}\n" if earlier else "",
                report=report,
            )
        )
    except Exception:
        logger.warning("Deep research follow-up extraction failed", exc_info=True)
        return [], {}
    totals = TokenTotals()
    if isinstance(out, dict) and out.get("raw") is not None:
        totals.add_from(out["raw"])
    usage = {
        "input_tokens": totals.input_tokens,
        "output_tokens": totals.output_tokens,
        "cached_input_tokens": totals.cached_tokens,
    }
    parsed = out.get("parsed") if isinstance(out, dict) else None
    questions: list[str] = []
    if isinstance(parsed, FollowUps) and parsed.could_change_recommendation:
        questions = parsed.questions
    cleaned = [q.strip() for q in questions if q.strip()]
    return cleaned[: Config.DEEP_RESEARCH_MAX_SUB_QUESTIONS], usage
