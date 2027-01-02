"""Post-answer grounding check.

The Sep 2026 conversation sweep's most common correction was stale or invented
specifics, and prompt rules (GROUNDING_DIRECTIVE, the unverified-specifics rule)
were measured to have no effect. So after a turn that used web tools, a cheap
model judges every specific claim in the answer against the numbered pages the
turn read (src/agent/source_pages.py); the validated claims are stored as
annotations beside the unchanged answer (src/agent/grounding_annotations.py).
"""

import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, TypedDict

from langchain_core.messages import BaseMessage, HumanMessage, ToolMessage

from src.agent.content import extract_text_content, strip_echoed_msg_context
from src.agent.grounding_annotations import GroundingVerdict, summarize, validate_claims
from src.agent.grounding_confirm import confirm_contradictions
from src.agent.prompt_texts.grounding import GROUNDING_CHECK_PROMPT
from src.agent.side_models import side_chat_model, waited_on_provider
from src.agent.source_pages import WEB_TOOL_NAMES, SourcePage, turn_pages, uncited_web_text
from src.agent.specifics_net import missed_specifics
from src.agent.tools.delegate import in_delegate_run
from src.config import Config
from src.constants import GEMINI_MIN_REQUEST_DEADLINE_SECONDS
from src.db.models.dataclasses import ClaimAnnotation, GroundingSummary
from src.services.model_provider import active_provider
from src.utils.clock import local_today, to_local, utc_now
from src.utils.logging import get_logger
from src.utils.model_roles import Provider

logger = get_logger(__name__)

# The user's message is context, not evidence of a web fact; a cap keeps a
# pasted wall of text from crowding the sources out of the verifier call
_KNOWN_USER_TEXT_MAX_CHARS = 4000
# This turn's non-web tool results (calendar, Garmin, memory...) are facts the
# answer may state; capped like the user's message
_KNOWN_TOOL_TEXT_MAX_CHARS = 8000
# Fetched files are up to FETCH_URL_MAX_FILE_SIZE_BYTES each; the newest few go along
_MAX_FETCHED_FILES = 4
_USER_FILES_LABEL = "The user's attached files (KNOWN - always supported):"
_FETCHED_FILES_LABEL = (
    "Files this turn read (fetched PDFs and images, browser screenshots) - "
    "UNNUMBERED: may support a claim, cannot be cited:"
)
# Earlier replies' verified claims (quote + page + its quote), newest first
_EARLIER_VERIFIED_MAX_CHARS = 6000


def _now() -> datetime:
    """Seam for tests: the current time in APP_TIMEZONE."""
    return to_local(utc_now())


# check_tool_results (tool_round_check.py) sends its round nudges, retries and
# interjections as HumanMessages, wrapped in this marker
_GUIDANCE_MARKER = "[SYSTEM GUIDANCE]"
# The turn's dynamic context (memories, a program's saved data, conversation
# facts) rides in a HumanMessage between these markers (agent._build_messages)
_CONTEXT_OPEN, _CONTEXT_CLOSE = "[CONTEXT]", "[/CONTEXT]"
# Facts the answer may state from it - an athlete's own LTHR and FTP were
# flagged "not found" (Nov 14 2026 sample); capped like the tool results
_KNOWN_CONTEXT_MAX_CHARS = 6000
# A delegated subagent's answer is checked as unnumbered evidence (source_pages)
_NOT_KNOWN_TOOLS = WEB_TOOL_NAMES | {"delegate_task"}


def _is_user_message(msg: BaseMessage) -> bool:
    """A HumanMessage the user wrote, not the graph's cached-mode guidance
    (KNOWN quoted a round nudge as the user's message and lost their images)."""
    if not isinstance(msg, HumanMessage):
        return False
    text = extract_text_content(msg.content).lstrip()
    return not text.startswith((_GUIDANCE_MARKER, _CONTEXT_OPEN))


def _turn_context(result_messages: list[BaseMessage]) -> str:
    """This turn's [CONTEXT] text: the one between the user's message and the
    turn before it, markers stripped, capped."""
    seen_user = False
    for msg in reversed(result_messages):
        if not isinstance(msg, HumanMessage):
            continue
        text = extract_text_content(msg.content).strip()
        if text.startswith(_CONTEXT_OPEN):
            if not seen_user:
                continue
            body = text.removeprefix(_CONTEXT_OPEN).removesuffix(_CONTEXT_CLOSE).strip()
            return body[:_KNOWN_CONTEXT_MAX_CHARS]
        if _is_user_message(msg):
            if seen_user:
                return ""  # an earlier turn: this one had no context
            seen_user = True
    return ""


