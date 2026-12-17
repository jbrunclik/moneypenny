"""Cost tracking database operations mixin.

Contains all methods for message cost tracking including:
- Save/get message costs
- Conversation cost totals
- Monthly user cost reports
- Cost history
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from src.db.models.timestamps import to_db
from src.utils.clock import local_month_bounds, utc_now
from src.utils.logging import get_logger

if TYPE_CHECKING:
    from src.utils.connection_pool import ConnectionPool

logger = get_logger(__name__)


class CostMixin:
    """Mixin providing cost tracking database operations."""

    _pool: ConnectionPool

    def _execute_with_timing(
        self,
        conn: sqlite3.Connection,
        query: str,
        params: tuple[Any, ...] = (),
    ) -> sqlite3.Cursor:
        """Execute query with timing (defined in base class)."""
        raise NotImplementedError

    def save_message_cost(
        self,
        message_id: str,
        conversation_id: str,
        user_id: str,
        model: str,
        input_tokens: int,
        output_tokens: int,
        cost_usd: float,
        image_generation_cost_usd: float = 0.0,
        cached_input_tokens: int = 0,
        tool_rounds: int = 0,
        tool_call_count: int = 0,
        duration_ms: int | None = None,
        tool_errors: int = 0,
        tools_used: list[str] | None = None,
        job_id: str | None = None,
        stopped_by: str | None = None,
        turn_timing: Mapping[str, object] | None = None,
    ) -> None:
        """Save cost information for a message.

        Args:
            message_id: The message ID
            conversation_id: The conversation ID
            user_id: The user ID
            model: The model used
            input_tokens: Number of input tokens
            output_tokens: Number of output tokens
            cost_usd: Total cost in USD
            image_generation_cost_usd: Cost for image generation in USD (default 0.0)
            cached_input_tokens: Subset of input_tokens served from the context cache (default 0)
            tool_rounds: Distinct LLM responses in the turn that requested tools (default 0)
            tool_call_count: Number of tool executions in the turn (default 0)
            duration_ms: Wall-clock of the whole agent turn (None if unmeasured)
            tool_errors: ToolMessages structurally detected as failures
            tools_used: Unique tool names executed in the turn (stored as JSON)
            job_id: The standing job whose unattended run this was (its budget)
            stopped_by: Why the turn stopped early (cost, time, rounds, loop), if it did
            turn_timing: Where the turn's time went (agent TurnClock; stored as JSON)
        """
        cost_id = str(uuid.uuid4())
        logger.debug(
            "Saving message cost",
            extra={
                "message_id": message_id,
                "conversation_id": conversation_id,
                "user_id": user_id,
                "model": model,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "cached_input_tokens": cached_input_tokens,
                "tool_rounds": tool_rounds,
                "tool_call_count": tool_call_count,
                "cost_usd": cost_usd,
            },
        )

        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                """INSERT INTO message_costs (
                    id, message_id, conversation_id, user_id, model,
                    input_tokens, output_tokens, cached_input_tokens,
                    tool_rounds, tool_call_count,
                    cost_usd, image_generation_cost_usd, created_at,
                    duration_ms, tool_errors, tools_used, job_id, stopped_by, turn_timing
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    cost_id,
                    message_id,
                    conversation_id,
                    user_id,
                    model,
                    input_tokens,
                    output_tokens,
                    cached_input_tokens,
                    tool_rounds,
                    tool_call_count,
                    cost_usd,
                    image_generation_cost_usd,
                    to_db(utc_now()),
                    duration_ms,
                    tool_errors,
                    json.dumps(tools_used) if tools_used else None,
                    job_id,
                    stopped_by,
                    json.dumps(dict(turn_timing)) if turn_timing else None,
                ),
            )
            conn.commit()

        logger.debug("Message cost saved", extra={"cost_id": cost_id, "message_id": message_id})

    def add_message_cost_usd(self, message_id: str, cost_usd: float) -> None:
        """Add a later background call's cost (memory review) to a reply's row.

        No row (an unpriced reply) is a no-op.
        """
        with self._pool.get_connection() as conn:
            self._execute_with_timing(
                conn,
                "UPDATE message_costs SET cost_usd = cost_usd + ? WHERE message_id = ?",
                (cost_usd, message_id),
            )
            conn.commit()

    def get_message_cost(self, message_id: str) -> dict[str, Any] | None:
        """Get cost information for a specific message.

        Args:
            message_id: The message ID

        Returns:
            Dict with 'cost_usd', 'input_tokens', 'output_tokens', 'cached_input_tokens',
            'tool_rounds', 'tool_call_count', 'model', 'image_generation_cost_usd',
            or None if not found
        """
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                """SELECT cost_usd, input_tokens, output_tokens, cached_input_tokens,
                          tool_rounds, tool_call_count,
                          model, image_generation_cost_usd
                   FROM message_costs
                   WHERE message_id = ?""",
                (message_id,),
            ).fetchone()

            if not row:
                return None

            return {
                "cost_usd": float(row["cost_usd"] or 0.0),
                "input_tokens": int(row["input_tokens"] or 0),
                "output_tokens": int(row["output_tokens"] or 0),
                "cached_input_tokens": int(row["cached_input_tokens"] or 0),
                "tool_rounds": int(row["tool_rounds"] or 0),
                "tool_call_count": int(row["tool_call_count"] or 0),
                "model": row["model"],
                "image_generation_cost_usd": float(
                    row["image_generation_cost_usd"]
                    if row["image_generation_cost_usd"] is not None
                    else 0.0
                ),
            }

    def get_stopped_early_message_ids(self, message_ids: list[str]) -> set[str]:
        """Ids among ``message_ids`` whose turn stopped early (a turn budget
        or the old round cap): their replies offer Continue. One query per
        page of messages, not per message."""
        if not message_ids:
            return set()
        placeholders = ",".join("?" * len(message_ids))
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"""SELECT message_id FROM message_costs
                    WHERE message_id IN ({placeholders}) AND stopped_by IS NOT NULL""",  # placeholders only
                tuple(message_ids),
            ).fetchall()
        return {row["message_id"] for row in rows}

    def priced_message_ids(self, message_ids: list[str]) -> set[str]:
        """Ids among ``message_ids`` a model wrote (they have a cost row) - the
        replies answer feedback may rate; one query per page of messages."""
        if not message_ids:
            return set()
        placeholders = ",".join("?" * len(message_ids))
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                f"SELECT message_id FROM message_costs WHERE message_id IN ({placeholders})",  # placeholders only
                tuple(message_ids),
            ).fetchall()
        return {row["message_id"] for row in rows}

    def get_conversation_cost(self, conversation_id: str) -> float:
        """Get total cost for a conversation.

        Args:
            conversation_id: The conversation ID

        Returns:
            Total cost in USD
        """
        with self._pool.get_connection() as conn:
            row = self._execute_with_timing(
                conn,
                "SELECT SUM(cost_usd) as total FROM message_costs WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchone()

            return float(row["total"] or 0.0) if row else 0.0

    def get_user_monthly_cost(self, user_id: str, year: int, month: int) -> dict[str, Any]:
        """Get cost for a user in a specific month.

        Args:
            user_id: The user ID
            year: Year (e.g., 2025)
            month: Month (1-12)

        Returns:
            Dict with 'total_usd', 'message_count', and 'breakdown' (by model)

        Raises:
            ValueError: If month is not in range 1-12
        """
        # Validate month range
        if not (1 <= month <= 12):
            raise ValueError(f"Month must be between 1 and 12, got {month}")

        # The month's range in APP_TIMEZONE
        month_start, month_end = local_month_bounds(year, month)

        with self._pool.get_connection() as conn:
            start_date = to_db(month_start)
            end_date = to_db(month_end)
            # Get total cost and message count
            total_row = self._execute_with_timing(
                conn,
                """SELECT SUM(cost_usd) as total, COUNT(*) as count
                   FROM message_costs
                   WHERE user_id = ? AND created_at >= ? AND created_at < ?""",
                (user_id, start_date, end_date),
            ).fetchone()

            # Get breakdown by model
            breakdown_rows = self._execute_with_timing(
                conn,
                """SELECT model, SUM(cost_usd) as total, COUNT(*) as count
                   FROM message_costs
                   WHERE user_id = ? AND created_at >= ? AND created_at < ?
                   GROUP BY model""",
                (user_id, start_date, end_date),
            ).fetchall()

            total_usd = float(total_row["total"] or 0.0) if total_row else 0.0
            message_count = int(total_row["count"] or 0) if total_row else 0

            breakdown = {
                row["model"]: {
                    "total_usd": float(row["total"] or 0.0),
                    "message_count": int(row["count"] or 0),
                }
                for row in breakdown_rows
            }

            return {
                "total_usd": total_usd,
                "message_count": message_count,
                "breakdown": breakdown,
            }

    def get_user_daily_costs(self, user_id: str, year: int, month: int) -> list[dict[str, Any]]:
        """A month's spend day by day (APP_TIMEZONE), newest first; days without a cost are left out."""
        month_start, month_end = local_month_bounds(year, month)
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                """SELECT app_local_date(created_at) AS day, SUM(cost_usd) AS total
                   FROM message_costs
                   WHERE user_id = ? AND created_at >= ? AND created_at < ?
                   GROUP BY day
                   ORDER BY day DESC""",
                (user_id, to_db(month_start), to_db(month_end)),
            ).fetchall()
        return [{"date": row["day"], "total_usd": float(row["total"] or 0.0)} for row in rows]

    def get_user_cost_history(self, user_id: str, limit: int = 12) -> list[dict[str, Any]]:
        """Get monthly cost history for a user.

        Args:
            user_id: The user ID
            limit: Number of months to return (default 12)

        Returns:
            List of dicts with 'year', 'month', 'total_usd', 'message_count'
        """
        with self._pool.get_connection() as conn:
            rows = self._execute_with_timing(
                conn,
                """SELECT
                    strftime('%Y', app_local_date(created_at)) as year,
                    strftime('%m', app_local_date(created_at)) as month,
                    SUM(cost_usd) as total,
                    COUNT(*) as count
                   FROM message_costs
                   WHERE user_id = ?
                   GROUP BY year, month
                   ORDER BY year DESC, month DESC
                   LIMIT ?""",
                (user_id, limit),
            ).fetchall()

            # Sort from current month to oldest (reverse chronological)
            # The database query already returns DESC, but we ensure proper sorting

            return [
                {
                    "year": int(row["year"]),
                    "month": int(row["month"]),
                    "total_usd": float(row["total"] or 0.0),
                    "message_count": int(row["count"] or 0),
                }
                for row in rows
            ]
