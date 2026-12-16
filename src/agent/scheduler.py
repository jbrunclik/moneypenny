"""Shared scheduler logic: the every-minute pass.

Used by both:
- Production: systemd timer script (scripts/run_agent_scheduler.py)
- Development: background thread (src/agent/dev_scheduler.py)

Agents are standing jobs since standing chats phase 2 (migration 0080), so
one pass over scheduled items (src/agent/item_scheduler.py) runs reminders,
check-ins, watchers, recurring items and agents alike.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from src.agent.item_scheduler import run_due_items
from src.agent.memory_summaries import summarize_pending
from src.agent.prefix_cache import purge_old_prefix_records
from src.agent.run_approvals import expire_stale_run_cards
from src.db.models import db
from src.utils.clock import utc_now
from src.utils.logging import get_logger, request_id_scope

logger = get_logger(__name__)


@dataclass
class SchedulerResult:
    """Result of a scheduler run."""

    items_fired: int = 0  # reminders and check-ins sent
    items_run: int = 0  # watcher, recurring and standing-job runs


def run_scheduled_agents() -> SchedulerResult:
    """Run everything due: one pass over scheduled items (agents included)."""
    now = utc_now()

    # Close crashed runs (stuck running; a wait past its card's lifetime)
    zombies_cleaned = db.cleanup_zombie_executions()
    if zombies_cleaned > 0:
        logger.warning("Scheduler: cleaned up zombie executions", extra={"count": zombies_cleaned})

    # Runs whose card nobody answered in time close (their cards expire)
    expire_stale_run_cards(now)

    items = run_due_items(now)
    _purge_prefix_records()
    _summarize_memories()
    result = SchedulerResult(items_fired=items.fired, items_run=items.run)
    logger.info(
        "Scheduler: completed",
        extra={
            "items_fired": result.items_fired,
            "items_run": result.items_run,
            "items_missed": items.missed,
            "items_expired": items.expired,
        },
    )
    return result


def _purge_prefix_records() -> None:
    """Old model-prefix telemetry rows go (src/agent/prefix_cache.py); a
    failure is logged, the pass goes on."""
    try:
        purge_old_prefix_records()
    except Exception:  # telemetry housekeeping must not fail the pass
        logger.exception("Scheduler: prefix record purge failed")


def _summarize_memories() -> None:
    """Condensed memories for the per-turn context (src/agent/memory_summaries.py);
    a failure is logged, the pass goes on (the memories show whole meanwhile)."""
    try:
        with request_id_scope(str(uuid.uuid4())):
            summarize_pending()
    except Exception:  # summaries are an optimisation, never a reason to fail
        logger.exception("Scheduler: memory summaries failed")
