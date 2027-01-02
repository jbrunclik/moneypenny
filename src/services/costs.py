"""Cost calculation utilities for tracking LLM usage costs."""

import json
from collections.abc import Mapping
from datetime import datetime
from typing import Any

from src.config import Config
from src.db.models import db
from src.utils.clock import utc_now
from src.utils.logging import get_logger

logger = get_logger(__name__)


def get_currency_rates() -> dict[str, float]:
    """Get currency exchange rates, preferring DB values over Config defaults.

    Returns:
        Dictionary of currency code to rate (USD base)
    """
    # Try to get rates from database first
    db_rates = db.get_currency_rates()
    if db_rates:
        return db_rates

    # Fall back to Config defaults
    return Config.CURRENCY_RATES.copy()


def get_model_pricing(model_name: str, at: datetime | None = None) -> dict[str, float]:
    """Get pricing for a model as it stands at a given instant.

    Args:
        model_name: The model identifier (unknown models price as Hydrogen)
        at: The instant the tokens were used; now when omitted

    Returns:
        Dict with 'input', 'cached_input' and 'output' prices per million
        tokens (plus 'image_output' for the image model), with the latest
        MODEL_PRICING_CHANGES entry in force at ``at`` applied
    """
    if model_name not in Config.MODEL_PRICING:
        # Dec 9 2026: slot names ("fast") reached here for a day, priced unseen
        logger.warning("Unknown model priced as Hydrogen", extra={"model": model_name})
        model_name = "gemini-4-hydrogen"
    when = at or utc_now()
    pricing = dict(Config.MODEL_PRICING[model_name])
    for effective, rates in Config.MODEL_PRICING_CHANGES.get(model_name, []):
        if effective <= when:
            pricing.update(rates)
    return pricing


def cache_write_tokens(reply: object) -> int:
    """The input tokens of one model call that were written to the prompt cache.

    OpenAI reports them (cache_creation). Gemini bills them from Jan 12 2027
    without a count, so a Gemini call counts all its uncached input once the
    prompt is long enough to cache: an upper bound. Takes a LangChain reply or
    a google-genai response; MODEL_PRICING_CHANGES decides whether they cost
    extra (calculate_token_cost).
    """
    usage = getattr(reply, "usage_metadata", None)
    if not usage:
        return 0
    if isinstance(usage, Mapping):  # LangChain
        details = usage.get("input_token_details") or {}
        provider = getattr(reply, "response_metadata", {}).get("model_provider")
        if provider != "google_genai":
            return int(details.get("cache_creation") or 0)
        total, cached = usage.get("input_tokens"), details.get("cache_read")
    else:  # google-genai
        total = getattr(usage, "prompt_token_count", 0)
        cached = getattr(usage, "cached_content_token_count", 0)
    if not isinstance(total, int) or total < Config.GEMINI_CACHE_MIN_INPUT_TOKENS:
        return 0
    return max(total - (cached if isinstance(cached, int) else 0), 0)


def calculate_token_cost(
    model_name: str,
    input_tokens: int,
    output_tokens: int,
    cached_input_tokens: int = 0,
    cache_write_tokens: int = 0,
) -> float:
    """Calculate cost for token usage.

    Args:
        model_name: The model identifier
        input_tokens: Number of input tokens (INCLUDES any cached tokens,
            matching usage_metadata semantics)
        output_tokens: Number of output tokens
        cached_input_tokens: Subset of input_tokens served from the context
            cache (usage_metadata.input_token_details.cache_read), billed at
            the discounted cached_input rate
        cache_write_tokens: Subset of the uncached input_tokens written to the
            prompt cache (cache_write_tokens()), billed at the cache_write
            rate where the model has one

    Returns:
        Cost in USD
    """
    pricing = get_model_pricing(model_name)
    cached = min(max(cached_input_tokens, 0), input_tokens)
    uncached = input_tokens - cached
    written = min(max(cache_write_tokens, 0), uncached) if "cache_write" in pricing else 0
    input_cost = ((uncached - written) / 1_000_000) * pricing.get("input", 0.0)
    write_cost = (written / 1_000_000) * pricing.get("cache_write", 0.0)
    cached_cost = (cached / 1_000_000) * pricing.get("cached_input", pricing.get("input", 0.0))
    output_cost = (output_tokens / 1_000_000) * pricing.get("output", 0.0)
    return input_cost + write_cost + cached_cost + output_cost