def _turn_tool_facts(result_messages: list[BaseMessage]) -> str:
    """Text of this turn's successful non-web tool results, newest first, capped."""
    parts: list[str] = []
    total = 0
    for msg in reversed(result_messages):
        if _is_user_message(msg):
            break  # history holds no ToolMessages, but stop at this turn anyway
        if (
            not isinstance(msg, ToolMessage)
            or msg.name in _NOT_KNOWN_TOOLS
            or msg.status == "error"
        ):
            continue
        text = extract_text_content(msg.content).strip()
        remaining = _KNOWN_TOOL_TEXT_MAX_CHARS - total
        if text and remaining > 0:
            parts.append(f"{msg.name}: {text[:remaining]}")
            total += len(parts[-1])
    return "\n".join(reversed(parts))


def _file_blocks(content: Any) -> list[dict[str, Any]]:
    """Image and PDF blocks of a message (LangChain types both as "image";
    OpenAI's shape for a PDF is a "file" block)."""
    if not isinstance(content, list):
        return []
    return [
        block
        for block in content
        if isinstance(block, dict)
        and block.get("type") in ("image", "file")
        and (
            str(block.get("mime_type", "")).startswith("image/")
            or block.get("mime_type") == "application/pdf"
        )
    ]


def user_files(result_messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """Images and PDFs the user attached to the latest message.

    Oct 2026 prod: seat counts read off a user's poll screenshot were marked
    "contradicted" by a stale article - the verifier never saw the image.
    """
    for msg in reversed(result_messages):
        if _is_user_message(msg):
            return _file_blocks(msg.content)
    return []


def fetched_files(result_messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """Images and PDFs this turn's tools returned (fetch_url, browser screenshots).

    Oct 2026: a fetched menu PDF reached the verifier as one line of text, so
    every fact from it was NO SOURCE.
    """
    files: list[dict[str, Any]] = []
    for msg in reversed(result_messages):
        if _is_user_message(msg):
            break
        if isinstance(msg, ToolMessage) and msg.status != "error":
            files = _file_blocks(msg.content) + files
    return files[-_MAX_FETCHED_FILES:]


def verifier_files(result_messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """The turn's files for the verifier, each group under a label saying how
    it counts: the user's are KNOWN, fetched ones are unnumbered sources."""
    blocks: list[dict[str, Any]] = []
    for label, files in (
        (_USER_FILES_LABEL, user_files(result_messages)),
        (_FETCHED_FILES_LABEL, fetched_files(result_messages)),
    ):
        if files:
            blocks += [{"type": "text", "text": label}, *files]
    return blocks


def known_facts(result_messages: list[BaseMessage]) -> str:
    """What the answer may state without a web source: today's date, the user's
    own message and attached images, and this turn's non-web tool results (the
    system prompt gives the model the date, so a verifier without it flags
    "today" as unsupported; a calendar event's time is not a web fact either)."""
    lines = [f"Today is {_now().strftime('%A %Y-%m-%d %H:%M %Z')}."]
    for msg in reversed(result_messages):
        if _is_user_message(msg):
            text = strip_echoed_msg_context(extract_text_content(msg.content)).strip()
            if text:
                lines.append(f"The user wrote: {text[:_KNOWN_USER_TEXT_MAX_CHARS]}")
            break
    files = len(user_files(result_messages))
    if files:
        lines.append(
            f"The user attached {files} file(s), shown after this prompt: "
            "whatever they show is known."
        )
    tool_facts = _turn_tool_facts(result_messages)
    if tool_facts:
        lines.append(f"Other tools returned this turn:\n{tool_facts}")
    context = _turn_context(result_messages)
    if context:
        lines.append(f"What the assistant knows about the user (memories, saved data):\n{context}")
    return "\n".join(lines)


def earlier_verified(history: list[dict[str, Any]] | None) -> str:
    """Claims earlier replies had verified against a page, newest first, capped:
    the turn's own pages often lack what a follow-up restates."""
    lines: list[str] = []
    total = 0
    for msg in reversed(history or []):
        for claim in (msg.get("metadata") or {}).get("verified_claims") or []:
            line = (
                f'"{claim["quote"]}" - {claim["title"]} ({claim["url"]}): "{claim["source_quote"]}"'
            )
            if total + len(line) > _EARLIER_VERIFIED_MAX_CHARS:
                break
            lines.append(line)
            total += len(line)
    if not lines:
        return ""
    return "Verified earlier in this conversation against these pages:\n" + "\n".join(lines)


def _today() -> date:
    """Seam for tests: recent news is judged against today's date."""
    return local_today()


def _run_verifier(
    answer: str,
    sources: str,
    known: str,
    *,
    images: list[dict[str, Any]] | None = None,
    timeout_seconds: float | None = None,
) -> tuple[GroundingVerdict | None, dict[str, Any] | None]:
    """One structured call to the checker model. Raises on API errors/timeouts."""
    timeout = timeout_seconds or Config.GROUNDING_CHECK_TIMEOUT_SECONDS
    model_id, model = side_chat_model(
        "light",
        temperature=0,
        timeout=max(timeout, GEMINI_MIN_REQUEST_DEADLINE_SECONDS),
        max_retries=0,
        provider=waited_on_provider(),
    )
    structured = model.with_structured_output(GroundingVerdict, include_raw=True)
    prompt = GROUNDING_CHECK_PROMPT.format(
        known=known, sources=sources, answer=answer, today=_today().isoformat()
    )
    out = structured.invoke(
        [HumanMessage(content=[{"type": "text", "text": prompt}, *images])] if images else prompt
    )
    if not isinstance(out, dict):  # include_raw=True always returns a dict
        return None, None
    metadata = getattr(out["raw"], "usage_metadata", None) or {}
    details = metadata.get("input_token_details") or {}
    usage = {
        "model": model_id,
        "input_tokens": int(metadata.get("input_tokens", 0)),
        "output_tokens": int(metadata.get("output_tokens", 0)),
        "cached_input_tokens": int(details.get("cache_read", 0)),
    }
    parsed = out.get("parsed")
    return (parsed if isinstance(parsed, GroundingVerdict) else None), usage


class GroundingResult(TypedDict):
    """`usage_info["grounding"]`: what the reply stores from the check."""

    annotations: list[ClaimAnnotation]
    summary: GroundingSummary | None


@dataclass
class GroundingOutcome:
    """Annotations to store, the footer summary, and verifier usage.

    No summary: no check was due, or it found nothing that needs a source."""

    annotations: list[ClaimAnnotation] = field(default_factory=list)
    summary: GroundingSummary | None = None
    usage: dict[str, Any] | None = None

    def stored(self) -> GroundingResult | None:
        """What the reply stores (`usage_info["grounding"]`), if anything."""
        if self.summary is None:
            return None
        return {"annotations": self.annotations, "summary": self.summary}


# The check was due but the verifier failed: the footer says so, or the answer
# looks like a clean one
_NOT_CHECKED: GroundingSummary = {"checked": False}

_UNCITED_HEADER = "UNNUMBERED (may support a claim, cannot be cited):"


def _shares(lengths: list[int], budget: int) -> list[int]:
    """Per-part caps that spend the budget: short parts keep all their text and
    leave the rest to long ones (an equal split cut a 15k fetch_url page to a
    fifth while short research pages left their shares unused)."""
    caps = [0] * len(lengths)
    remaining = budget
    order = sorted(range(len(lengths)), key=lambda i: lengths[i])
    for done, i in enumerate(order):
        caps[i] = min(lengths[i], remaining // (len(order) - done))
        remaining -= caps[i]
    return caps


def format_sources(pages: list[SourcePage], uncited: str, max_chars: int) -> str:
    """Numbered pages, then uncited text, sharing max_chars between them."""
    texts = [p.text for p in pages] + ([uncited] if uncited else [])
    caps = _shares([len(t) for t in texts], max_chars)
    blocks = [f"[{i}] {p.title} ({p.url})\n{p.text[: caps[i - 1]]}" for i, p in enumerate(pages, 1)]
    if uncited:
        blocks.append(f"{_UNCITED_HEADER}\n{uncited[: caps[-1]]}")
    return "\n\n".join(blocks)


def should_check(
    answer: str, result_messages: list[BaseMessage], stop_reason: str | None = None
) -> bool:
    """Whether this answer gets a grounding check (and a grounding_started event)."""
    if not Config.GROUNDING_CHECK_ENABLED or stop_reason or not answer.strip():
        return False
    if in_delegate_run():
        # The parent turn's answer is the one users see; a check here would
        # cost an unrecorded call
        return False
    return bool(turn_pages(result_messages) or uncited_web_text(result_messages))


def check_grounding(
    answer: str,
    result_messages: list[BaseMessage],
    stop_reason: str | None = None,
    history: list[dict[str, Any]] | None = None,
) -> GroundingOutcome:
    """Every specific claim in a web-tool answer, judged against its pages.

    Fails open: any verifier error returns no annotations, marked not checked.
    """
    if not should_check(answer, result_messages, stop_reason):
        return GroundingOutcome()
    # Earlier verified claims first: a cut takes the snippets' tail instead
    uncited = "\n\n".join(
        part for part in (earlier_verified(history), uncited_web_text(result_messages)) if part
    )
    return check_grounding_pages(
        answer,
        turn_pages(result_messages),
        uncited,
        known=known_facts(result_messages),
        max_source_chars=Config.GROUNDING_CHECK_MAX_SOURCE_CHARS,
        max_claims=Config.GROUNDING_CHECK_MAX_CLAIMS,
        images=verifier_files(result_messages),
    )


def check_grounding_pages(
    answer: str,
    pages: list[SourcePage],
    uncited: str,
    *,
    known: str,
    max_source_chars: int,
    max_claims: int,
    timeout_seconds: float | None = None,
    images: list[dict[str, Any]] | None = None,
) -> GroundingOutcome:
    """Check an answer against given numbered pages (deep research passes its
    merged pages and larger limits, and a longer timeout). Fails open."""
    sources = format_sources(pages, uncited, max_source_chars)
    # Page text before the cap: a capped verifier misses text the answer read
    available = sum(len(p.text) for p in pages) + len(uncited)
    started = time.monotonic()
    timeout = timeout_seconds or Config.GROUNDING_CHECK_TIMEOUT_SECONDS
    # Whose answer it is, for the per-provider review (not who checks it)
    provider: Provider | None = None
    try:
        provider = active_provider()
        verdict, usage = _run_verifier(
            answer, sources, known, images=images, timeout_seconds=timeout
        )
    except Exception:
        logger.warning(
            "Grounding check failed",
            exc_info=True,
            extra={"source_chars": len(sources), "provider": provider},
        )
        return GroundingOutcome(summary=_NOT_CHECKED)
    claims = (verdict.unsupported + verdict.supported) if verdict else []
    if claims:
        # The verifier skips a price now and then; an empty verdict means a
        # history/background answer, where old prices are not shop claims
        missed = missed_specifics(answer, sources, pages, claims, known)
        claims = [*verdict.unsupported, *missed, *verdict.supported] if verdict else claims
    annotations = validate_claims(claims, answer, pages, max_claims=max_claims, today=_today())
    annotations = confirm_contradictions(annotations, answer, pages)
    counts = Counter(a["verdict"] for a in annotations)
    logger.info(
        "Grounding check",
        extra={
            "verdict_counts": dict(counts),
            "source_count": len(pages),
            "source_chars": len(sources),
            "source_chars_available": available,
            "capped": available > max_source_chars,
            "duration_ms": round((time.monotonic() - started) * 1000),
            "parsed": verdict is not None,
            "provider": provider,
        },
    )
    summary = summarize(len(pages)) if annotations else None
    if verdict is None:
        summary = _NOT_CHECKED
    return GroundingOutcome(annotations=annotations, summary=summary, usage=usage)


def apply_grounding(
    answer: str,
    result_messages: list[BaseMessage],
    usage_info: dict[str, Any],
    stop_reason: str | None = None,
    history: list[dict[str, Any]] | None = None,
) -> None:
    """Check the answer and record the outcome in usage_info for the save path.

    usage_info already carries the turn's usage to save_message_to_db in both
    the batch and the stream path, so the annotations ride along with it.
    `check_grounding` is looked up on the module at call time (patchable).
    """
    outcome = check_grounding(answer, result_messages, stop_reason, history)
    if outcome.usage:
        usage_info["grounding_usage"] = outcome.usage
    if (stored := outcome.stored()) is not None:
        usage_info["grounding"] = stored
