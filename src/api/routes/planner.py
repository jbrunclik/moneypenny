"""Planner routes: Dashboard, conversation, reset, sync.

This module handles the AI planner feature, which provides a daily
dashboard with events from Google Calendar and tasks from Todoist,
plus an ephemeral chat that resets daily.
"""

from typing import Any

from apiflask import APIBlueprint

from src.api.errors import raise_conflict_error, raise_not_found_error, raise_validation_error
from src.api.helpers.turn_steering import live_turn_fields
from src.api.rate_limiting import rate_limit_conversations
from src.api.schemas.planner import (
    PlannerConversationResponse,
    PlannerDashboardQuery,
    PlannerDashboardResponse,
    PlannerResetResponse,
    PlannerSyncResponse,
    SetEventOwnerRequest,
)
from src.api.utils import serialize_messages_for_response
from src.api.validation import validate_query, validate_request
from src.auth.google_calendar import get_valid_calendar_access_token
from src.auth.jwt_auth import require_auth
from src.config import Config
from src.db.models import User, db
from src.services.planner.dashboard import build_planner_dashboard
from src.services.planner.google_calendar import CalendarWriteError, patch_event
from src.services.planner.models import (
    PlannerDashboard,
    PlannerDay,
    PlannerEvent,
    PlannerHealthSummary,
    PlannerTask,
    PlannerWeather,
)
from src.services.planner.responsibility import (
    OWNER_PROPERTY,
    USUAL_OWNER_NAMESPACE,
    shared_calendar_members,
)
from src.utils.clock import to_api, utc_now
from src.utils.logging import get_logger

logger = get_logger(__name__)

api = APIBlueprint("planner", __name__, url_prefix="/api", tag="Planner")


# ============================================================================
# Helper Functions
# ============================================================================


def _event_to_dict(e: PlannerEvent) -> dict[str, Any]:
    return {
        "id": e.id,
        "summary": e.summary,
        "description": e.description,
        "start": e.start,
        "end": e.end,
        "start_date": e.start_date,
        "end_date": e.end_date,
        "location": e.location,
        "html_link": e.html_link,
        "is_all_day": e.is_all_day,
        "attendees": e.attendees,
        "organizer": e.organizer,
        "calendar_id": e.calendar_id,
        "calendar_summary": e.calendar_summary,
        "task_id": e.task_id,
        "needs_change": e.needs_change,
        "task_done": e.task_done,
        "members": e.members,
        "owner_ids": e.owner_ids,
        "owner_is_usual": e.owner_is_usual,
        "takes_my_time": e.takes_my_time,
    }


def _task_to_dict(t: PlannerTask) -> dict[str, Any]:
    return {
        "id": t.id,
        "content": t.content,
        "description": t.description,
        "due_date": t.due_date,
        "due_string": t.due_string,
        "priority": t.priority,
        "project_name": t.project_name,
        "section_name": t.section_name,
        "labels": t.labels,
        "is_recurring": t.is_recurring,
        "url": t.url,
    }


def _weather_to_dict(weather: PlannerWeather | None) -> dict[str, Any] | None:
    if not weather:
        return None
    return {
        "temperature_high": weather.temperature_high,
        "temperature_low": weather.temperature_low,
        "precipitation": weather.precipitation,
        "symbol_code": weather.symbol_code,
        "summary": weather.summary,
    }


def _day_to_dict(day: PlannerDay) -> dict[str, Any]:
    return {
        "date": day.date,
        "day_name": day.day_name,
        "events": [_event_to_dict(e) for e in day.events],
        "tasks": [_task_to_dict(t) for t in day.tasks],
        "weather": _weather_to_dict(day.weather),
    }


def _health_summary_to_dict(health: PlannerHealthSummary | None) -> dict[str, Any] | None:
    if not health:
        return None
    return {
        "training_readiness": health.training_readiness,
        "sleep": health.sleep,
        "stress_avg": health.stress_avg,
        "resting_hr": health.resting_hr,
        "body_battery": health.body_battery,
        "steps_today": health.steps_today,
        "recent_activities": health.recent_activities,
    }