def calculate_image_generation_cost(usage_metadata: dict[str, Any]) -> float:
    """Calculate cost for image generation from API usage_metadata.

    Args:
        usage_metadata: Usage metadata dict with prompt_token_count, candidates_token_count,
            image_output_token_count (optional), thoughts_token_count, image_input_token_count
            (OpenAI's reference images, optional) and the model that ran (results saved
            before Dec 2026 have none: Gemini's image model)

    Returns:
        Cost in USD
    """
    prompt_tokens = usage_metadata.get("prompt_token_count", 0)
    candidates_tokens = usage_metadata.get("candidates_token_count", 0)
    thoughts_tokens = usage_metadata.get("thoughts_token_count", 0)
    # Without a modality breakdown, treat all candidates as image output
    # (the tool requests IMAGE-only responses)
    image_tokens = min(
        usage_metadata.get("image_output_token_count", candidates_tokens), candidates_tokens
    )
    text_output_tokens = candidates_tokens - image_tokens + thoughts_tokens

    # Input (prompt) is charged at the input rate, image output at the image
    # rate, and text + thinking output at the (much lower) text output rate
    pricing = get_model_pricing(str(usage_metadata.get("model") or "gemini-3-pro-image"))
    image_input_tokens = usage_metadata.get("image_input_token_count", 0)
    input_cost = (prompt_tokens / 1_000_000) * pricing["input"] + (
        image_input_tokens / 1_000_000
    ) * pricing.get("image_input", pricing["input"])
    image_cost = (image_tokens / 1_000_000) * pricing["image_output"]
    text_output_cost = (text_output_tokens / 1_000_000) * pricing["output"]

    total_cost: float = float(input_cost + image_cost + text_output_cost)
    logger.debug(
        "Image generation cost calculated",
        extra={
            "prompt_tokens": prompt_tokens,
            "candidates_tokens": candidates_tokens,
            "image_tokens": image_tokens,
            "thoughts_tokens": thoughts_tokens,
            "total_cost_usd": total_cost,
        },
    )
    return total_cost


def calculate_total_cost(
    model_name: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    image_generation_cost: float = 0.0,
    cached_input_tokens: int = 0,
    tool_llm_cost: float = 0.0,
    cache_write_tokens: int = 0,
) -> float:
    """Calculate total cost for a message.

    Args:
        model_name: The model identifier
        input_tokens: Number of input tokens (from API usage_metadata)
        output_tokens: Number of output tokens (from API usage_metadata)
        image_generation_cost: Cost for image generation (if any images were generated)
        cached_input_tokens: Subset of input_tokens served from the context cache
        tool_llm_cost: LLM spend made inside tools (delegate_task subagent runs)
        cache_write_tokens: Subset of input_tokens written to the prompt cache
            (billed where the model prices it: OpenAI on Azure)

    Returns:
        Total cost in USD
    """
    token_cost = calculate_token_cost(
        model_name,
        input_tokens,
        output_tokens,
        cached_input_tokens=cached_input_tokens,
        cache_write_tokens=cache_write_tokens,
    )
    total = token_cost + image_generation_cost + tool_llm_cost
    logger.debug(
        "Cost calculated",
        extra={
            "model": model_name,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cached_input_tokens": cached_input_tokens,
            "token_cost_usd": token_cost,
            "image_generation_cost_usd": image_generation_cost,
            "total_cost_usd": total,
        },
    )
    return total


def convert_currency(amount_usd: float, target_currency: str = "USD") -> float:
    """Convert USD amount to target currency.

    Args:
        amount_usd: Amount in USD
        target_currency: Target currency code (default: USD)

    Returns:
        Amount in target currency
    """
    if target_currency == "USD":
        return amount_usd

    rates = get_currency_rates()
    rate = rates.get(target_currency.upper(), 1.0)
    converted = amount_usd * rate
    logger.debug(
        "Currency converted",
        extra={
            "amount_usd": amount_usd,
            "target_currency": target_currency,
            "rate": rate,
            "converted": converted,
        },
    )
    return converted


