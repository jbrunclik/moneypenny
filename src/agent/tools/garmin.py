"""Garmin Connect health and fitness data tool.

Read-only tool for accessing the user's training, health, and activity data
from Garmin Connect. No write operations.
"""

import json
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextvars import Context, copy_context
from datetime import timedelta
from typing import Any

from langchain_core.tools import tool

from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import tool_error
from src.agent.tools.garmin_blocks import DETAILS_MAX_POINTS, blocks_payload
from src.agent.tools.garmin_courses import slim_course_detail, slim_course_summary
from src.agent.tools.garmin_morning import MORNING_ACTIVITIES, activity_summary, morning_summary
from src.agent.tools.garmin_payloads import (
    slim_exercise_set,
    slim_hr_zones,
    slim_lap,
    strip_bulky_fields,
)
from src.agent.tools.garmin_trends import TREND_METRICS, GarminJson, trend_range, trend_rows
from src.agent.tools.integration_status import not_connected_result
from src.services.garmin_session import get_client, persist_tokens_if_changed
from src.utils.clock import local_today
from src.utils.logging import get_logger

logger = get_logger(__name__)


def get_garmin_client() -> Any | None:
    """Get an authenticated Garmin client for the current user.

    Sessions are cached per user (see garmin_session) so a turn that reads
    several endpoints pays the login round trips once, not once per call.
    Returns None if user is not connected to Garmin.
    """
    _, user_id = get_conversation_context()
    if not user_id:
        return None
    return get_client(user_id)


def _persist_refreshed_tokens(garmin: Any) -> None:
    """Save tokens after API calls, but only when garth actually rotated them."""
    _, user_id = get_conversation_context()
    if not user_id:
        return
    persist_tokens_if_changed(user_id, garmin)


def safe_api_call(garmin: Any, method_name: str, *args: Any, **kwargs: Any) -> Any:
    """Safely call a Garmin API method with error handling and token refresh."""
    try:
        method = getattr(garmin, method_name)
        result = method(*args, **kwargs)
        _persist_refreshed_tokens(garmin)
        return result
    except Exception as e:
        error_str = str(e).lower()
        if "expired" in error_str or "unauthorized" in error_str or "401" in error_str:
            raise Exception(
                "Garmin session has expired. Please reconnect your Garmin account in Settings."
            ) from e
        if "rate limit" in error_str or "too many" in error_str or "429" in error_str:
            raise Exception("Garmin rate limited. Please try again in a few minutes.") from e
        if "403" in error_str or "forbidden" in error_str:
            raise Exception(
                "Garmin API access denied. This data may not be available for your device."
            ) from e
        raise


# Max laps to expose per activity - covers interval sessions without letting a
# long auto-lapped ride (one lap per km) flood the context.
_MAX_LAPS = 40


def _gather(tasks: dict[str, Any]) -> None:
    """Run best-effort Garmin sub-fetches concurrently, swallowing failures.

    Each task runs in its own copy of the calling context, taken here in the
    caller's thread: the Garmin helpers read the conversation/user contextvars
    (safe_api_call saves refreshed tokens for that user), and a pool thread has
    none of its own. Copying inside the pool thread lost the user id, so no
    token refresh during a snapshot was ever saved (Dec 9 2026: sessions died
    every 2-3 days).
    """
    if not tasks:
        return

    def _run(label: str, fn: Any, context: Context) -> None:
        try:
            context.run(fn)
        except Exception as e:  # best-effort sub-fetch; the others still run
            logger.debug(
                "Garmin sub-fetch failed", extra={"fetch": label, "error": str(e)}, exc_info=True
            )

    jobs = [(label, fn, copy_context()) for label, fn in tasks.items()]
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        list(pool.map(lambda job: _run(*job), jobs))


