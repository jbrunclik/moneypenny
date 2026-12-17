"""A stronger model's second look at claims the grounding check calls contradicted.

"The source says otherwise" is the check's loudest mark, and the light model
was wrong on about 10 of the 12 it saved from Nov 17 to Dec 17 2026: the page
gave the same price, another product, or nothing on the point. A claim the
standard model does not confirm is dropped, never shown as something else.
"""

import time

from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field

from src.agent.prompt_texts.grounding import GROUNDING_CONFIRM_PROMPT
from src.agent.side_models import side_chat_model, waited_on_provider
from src.agent.source_pages import SourcePage
from src.config import Config
from src.constants import GEMINI_MIN_REQUEST_DEADLINE_SECONDS
from src.db.models.dataclasses import ClaimAnnotation
from src.services.side_costs import record_side_cost
from src.utils.clock import local_today
from src.utils.logging import get_logger

logger = get_logger(__name__)

FEATURE = "grounding_confirm"
# Answer text around the claim, enough for the product or place it is about
_CONTEXT_BEFORE_CHARS = 160
_CONTEXT_AFTER_CHARS = 120


class ConfirmedClaim(BaseModel):
    """The second verdict on one claim."""

    item: int
    same_thing: bool = Field(
        description="Claim and passage are about the same thing and the same kind of fact"
    )
    conflict: bool = Field(description="They cannot both be true")
    reason: str = ""


class ConfirmedClaims(BaseModel):
    """The second verdicts, one per item."""

    results: list[ConfirmedClaim]


def _item(number: int, ann: ClaimAnnotation, answer: str, pages: list[SourcePage]) -> str:
    anchor = ann["prefix"] + ann["quote"]
    at = max(answer.find(anchor), 0)
    around = answer[
        max(0, at - _CONTEXT_BEFORE_CHARS) : at + len(anchor) + _CONTEXT_AFTER_CHARS
    ].strip()
    page = pages[ann["source"] - 1]
    published = f", published {page.published}" if page.published else ""
    return (
        f"ITEM {number}\nANSWER, around the claim: …{around}…\nCLAIM: {ann['quote']}\n"
        f"PAGE: {page.title} ({page.url}{published})\nPASSAGE: {ann['source_quote']}"
    )


def _ask(prompt: str) -> ConfirmedClaims | None:
    """One structured call to the standard model. Raises on API errors and timeouts."""
    model_id, model = side_chat_model(
        "standard",
        temperature=0,
        timeout=max(Config.GROUNDING_CONFIRM_TIMEOUT_SECONDS, GEMINI_MIN_REQUEST_DEADLINE_SECONDS),
        max_retries=0,
        provider=waited_on_provider(),
    )
    out = model.with_structured_output(ConfirmedClaims, include_raw=True).invoke(
        [HumanMessage(content=prompt)]
    )
    if not isinstance(out, dict):  # include_raw=True always returns a dict
        return None
    record_side_cost(FEATURE, model_id, out.get("raw"))
    parsed = out.get("parsed")
    return parsed if isinstance(parsed, ConfirmedClaims) else None


def confirm_contradictions(
    annotations: list[ClaimAnnotation], answer: str, pages: list[SourcePage]
) -> list[ClaimAnnotation]:
    """The annotations without the contradicted claims a stronger model does not
    confirm. No answer from it counts as not confirmed."""
    doubted = [a for a in annotations if a["verdict"] == "contradicted"]
    if not doubted:
        return annotations
    started = time.monotonic()
    confirmed: dict[int, str] = {}
    failed = False
    try:
        verdict = _ask(
            GROUNDING_CONFIRM_PROMPT.format(
                today=local_today().isoformat(),
                items="\n\n".join(_item(i, a, answer, pages) for i, a in enumerate(doubted, 1)),
            )
        )
        failed = verdict is None
        for result in verdict.results if verdict else []:
            if result.same_thing and result.conflict:
                confirmed[result.item] = result.reason.strip()
    except Exception:
        failed = True
        logger.warning("Contradicted claims not confirmed", exc_info=True)
    logger.info(
        "Contradicted claims checked again",
        extra={
            "claims": len(doubted),
            "confirmed": sum(1 for i in range(1, len(doubted) + 1) if i in confirmed),
            "failed": failed,
            "duration_ms": round((time.monotonic() - started) * 1000),
        },
    )
    kept: list[ClaimAnnotation] = []
    number = 0
    for ann in annotations:
        if ann["verdict"] == "contradicted":
            number += 1
            if number not in confirmed:
                continue
            if confirmed[number]:
                reason = confirmed[number][: Config.GROUNDING_CHECK_MAX_REASON_CHARS]
                ann = {**ann, "reason": reason}
        kept.append(ann)
    return kept
