"""The shared summary-model call for conversation compaction.

Chat compaction (src/agent/conversation_compaction.py) summarizes long
histories - for chat turns and agent runs alike - through run_summary_model.
The old destructive agent compaction (it deleted all but the last messages)
is gone: one non-destructive compaction for every conversation.
"""

from __future__ import annotations

from src.agent.side_models import run_side_text
from src.utils.logging import get_logger

logger = get_logger(__name__)


def run_summary_model(prompt: str) -> str | None:
    """Run the summarization model (the standard role) on a prompt.

    Returns the stripped summary text, or None if the model returned nothing
    or raised. Callers supply their own fallback text.
    """
    try:
        result = run_side_text(
            "standard",
            prompt,
            feature="compaction",
            temperature=0.3,  # More deterministic for summaries
            # Summaries are extraction, not reasoning: on production
            # conversations LOW kept fact recall (81-92% vs 74-88% at the
            # API default) at ~30% lower cost - thinking tokens were ~85%
            # of the summarizer's output spend.
            thinking_level="low",
        )
    except Exception as e:  # compaction is best-effort; the next turn retries
        logger.exception("Failed to generate conversation summary", extra={"error": str(e)})
        return None
    if result.text.strip():
        return result.text.strip()
    # No text without an exception is usually a blocked response (safety,
    # recitation): record it, it is otherwise invisible
    logger.warning("Summary model returned no text", extra={"model": result.model})
    return None