def _attach_activity_breakdowns(garmin: Any, activity_id: str, payload: dict[str, Any]) -> None:
    """Best-effort attach per-set / HR-zone / per-lap breakdowns to an activity.

    Each lives in a dedicated Garmin endpoint that get_activity does not
    include, so they are fetched concurrently - run serially they tripled the
    wall-clock of every get_activity_details call. Any endpoint that errors or
    has no data is simply skipped: these enrich the activity but must never
    fail the details call.
    """

    def _sets() -> None:
        sets_result = safe_api_call(garmin, "get_activity_exercise_sets", activity_id)
        raw_sets = sets_result.get("exerciseSets") if isinstance(sets_result, dict) else sets_result
        if isinstance(raw_sets, list) and raw_sets:
            payload["exercise_sets"] = [
                slim_exercise_set(s) for s in raw_sets if isinstance(s, dict)
            ]

    def _zones() -> None:
        zones = safe_api_call(garmin, "get_activity_hr_in_timezones", activity_id)
        if isinstance(zones, list) and zones:
            payload["hr_zones"] = slim_hr_zones(zones)

    def _laps() -> None:
        # A single lap == the whole activity, already covered by the summary,
        # so only expose 2+ laps.
        splits = safe_api_call(garmin, "get_activity_splits", activity_id)
        laps = splits.get("lapDTOs") if isinstance(splits, dict) else None
        if isinstance(laps, list) and len(laps) >= 2:
            # cut: laps_note
            payload["laps"] = [slim_lap(lap, i) for i, lap in enumerate(laps[:_MAX_LAPS], start=1)]
            if len(laps) > _MAX_LAPS:
                payload["laps_note"] = f"showing first {_MAX_LAPS} of {len(laps)} laps"

    _gather({"exercise sets": _sets, "HR zones": _zones, "lap splits": _laps})


# Garmin's course-service (saved routes/courses) - not wrapped by the
# garminconnect library, so we hit the raw endpoints via connectapi.
_COURSE_LIST_URL = "/course-service/course"
_COURSE_DETAIL_URL = "/course-service/course/{}"


def _readiness_snapshot(garmin: Any, target_date: str, limit: int | None) -> dict[str, Any]:
    """Every "how recovered am I" metric in one concurrent fetch.

    Assessing readiness needs training readiness, sleep, HRV, daily stats (for
    Body Battery and resting HR), training status and recent activities. Asked
    one action at a time that is five or six tool calls, and each extra round
    re-sends the whole conversation to the model. Fetched together they cost
    roughly one Garmin round trip.

    Every section is independent and best-effort: a device that reports no HRV
    yields {"error": ...} under `hrv` while the rest of the snapshot stands.
    """
    payload: GarminJson = {"action": "get_readiness_snapshot", "date": target_date}

    def _section(key: str, method: str, *args: Any) -> Any:
        def run() -> None:
            try:
                payload[key] = strip_bulky_fields(safe_api_call(garmin, method, *args))
            except Exception as e:  # best-effort section; the error goes to the model
                logger.debug(
                    "Garmin readiness section failed", extra={"section": key}, exc_info=True
                )
                payload[key] = {"error": str(e)}

        return run

    start = (local_today() - timedelta(days=90)).isoformat()
    end = local_today().isoformat()

    def _activities() -> None:
        try:
            result = safe_api_call(garmin, "get_activities_by_date", start, end, None)
            if isinstance(result, list):
                total = len(result)
                result = result[: limit or 5]  # cut: recent_activities_note
                if total > len(result):
                    payload["recent_activities_note"] = (
                        f"the newest {len(result)} of {total} in the last 90 days "
                        "(get_activities lists them)"
                    )
            payload["recent_activities"] = strip_bulky_fields(result, max_list_items=50)
        except Exception as e:  # best-effort section; the error goes to the model
            logger.debug(
                "Garmin readiness section failed",
                extra={"section": "recent_activities"},
                exc_info=True,
            )
            payload["recent_activities"] = {"error": str(e)}

    _gather(
        {
            "training readiness": _section(
                "training_readiness", "get_training_readiness", target_date
            ),
            "sleep": _section("sleep", "get_sleep_data", target_date),
            "HRV": _section("hrv", "get_hrv_data", target_date),
            "daily stats": _section("stats", "get_stats", target_date),
            "training status": _section("training_status", "get_training_status", target_date),
            "recent activities": _activities,
        }
    )
    return payload