def _dashboard_to_dict(dashboard: PlannerDashboard) -> dict[str, Any]:
    """The dashboard as the PlannerDashboardResponse body."""
    return {
        "days": [_day_to_dict(day) for day in dashboard.days],
        "overdue_tasks": [_task_to_dict(t) for t in dashboard.overdue_tasks],
        "todoist_connected": dashboard.todoist_connected,
        "calendar_connected": dashboard.calendar_connected,
        "garmin_connected": dashboard.garmin_connected,
        "weather_connected": dashboard.weather_connected,
        "todoist_error": dashboard.todoist_error,
        "calendar_error": dashboard.calendar_error,
        "garmin_error": dashboard.garmin_error,
        "weather_error": dashboard.weather_error,
        "weather_location": dashboard.weather_location,
        "health_summary": _health_summary_to_dict(dashboard.health_summary),
        "server_time": dashboard.server_time,
    }


# ============================================================================
# Planner Routes
# ============================================================================


@api.route("/planner", methods=["GET"])
@api.output(PlannerDashboardResponse)
@api.doc(responses=[401, 429])
@rate_limit_conversations
@require_auth
@validate_query(PlannerDashboardQuery)
def get_planner_dashboard(user: User, query: PlannerDashboardQuery) -> dict[str, Any]:
    """Get planner dashboard data for the next 7 days.

    Returns events from Google Calendar and tasks from Todoist,
    organized by day. Requires at least one integration to be connected.

    The dashboard includes:
    - days: Array of 7 days (Today, Tomorrow, then weekday names)
    - Each day contains events and tasks for that date
    - overdue_tasks: Tasks that are past their due date
    - Connection status flags for both integrations
    - server_time: Current server time for cache invalidation

    Query parameters:
    - force_refresh: Set to "true" to bypass cache and fetch fresh data
    """
    force_refresh = query.force_refresh  # the refresh button

    logger.debug(
        "Fetching planner dashboard",
        extra={"user_id": user.id, "force_refresh": force_refresh},
    )

    # Refresh user data to get latest tokens
    current_user = db.get_user_by_id(user.id)
    if not current_user:
        raise_not_found_error("User")

    # Get valid tokens (with refresh if needed)
    todoist_token = current_user.todoist_access_token
    calendar_token = get_valid_calendar_access_token(current_user)

    # Build the dashboard with caching
    dashboard = build_planner_dashboard(
        todoist_token=todoist_token,
        calendar_token=calendar_token,
        garmin_token=current_user.garmin_token,
        user_id=user.id,
        force_refresh=force_refresh,
        db=db,
    )

    logger.info(
        "Planner dashboard built",
        extra={
            "user_id": user.id,
            "todoist_connected": dashboard.todoist_connected,
            "calendar_connected": dashboard.calendar_connected,
            "total_events": sum(len(d.events) for d in dashboard.days),
            "total_tasks": sum(len(d.tasks) for d in dashboard.days),
            "overdue_tasks": len(dashboard.overdue_tasks),
        },
    )

    # Convert dataclasses to dict for response
    return _dashboard_to_dict(dashboard)


@api.route("/planner/event-owner", methods=["PUT"])
@api.doc(responses=[204, 400, 401, 404, 409, 429])
@rate_limit_conversations
@require_auth
@validate_request(SetEventOwnerRequest)
def set_event_owner(user: User, data: SetEventOwnerRequest) -> tuple[str, int]:
    """Say who takes care of a shared calendar's event (one occurrence).

    Saved on the Google Calendar event itself, where every member's planner
    reads it; `usual` also makes it the calendar's answer for events nobody
    is named on. Nothing else about the event changes and nobody is emailed.
    """
    members = shared_calendar_members(db.calendar_users()).get(data.calendar_id, [])
    member_ids = {member["id"] for member in members}
    if user.id not in member_ids:
        raise_not_found_error("Shared calendar")
    if not set(data.owner_ids) <= member_ids:
        raise_validation_error("Only people who share this calendar can have its events")
    token = get_valid_calendar_access_token(user)
    if not token:
        raise_validation_error("Google Calendar is not connected")

    owners = ",".join(data.owner_ids)
    try:
        patch_event(
            token,
            data.calendar_id,
            data.event_id,
            {"extendedProperties": {"shared": {OWNER_PROPERTY: owners}}},
        )
    except CalendarWriteError as e:
        raise_conflict_error(str(e))
    # Only after Google took the write: that is the proof this user may speak
    # for the calendar's other members
    for member_id in member_ids:
        if data.usual:
            db.kv_set(member_id, USUAL_OWNER_NAMESPACE, data.calendar_id, owners)
        db.delete_cached_dashboard(member_id)
    logger.info(
        "Event owner set",
        extra={"user_id": user.id, "owners": len(data.owner_ids), "usual": data.usual},
    )
    return "", 204