def format_cost(amount: float, currency: str = "USD") -> str:
    """Format cost amount for display.

    Args:
        amount: Cost amount
        currency: Currency code

    Returns:
        Formatted string (e.g., "$0.05" or "1,234.50 Kč")
    """
    if currency == "USD":
        return f"${amount:,.4f}"
    if currency == "CZK":
        return f"{amount:,.2f} Kč"
    if currency == "EUR":
        return f"€{amount:,.4f}"
    if currency == "GBP":
        return f"£{amount:,.4f}"
    return f"{amount:,.4f} {currency}"


def calculate_deep_research_cost(usage_info: dict[str, Any]) -> float:
    """USD of a deep-research run's subagents, each priced at its own model."""
    return float(
        sum(
            calculate_token_cost(
                str(u.get("model", "")),
                int(u.get("input_tokens", 0)),
                int(u.get("output_tokens", 0)),
                cached_input_tokens=int(u.get("cached_input_tokens", 0)),
                cache_write_tokens=int(u.get("cache_write_tokens", 0)),
            )
            for u in usage_info.get("deep_research_usage") or []
        )
    )


def _before_fallback_difference(model: str, usage_info: Mapping[str, object]) -> float:
    """What to add to a turn priced at its fallback model: the calls made
    before the fallback ran on the turn's own model, at that model's price."""
    before = usage_info.get("before_fallback")
    if not isinstance(before, dict):
        return 0.0
    tokens = {k: int(v) for k, v in before.items() if k != "model"}
    return calculate_token_cost(str(before["model"]), **tokens) - calculate_token_cost(
        model, **tokens
    )


def calculate_and_save_message_cost(
    message_id: str,
    conversation_id: str,
    user_id: str,
    model: str,
    usage_info: dict[str, Any],
    tool_results: list[dict[str, Any]],
    response_length: int,
    mode: str = "batch",
    job_id: str | None = None,
) -> float:
    """Calculate and save cost for a message; returns the cost in USD.

    Args:
        message_id: The message ID
        conversation_id: The conversation ID
        user_id: The user ID
        model: The model used
        usage_info: Dict with 'input_tokens' and 'output_tokens'
        tool_results: List of tool result dicts
        response_length: Length of the response content (used for logging warnings when token metadata is missing)
        mode: 'batch' or 'stream' (for logging)
        job_id: The standing job whose unattended run this was (its budget)
    """
    input_tokens = usage_info.get("input_tokens", 0)
    output_tokens = usage_info.get("output_tokens", 0)
    cached_input_tokens = usage_info.get("cached_input_tokens", 0)
    tool_rounds = usage_info.get("tool_rounds", 0)
    tool_call_count = usage_info.get("tool_call_count", 0)

    # Costs incurred inside tools: image generations + delegate subagent runs
    image_cost = calculate_image_generation_cost_from_tool_results(tool_results)
    delegate_cost = calculate_delegate_cost_from_tool_results(tool_results)

    # Log warning if no usage metadata (should be rare - indicates API issue)
    if input_tokens == 0 and output_tokens == 0:
        logger.warning(
            "No token usage metadata found",
            extra={
                "mode": mode,
                "user_id": user_id,
                "conversation_id": conversation_id,
                "model": model,
                "response_length": response_length,
            },
        )

    cost_usd = calculate_total_cost(
        model,
        input_tokens,
        output_tokens,
        image_generation_cost=image_cost,
        cached_input_tokens=cached_input_tokens,
        cache_write_tokens=int(usage_info.get("cache_write_tokens", 0)),
        tool_llm_cost=delegate_cost
        + _before_fallback_difference(model, usage_info)
        + calculate_grounding_cost(usage_info)
        + calculate_freshness_cost(usage_info)
        + calculate_deep_research_cost(usage_info),
    )

    db.save_message_cost(
        message_id,
        conversation_id,
        user_id,
        model,
        input_tokens,
        output_tokens,
        cost_usd,
        image_generation_cost_usd=image_cost,
        cached_input_tokens=cached_input_tokens,
        tool_rounds=tool_rounds,
        tool_call_count=tool_call_count,
        duration_ms=usage_info.get("duration_ms"),
        tool_errors=usage_info.get("tool_errors", 0),
        tools_used=usage_info.get("tools_used"),
        job_id=job_id,
        stopped_by=usage_info.get("stopped_by"),
        turn_timing=usage_info.get("timing"),
    )

    logger.info(
        "Chat cost saved",
        extra={
            "mode": mode,
            "user_id": user_id,
            "conversation_id": conversation_id,
            "message_id": message_id,
            "cost_usd": cost_usd,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
        },
    )
    return cost_usd