_GARMIN_ACTIONS = {
    "get_readiness_snapshot",
    "get_morning_summary",
    "get_stats",
    "get_heart_rates",
    "get_sleep_data",
    "get_stress_data",
    "get_hrv_data",
    "get_spo2_data",
    "get_body_composition",
    "get_activities",
    "get_activity_details",
    "get_activity_blocks",
    "get_training_readiness",
    "get_training_status",
    "get_steps",
    "get_courses",
    "get_course_details",
    "get_trend",
}


@tool
def garmin_connect(
    action: str,
    date_str: str | None = None,
    activity_id: str | None = None,
    limit: int | None = None,
    activity_type: str | None = None,
    course_id: str | None = None,
    metric: str | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    segments: str | None = None,
) -> str:
    """Read health, fitness, and training data from the user's Garmin Connect account (read-only).

    Needs the user's Garmin connected in Settings. A "Garmin disconnected" /
    "Garmin not connected" result says which case applies - follow its message
    (warn the user, point them to Settings); never act as if you cannot use Garmin.

    Actions (date_str is YYYY-MM-DD, default today; sleep defaults to last night):
    - get_readiness_snapshot: PREFERRED for "how am I / how recovered / what should I
      train today" - readiness, sleep, HRV, daily stats, training status AND recent
      activities in ONE call (instead of five). Optional date_str, limit (activities,
      default 5). A section the device does not report is {"error": ...}; the rest is valid.
    - get_morning_summary: the same cut to the morning numbers (~1k chars) for a quick
      daily check-in. Optional date_str.
    - Single metrics (optional date_str): get_stats (steps, calories, active minutes,
      Body Battery - use `bodyBatteryAtWakeTime` for the morning value - and resting HR),
      get_heart_rates, get_sleep_data, get_stress_data, get_hrv_data, get_spo2_data,
      get_body_composition, get_training_readiness, get_training_status, get_steps.
    - get_trend (metric): one metric per day over a range in ONE call - for "this
      week's sleep", "HRV over two weeks", "resting HR trend". metric: sleep, hrv,
      resting_hr, training_readiness, body_battery, stress, steps, weight. Optional
      start_date/end_date (default the last 7 days, at most 31).
    - get_activities: recent activities. Optional limit (default 10), activity_type,
      start_date/end_date (default the last 90 days).
    - get_activity_details (activity_id): one activity with strength sets (reps,
      weight), minutes per HR zone, and laps.
    - get_activity_blocks (activity_id): the workout blocks of a ride recorded as one
      lap, found server-side in the 1 s stream - per block avg/normalized power, avg/max
      HR, cadence, Pw:HR decoupling - plus pauses and a per-minute profile. Optional
      segments to measure exact windows instead (e.g. the planned steps).
    - get_courses: saved routes with distance and climb. Optional activity_type.
    - get_course_details (course_id): elevation profile and derived climbs.

    Args:
        action: One of the actions above
        date_str: Date as YYYY-MM-DD
        activity_id: Activity ID for get_activity_details / get_activity_blocks
        limit: Number of activities
        activity_type: Filter for get_activities / get_courses, e.g. "running", "cycling"
        course_id: Course ID for get_course_details
        metric: Metric for get_trend
        start_date: Range start, YYYY-MM-DD (get_trend, get_activities)
        end_date: Range end, inclusive, YYYY-MM-DD (get_trend, get_activities)
        segments: get_activity_blocks windows on the activity clock, "10:00-30:00, 0:35:00-0:55:00"
    """
    logger.info("garmin_connect called", extra={"action": action, "metric": metric})

    garmin = get_garmin_client()
    if not garmin:
        return not_connected_result("garmin")

    target_date = date_str or local_today().isoformat()

    try:
        if action == "get_readiness_snapshot":
            return json.dumps(_readiness_snapshot(garmin, target_date, limit))

        if action == "get_morning_summary":
            snapshot = _readiness_snapshot(garmin, target_date, MORNING_ACTIVITIES)
            return json.dumps(morning_summary(snapshot, target_date))

        if action in _DAILY_ACTIONS:
            api_method, result_key = _DAILY_ACTIONS[action]
            result = safe_api_call(garmin, api_method, target_date)
            return json.dumps(
                {"action": action, "date": target_date, result_key: strip_bulky_fields(result)}
            )

        handlers: dict[str, Callable[[], str]] = {
            "get_activities": lambda: _activities_result(
                garmin, limit, activity_type, start_date, end_date
            ),
            "get_trend": lambda: _trend_result(garmin, metric, start_date, end_date),
            "get_activity_details": lambda: _activity_details_result(garmin, activity_id),
            "get_activity_blocks": lambda: _activity_blocks_result(garmin, activity_id, segments),
            "get_courses": lambda: _courses_result(garmin, activity_type),
            "get_course_details": lambda: _course_details_result(garmin, course_id),
        }
        if handler := handlers.get(action):
            return handler()
        return tool_error(f"Unknown action: {action}", available_actions=sorted(_GARMIN_ACTIONS))

    except Exception as e:
        logger.exception("Garmin tool error", extra={"action": action, "error": str(e)})
        return tool_error(str(e), action=action)


