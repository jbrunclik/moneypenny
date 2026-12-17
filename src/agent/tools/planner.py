"""Planner dashboard refresh tool.

This tool allows the LLM to refresh the planner dashboard data after making
changes to tasks or calendar events, ensuring it has up-to-date information
about the user's schedule.
"""

from dataclasses import asdict

from langchain_core.tools import tool

from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import tool_error
from src.auth.google_calendar import get_valid_calendar_access_token
from src.db.models import db
from src.services.planner.dashboard import build_planner_dashboard
from src.utils.logging import get_logger

logger = get_logger(__name__)


def _get_user_tokens() -> tuple[str | None, str | None, str | None, str | None]:
    """The current user's id and integration tokens (user_tokens)."""
    _, user_id = get_conversation_context()
    return user_tokens(user_id) if user_id else (None, None, None, None)


def user_tokens(user_id: str) -> tuple[str | None, str | None, str | None, str | None]:
    """Get a user's ID and integration tokens.

    Returns:
        Tuple of (user_id, todoist_token, calendar_token, garmin_token)
    """
    user = db.get_user_by_id(user_id)
    if not user:
        return None, None, None, None

    # Get calendar token via centralized helper (handles expiry check, refresh, DB persistence)
    try:
        calendar_token = (
            get_valid_calendar_access_token(user) if user.google_calendar_access_token else None
        )
    except Exception:  # the dashboard degrades to no calendar
        logger.warning(
            "Failed to get valid calendar token for planner",
            extra={"user_id": user.id},
            exc_info=True,
        )
        calendar_token = None

    return user.id, user.todoist_access_token, calendar_token, user.garmin_token


@tool
def refresh_planner_dashboard() -> str:
    """Refresh the planner dashboard with the latest data from Todoist and Google Calendar.

    Use this tool AFTER making changes to tasks (via todoist tool) or calendar events
    (via google_calendar tool) to ensure you have the most current information about
    the user's schedule, tasks, and events.

    This tool:
    - Fetches fresh data from Todoist and Google Calendar APIs
    - Updates the in-memory context with the new dashboard state
    - Returns a summary of the refreshed data

    When to use:
    - After adding, updating, completing, or deleting tasks
    - After creating, updating, or deleting calendar events
    - When you need to verify changes were applied correctly
    - Before providing recommendations based on the current schedule state

    Returns:
        A summary of the refreshed dashboard data including counts of
        events, tasks, and any connection errors.
    """
    logger.info("Refreshing planner dashboard data")

    user_id, todoist_token, calendar_token, garmin_token = _get_user_tokens()

    if not user_id:
        return tool_error(
            "Unable to refresh dashboard - no active user context. "
            "This tool can only be used in authenticated conversations.",
            retriable=False,
        )

    # Check if at least one integration is connected
    if not todoist_token and not calendar_token:
        return tool_error(
            "No integrations connected. Please connect Todoist or "
            "Google Calendar in Settings before using the planner.",
            retriable=False,
        )

    try:
        # Force refresh to bypass cache and get latest data
        dashboard = build_planner_dashboard(
            todoist_token=todoist_token,
            calendar_token=calendar_token,
            garmin_token=garmin_token,
            user_id=user_id,
            force_refresh=True,
            db=db,
        )

        # Update the contextvar with the refreshed dashboard data
        # Convert dataclass to dict for injection into system prompt
        from src.agent.agent import planner_dashboard_context  # noqa: PLC0415 - cycle: agent -> tools -> planner

        dashboard_dict = asdict(dashboard)
        planner_dashboard_context.set(dashboard_dict)

        # Build summary response
        total_events = sum(len(day.events) for day in dashboard.days)
        total_tasks = sum(len(day.tasks) for day in dashboard.days)
        overdue_count = len(dashboard.overdue_tasks)

        summary_parts = [
            "Dashboard refreshed successfully!",
            "\nUpcoming (next 7 days):",
            f"  - {total_events} calendar event(s)",
            f"  - {total_tasks} task(s)",
        ]

        if overdue_count > 0:
            summary_parts.append(f"  - {overdue_count} overdue task(s)")

        # Add error information if any
        errors = []
        if dashboard.todoist_error:
            errors.append(f"Todoist: {dashboard.todoist_error}")
        if dashboard.calendar_error:
            errors.append(f"Calendar: {dashboard.calendar_error}")

        if errors:
            summary_parts.append("\nWarnings:")
            summary_parts.extend(f"  - {error}" for error in errors)

        logger.info(
            "Dashboard refresh completed",
            extra={
                "user_id": user_id,
                "events": total_events,
                "tasks": total_tasks,
                "overdue": overdue_count,
            },
        )

        return "\n".join(summary_parts)

    except Exception as e:
        error_msg = f"Error refreshing dashboard: {e}"
        logger.exception("Dashboard refresh failed", extra={"error": str(e)})
        return error_msg


def is_refresh_planner_dashboard_available() -> bool:
    """Check if the refresh_planner_dashboard tool is available.

    The tool is available when the user is in a planner conversation context.
    """
    _, user_id = get_conversation_context()
    return user_id is not None