@api.route("/planner/conversation", methods=["GET"])
@api.output(PlannerConversationResponse)
@api.doc(responses=[401, 429])
@rate_limit_conversations
@require_auth
def get_planner_conversation(user: User) -> dict[str, Any]:
    """Get the planner conversation for the current user.

    Creates a new planner conversation if one doesn't exist.
    Automatically resets the conversation at 4am daily (lazy check).

    The planner conversation is a single, special conversation per user:
    - Excluded from search results
    - Has ephemeral chat that resets daily
    - Appears at the top of the conversation list with special treatment

    Returns:
    - The planner conversation with its messages
    - was_reset: True if the conversation was auto-reset this request
    """
    logger.debug("Getting planner conversation", extra={"user_id": user.id})

    # Get or create planner conversation with auto-reset check
    conv, was_reset = db.get_planner_conversation_with_auto_reset(user, model=Config.DEFAULT_SLOT)

    # Get messages for the conversation
    messages = db.get_messages(conv.id)

    # Optimize file data
    optimized_messages = serialize_messages_for_response(messages, user.id)

    logger.info(
        "Planner conversation retrieved",
        extra={
            "user_id": user.id,
            "conversation_id": conv.id,
            "message_count": len(messages),
            "was_reset": was_reset,
        },
    )

    return {
        "id": conv.id,
        "title": conv.title,
        "model": conv.model,
        "created_at": to_api(conv.created_at),
        "updated_at": to_api(conv.updated_at),
        "messages": optimized_messages,
        "was_reset": was_reset,
        **live_turn_fields(conv.id),
    }


@api.route("/planner/reset", methods=["POST"])
@api.output(PlannerResetResponse)
@api.doc(responses=[401, 429])
@rate_limit_conversations
@require_auth
def reset_planner_conversation(user: User) -> dict[str, Any]:
    """Manually reset the planner conversation.

    Physically deletes all messages from the planner conversation
    (not soft delete). Message costs are preserved for accurate
    cost tracking.

    This also clears the dashboard cache so the next request fetches
    fresh data.

    Returns:
    - success: True if reset was successful
    - message: Human-readable status message
    """
    logger.info("Resetting planner conversation", extra={"user_id": user.id})

    # Reset the planner conversation
    db.reset_planner_conversation(user.id)

    # Clear dashboard cache to ensure fresh data on next request
    db.delete_cached_dashboard(user.id)

    logger.info("Planner conversation reset complete", extra={"user_id": user.id})

    return {
        "success": True,
        "message": "Planner conversation reset successfully",
    }


@api.route("/planner/sync", methods=["GET"])
@api.output(PlannerSyncResponse)
@api.doc(responses=[401])
@require_auth
def sync_planner_conversation(user: User) -> dict[str, Any]:
    """Get planner conversation state for sync.

    Returns the planner conversation state for real-time synchronization.
    This allows the frontend to detect:
    - New messages added in another tab/device
    - Planner reset in another tab
    - Planner deletion

    Returns:
    - conversation: Planner conversation state (id, updated_at, message_count, last_reset)
      or null if no planner exists
    - server_time: Server timestamp for clock-skew-proof comparisons
    """
    # Get planner conversation without creating it (sync shouldn't create)
    planner_conv = db.get_planner_conversation(user.id)

    server_time = to_api(utc_now())

    if not planner_conv:
        return {"conversation": None, "server_time": server_time}

    message_count = db.count_messages(planner_conv.id)

    return {
        "conversation": {
            "id": planner_conv.id,
            "updated_at": to_api(planner_conv.updated_at),
            "message_count": message_count,
            "last_reset": to_api(planner_conv.last_reset) if planner_conv.last_reset else None,
        },
        "server_time": server_time,
    }