# One-day reads: action -> (Garmin API method, result key)
_DAILY_ACTIONS = {
    "get_stats": ("get_stats", "stats"),
    "get_heart_rates": ("get_heart_rates", "heart_rates"),
    "get_sleep_data": ("get_sleep_data", "sleep"),
    "get_stress_data": ("get_stress_data", "stress"),
    "get_hrv_data": ("get_hrv_data", "hrv"),
    "get_spo2_data": ("get_spo2_data", "spo2"),
    "get_body_composition": ("get_body_composition", "body_composition"),
    "get_training_readiness": ("get_training_readiness", "training_readiness"),
    "get_training_status": ("get_training_status", "training_status"),
    "get_steps": ("get_steps_data", "steps"),
}


# get_activities returns this many activities in full, more as summaries
_FULL_ACTIVITIES = 10


def _activity_id(activity: object) -> object:
    return activity.get("activityId") if isinstance(activity, dict) else None


def _activities_by_date(garmin: object, start: str, end: str, activity_type: str | None) -> object:
    """Activities in a range of one type: Garmin filters parent types ("running")
    itself; a subtype ("trail_running") it refuses is filtered here."""
    try:
        return safe_api_call(garmin, "get_activities_by_date", start, end, activity_type)
    except Exception as e:
        # Dec 9 2026 prod: HTTP 400 "Activity type cannot be an activity sub type"
        if not activity_type or "sub type" not in str(e).lower():
            raise
    everything = safe_api_call(garmin, "get_activities_by_date", start, end, None)
    if not isinstance(everything, list):
        return everything
    return [
        a
        for a in everything
        if isinstance(a, dict) and (a.get("activityType") or {}).get("typeKey") == activity_type
    ]


def _activities_result(
    garmin: Any,
    limit: int | None,
    activity_type: str | None,
    start_date: str | None = None,
    end_date: str | None = None,
) -> str:
    """Activities in a range (default the last 90 days), newest `limit` (default 10)."""
    start = start_date or (local_today() - timedelta(days=90)).isoformat()
    end = end_date or local_today().isoformat()
    result = _activities_by_date(garmin, start, end, activity_type)
    total = len(result) if isinstance(result, list) else 0
    if isinstance(result, list):
        result = result[: limit or 10]  # cut: count and total below
    shown = len(result) if isinstance(result, list) else 0
    # Up to 10 in full; a longer list as headline numbers, all of them (Dec 9
    # 2026 review: past 50 the list became "[N items omitted]", nothing to count)
    activities: object
    if isinstance(result, list) and shown > _FULL_ACTIVITIES:
        activities = [{"id": _activity_id(a), **activity_summary(a)} for a in result]
    else:
        activities = strip_bulky_fields(result, max_list_items=50)
    payload: dict[str, object] = {
        "action": "get_activities",
        "count": shown,
        "activities": activities,
    }
    # Dec 9 2026: the newest 10 came back as count 10, read as every activity
    # in the range ("how many runs this month?")
    if total > shown:
        payload["total_in_range"] = total
        payload["incomplete"] = (
            f"{total - shown} more activities in {start}..{end}. Raise limit (or narrow "
            "the dates) before counting or saying that's all."
        )
    return json.dumps(payload)