def calculate_image_generation_cost_from_tool_results(
    tool_results: list[dict[str, Any]],
) -> float:
    """Calculate total cost for all image generations from tool_results.

    Args:
        tool_results: List of tool result dicts with 'type' and 'content' keys

    Returns:
        Total cost in USD for all image generations (0.0 if no images or missing usage_metadata)
    """
    total_cost = 0.0

    for tool_result in tool_results:
        if not isinstance(tool_result, dict) or tool_result.get("type") != "tool":
            continue

        content = tool_result.get("content", "")
        if not content:
            continue

        try:
            content_data = json.loads(content) if isinstance(content, str) else {}
        except json.JSONDecodeError, TypeError:
            continue

        # A generate_image result: its image in _full_result.image (not sent to
        # the LLM), usage_metadata at top level. Code and file results carry a
        # _full_result too (their files) - not images (Nov 15 2026 audit)
        full_result = content_data.get("_full_result") if isinstance(content_data, dict) else None
        if isinstance(full_result, dict) and "image" in full_result:
            usage_metadata = content_data.get("usage_metadata")
            if usage_metadata:
                total_cost += calculate_image_generation_cost(usage_metadata)
            else:
                logger.warning(
                    "Image generation tool result missing usage_metadata",
                    extra={"tool_result_keys": list(content_data.keys())},
                )

    return total_cost


def calculate_delegate_cost_from_tool_results(
    tool_results: list[dict[str, Any]],
) -> float:
    """Sum the token cost of delegate_task subagent runs in tool_results.

    delegate_task embeds its subagent's usage under a top-level
    _delegate_usage key in the tool result JSON (priced at the subagent's own
    model, which may differ from the conversation's).

    Args:
        tool_results: List of tool result dicts with 'type' and 'content' keys

    Returns:
        Total cost in USD (0.0 when no delegate runs happened)
    """
    total_cost = 0.0

    for tool_result in tool_results:
        if not isinstance(tool_result, dict) or tool_result.get("type") != "tool":
            continue

        content = tool_result.get("content", "")
        if not content or not isinstance(content, str):
            continue

        try:
            content_data = json.loads(content)
        except json.JSONDecodeError, TypeError:
            continue

        if not isinstance(content_data, dict):
            continue
        usage = content_data.get("_delegate_usage")
        if not isinstance(usage, dict):
            continue

        total_cost += calculate_token_cost(
            str(usage.get("model", "")),
            int(usage.get("input_tokens", 0)),
            int(usage.get("output_tokens", 0)),
            cached_input_tokens=int(usage.get("cached_input_tokens", 0)),
            cache_write_tokens=int(usage.get("cache_write_tokens", 0)),
        )

    return total_cost


def calculate_freshness_cost(usage_info: dict[str, Any]) -> float:
    """Cost of the freshness gate's call (src/agent/freshness.py), at its own model."""
    usage = usage_info.get("freshness_usage")
    if not isinstance(usage, dict):
        return 0.0
    return calculate_token_cost(
        str(usage.get("model", "")),
        int(usage.get("input_tokens", 0)),
        int(usage.get("output_tokens", 0)),
        cached_input_tokens=int(usage.get("cached_input_tokens", 0)),
        cache_write_tokens=int(usage.get("cache_write_tokens", 0)),
    )


def calculate_grounding_cost(usage_info: dict[str, Any]) -> float:
    """Cost of the post-answer grounding check, priced at its own model.

    The verifier's usage rides in usage_info["grounding_usage"]
    (src/agent/grounding_check.py) - a different, cheaper model than the turn's.
    """
    usage = usage_info.get("grounding_usage")
    if not isinstance(usage, dict):
        return 0.0
    return calculate_token_cost(
        str(usage.get("model", "")),
        int(usage.get("input_tokens", 0)),
        int(usage.get("output_tokens", 0)),
        cached_input_tokens=int(usage.get("cached_input_tokens", 0)),
    )