def _trend_result(
    garmin: object, metric: str | None, start_date: str | None, end_date: str | None
) -> str:
    if metric not in TREND_METRICS:
        return tool_error(
            f"metric must be one of: {', '.join(TREND_METRICS)}", retriable=bool(metric)
        )
    bounds = trend_range(start_date, end_date)
    if isinstance(bounds, str):
        return tool_error(bounds)
    start, end = (day.isoformat() for day in bounds)
    payload = safe_api_call(garmin, TREND_METRICS[metric][0], start, end)
    rows = trend_rows(metric, payload)
    result: dict[str, object] = {
        "action": "get_trend",
        "metric": metric,
        "start": start,
        "end": end,
        "days": rows,
    }
    if not rows:
        result["note"] = f"Garmin has no {metric} data for these dates"
    return json.dumps(result)


def _activity_details_result(garmin: Any, activity_id: str | None) -> str:
    if not activity_id:
        return tool_error("activity_id is required for get_activity_details")
    result = safe_api_call(garmin, "get_activity", activity_id)
    payload: GarminJson = {
        "action": "get_activity_details",
        "activity_id": activity_id,
        "activity": strip_bulky_fields(result),
    }
    # get_activity returns only summaryDTO. The granular breakdowns
    # (strength sets, HR time-in-zone, per-lap splits) each live in a
    # separate endpoint - attach them best-effort.
    _attach_activity_breakdowns(garmin, activity_id, payload)
    summary = result.get("summaryDTO") if isinstance(result, dict) else None
    has_power = isinstance(summary, dict) and bool(
        summary.get("normalizedPower") or summary.get("averagePower")
    )
    if has_power and "laps" not in payload:
        payload["next_step"] = (
            "Recorded as one lap: for numbers per workout block (power, HR, cadence, "
            "decoupling) call get_activity_blocks with this activity_id."
        )
    return json.dumps(payload)


def _activity_blocks_result(garmin: object, activity_id: str | None, segments: str | None) -> str:
    """Blocks of one activity from its full 1 s stream (garmin_blocks.py)."""
    if not activity_id:
        return tool_error("activity_id is required for get_activity_blocks")
    started = time.monotonic()
    details = safe_api_call(
        garmin, "get_activity_details", activity_id, maxchart=DETAILS_MAX_POINTS, maxpoly=0
    )
    details = details if isinstance(details, dict) else {}
    result = blocks_payload(details, segments)
    if isinstance(result, str):
        return tool_error(result, action="get_activity_blocks")
    text = json.dumps({"action": "get_activity_blocks", "activity_id": activity_id, **result})
    logger.info(
        "Garmin activity blocks",
        extra={
            "mode": "segments" if result["source"] == "your segments" else "auto",
            "rows": len(details.get("activityDetailMetrics") or []),
            "blocks": len(result["blocks"]),
            "pauses": len(result["pauses"]),
            "chars": len(text),
            "elapsed_ms": round((time.monotonic() - started) * 1000),
        },
    )
    return text


def _courses_result(garmin: Any, activity_type: str | None) -> str:
    result = safe_api_call(garmin, "connectapi", _COURSE_LIST_URL)
    courses = (
        [slim_course_summary(c) for c in result if isinstance(c, dict)]
        if isinstance(result, list)
        else []
    )
    if activity_type:
        courses = [c for c in courses if activity_type in (c.get("activity_type") or "")]
    return json.dumps({"action": "get_courses", "count": len(courses), "courses": courses})


def _course_details_result(garmin: Any, course_id: str | None) -> str:
    if not course_id:
        return tool_error("course_id is required for get_course_details")
    result = safe_api_call(garmin, "connectapi", _COURSE_DETAIL_URL.format(course_id))
    return json.dumps({"action": "get_course_details", "course": slim_course_detail(result)})


def is_garmin_available() -> bool:
    """Check if garminconnect package is installed."""
    try:
        import garminconnect  # noqa: F401, PLC0415 - the import is the availability probe

        return True
    except ImportError:
        return False
