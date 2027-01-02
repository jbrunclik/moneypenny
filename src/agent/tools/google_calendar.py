"""Google Calendar management tool."""

import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, date, datetime, timedelta
from typing import Any
from urllib.parse import quote

import httpx
from langchain_core.tools import tool

from src.agent.tools.context import get_conversation_context
from src.agent.tools.errors import action_result, tool_error
from src.agent.tools.integration_status import not_connected_result
from src.agent.tools.permission_check import call_arguments, check_autonomous_permission
from src.auth.google_calendar import (
    GoogleCalendarAuthError,
    get_valid_access_token,
)
from src.config import Config
from src.db.models import db
from src.utils.clock import app_tz, local_date_start, local_day_start, to_api, utc_now
from src.utils.logging import get_logger

logger = get_logger(__name__)

# A calendar API object or a tool result
_Json = dict[str, Any]


def _is_google_calendar_configured() -> bool:
    return bool(Config.GOOGLE_CALENDAR_CLIENT_ID and Config.GOOGLE_CALENDAR_CLIENT_SECRET)


class CalendarDisconnectedError(Exception):
    """Google Calendar still rejects the token after a refresh (grant revoked)."""


def _get_google_calendar_access_token() -> tuple[str, str | None] | None:
    """Fetch the user's Google Calendar access token, refreshing if needed.

    Uses the shared concurrency-safe refresh helper (previously a divergent
    copy of the route logic with an unlocked read-refresh-write race).
    """
    _, user_id = get_conversation_context()
    if not user_id:
        return None

    user = db.get_user_by_id(user_id)
    if not user or not user.google_calendar_access_token:
        return None

    try:
        access_token = get_valid_access_token(user_id)
    except GoogleCalendarAuthError:
        logger.warning(
            "Refreshing Google Calendar token failed",
            extra={"user_id": user_id},
        )
        return None
    if not access_token:
        return None

    return access_token, user.google_calendar_email


def _bound(value: str) -> datetime:
    """A time_min/time_max as an aware datetime (a bound without an offset is
    the app's local time)."""
    moment = datetime.fromisoformat(value.replace("Z", "+00:00"))  # tz-naive: offset checked below
    return moment if moment.tzinfo else moment.replace(tzinfo=app_tz())


def _calendar_time_range(
    time_min: str | None, time_max: str | None, default_days: int = 7
) -> tuple[str, str]:
    """(time_min, time_max): a half range keeps the half given and spans
    default_days from it; none starts at local midnight today. Dec 9 2026: a
    lone bound was dropped for "the next 7 days from now", and "now" lost the
    day's earlier meetings. Every bound goes out with an offset: Google
    rejects one without (400 Bad Request), and the Dec 10 2026 briefing
    prefetch sent local "YYYY-MM-DDT00:00:00"."""
    span = timedelta(days=default_days)
    if time_min and time_max:
        return to_api(_bound(time_min)), to_api(_bound(time_max))
    if time_min:
        return to_api(_bound(time_min)), to_api(_bound(time_min) + span)
    if time_max:
        return to_api(_bound(time_max) - span), to_api(_bound(time_max))
    start = local_day_start(utc_now())
    return to_api(start), to_api(start + span)


def _send_calendar_request(
    method: str,
    url: str,
    token: str,
    params: dict[str, Any] | None,
    data: dict[str, Any] | None,
) -> httpx.Response:
    """Send one Google Calendar API request with the given HTTP method."""
    headers = {"Authorization": f"Bearer {token}"}
    if method == "GET":
        response = httpx.get(
            url,
            headers=headers,
            params=params,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
            follow_redirects=True,
        )
    elif method == "POST":
        headers["Content-Type"] = "application/json"
        response = httpx.post(
            url,
            headers=headers,
            params=params,
            json=data,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
        )
    elif method == "PATCH":
        headers["Content-Type"] = "application/json"
        response = httpx.patch(
            url,
            headers=headers,
            params=params,
            json=data,
            timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS,
        )
    elif method == "DELETE":
        response = httpx.delete(
            url, headers=headers, params=params, timeout=Config.GOOGLE_CALENDAR_API_TIMEOUT_SECONDS
        )
    else:
        raise ValueError(f"Unsupported HTTP method: {method}")
    return response


def _google_calendar_api_request(
    method: str,
    endpoint: str,
    token: str,
    params: dict[str, Any] | None = None,
    data: dict[str, Any] | None = None,
    _retry_on_401: bool = True,
) -> dict[str, Any] | list[dict[str, Any]] | None:
    """Call the Google Calendar REST API. Retries once on 401 after refreshing the token."""
    url = f"{Config.GOOGLE_CALENDAR_API_BASE_URL}{endpoint}"

    try:
        response = _send_calendar_request(method, url, token, params, data)
    except httpx.HTTPError as exc:  # pragma: no cover - network failure
        logger.exception(
            "Google Calendar API request failed",
            extra={"endpoint": endpoint, "error": str(exc)},
        )
        raise Exception("Failed to connect to Google Calendar") from exc

    if response.status_code == 204:
        return None

    # Retry once on 401 by forcing a token refresh
    if response.status_code == 401 and _retry_on_401:
        logger.info(
            "Google Calendar API returned 401, attempting token refresh and retry",
            extra={"endpoint": endpoint},
        )
        refreshed_token_info = _get_google_calendar_access_token()
        if refreshed_token_info:
            new_token = refreshed_token_info[0]
            return _google_calendar_api_request(
                method, endpoint, new_token, params=params, data=data, _retry_on_401=False
            )

    if response.status_code == 401:
        # Still unauthorized after a forced refresh: the grant is gone
        raise CalendarDisconnectedError("Google Calendar rejected the refreshed token")

    if response.status_code >= 400:
        logger.warning(
            "Google Calendar API error",
            extra={
                "endpoint": endpoint,
                "status_code": response.status_code,
                "error": response.text,
            },
        )
        raise Exception(f"Google Calendar API error ({response.status_code}): {response.text}")

    result: dict[str, Any] | list[dict[str, Any]] = response.json()
    return result


def _events_path(calendar_id: str, event_id: str | None = None) -> str:
    """The events endpoint of a calendar, or one event's, with the ids escaped
    (a holiday calendar's id holds a "#", which cut the rest of the address off)."""
    path = f"/calendars/{quote(calendar_id, safe='')}/events"
    return f"{path}/{quote(event_id, safe='')}" if event_id else path


def _format_calendar_event(event: dict[str, Any]) -> dict[str, Any]:
    """Normalize Google Calendar event payload."""
    formatted: dict[str, Any] = {
        "id": event.get("id"),
        "summary": event.get("summary"),
        "description": event.get("description"),
        "status": event.get("status"),
        "creator": event.get("creator", {}).get("email"),
        "organizer": event.get("organizer", {}).get("email"),
        "html_link": event.get("htmlLink"),
        "hangout_link": event.get("hangoutLink"),
        "conference": event.get("conferenceData", {}).get("entryPoints"),
        "location": event.get("location"),
    }

    if event.get("start"):
        start = event["start"]
        if start.get("dateTime"):
            formatted["start"] = start["dateTime"]
            formatted["start_timezone"] = start.get("timeZone")
        elif start.get("date"):
            formatted["start_date"] = start["date"]

    if event.get("end"):
        end = event["end"]
        if end.get("dateTime"):
            formatted["end"] = end["dateTime"]
            formatted["end_timezone"] = end.get("timeZone")
        elif end.get("date"):
            formatted["end_date"] = end["date"]

    if event.get("attendees"):
        formatted["attendees"] = [
            {
                "email": attendee.get("email"),
                "response_status": attendee.get("responseStatus"),
                "self": attendee.get("self", False),
                "organizer": attendee.get("organizer", False),
            }
            for attendee in event["attendees"]
        ]

    if event.get("reminders"):
        formatted["reminders"] = event["reminders"].get("overrides")

    if event.get("recurrence"):
        formatted["recurrence"] = event["recurrence"]

    return formatted


def _selected_calendar_ids() -> list[str]:
    """The calendars the user selected in Settings ("primary" when none)."""
    _, user_id = get_conversation_context()
    if user_id:
        user = db.get_user_by_id(user_id)
        if user and user.google_calendar_selected_ids:
            return list(user.google_calendar_selected_ids)
    return ["primary"]


def _google_calendar_list_calendars(token: str) -> dict[str, Any]:
    """List calendars - filtered to only show user's selected calendars."""
    selected_calendar_ids = _selected_calendar_ids()

    calendars = _google_calendar_api_request("GET", "/users/me/calendarList", token)
    if not isinstance(calendars, dict):
        raise Exception("Unexpected response from Google Calendar")
    entries = calendars.get("items", [])

    # Filter to only show selected calendars
    # Note: Google API returns actual calendar ID (email), but we store "primary" as alias
    formatted = [
        {
            "id": cal.get("id"),
            "summary": cal.get("summary"),
            "primary": cal.get("primary", False),
            "access_role": cal.get("accessRole"),
            "time_zone": cal.get("timeZone"),
        }
        for cal in entries
        if (
            cal.get("id") in selected_calendar_ids
            or (cal.get("primary", False) and "primary" in selected_calendar_ids)
        )
    ]

    return {"action": "list_calendars", "count": len(formatted), "calendars": formatted}


def _google_calendar_list_events(
    token: str,
    calendar_id: str,
    time_min: str | None,
    time_max: str | None,
    max_results: int | None,
    query: str | None,
) -> _Json:
    time_min_val, time_max_val = _calendar_time_range(time_min, time_max)
    params: dict[str, Any] = {
        "timeMin": time_min_val,
        "timeMax": time_max_val,
        "singleEvents": True,
        "orderBy": "startTime",
    }
    if query:
        params["q"] = query
    if max_results:
        params["maxResults"] = max(1, min(max_results, 100))

    events = _google_calendar_api_request("GET", _events_path(calendar_id), token, params=params)
    if not isinstance(events, dict):
        raise Exception("Unexpected response from Google Calendar")
    formatted_events = [_format_calendar_event(e) for e in events.get("items", [])]
    result = {
        "action": "list_events",
        "calendar_id": calendar_id,
        "time_min": time_min_val,
        "time_max": time_max_val,
        "count": len(formatted_events),
        "events": formatted_events,
    }
    # Directive on the result, where the model reads it: a cut list read as
    # the whole range ("that's everything on Friday")
    if events.get("nextPageToken"):
        result["incomplete"] = (
            f"More events exist in this range beyond these {len(formatted_events)}. "
            "Narrow time_min/time_max or raise max_results before saying that's everything."
        )
    return result


def _google_calendar_get_event(token: str, calendar_id: str, event_id: str) -> dict[str, Any]:
    event = _google_calendar_api_request("GET", _events_path(calendar_id, event_id), token)
    if not isinstance(event, dict):
        raise Exception("Unexpected response when fetching event")
    return {"action": "get_event", "event": _format_calendar_event(event)}


def _build_event_times(
    start_time: str | None,
    end_time: str | None,
    timezone: str | None,
    all_day: bool | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    tz = timezone or "UTC"
    if all_day:
        if not start_time:
            raise Exception("start_time is required for all-day events")
        start = {"date": start_time}
        end = {"date": end_time or start_time}
    else:
        if not start_time or not end_time:
            raise Exception("start_time and end_time are required")
        start = {"dateTime": start_time, "timeZone": tz}
        end = {"dateTime": end_time, "timeZone": tz}
    return start, end


def _build_event_payload(
    summary: str | None,
    description: str | None,
    location: str | None,
    start_time: str | None,
    end_time: str | None,
    timezone: str | None,
    all_day: bool | None,
    attendees: list[str] | None,
    reminders: list[int] | None,
    recurrence: list[str] | None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    if summary is not None:
        payload["summary"] = summary
    if description is not None:
        payload["description"] = description
    if location is not None:
        payload["location"] = location

    if start_time or end_time:
        start, end = _build_event_times(start_time, end_time, timezone, all_day)
        payload["start"] = start
        payload["end"] = end

    if attendees is not None:
        payload["attendees"] = [{"email": email.strip()} for email in attendees if email.strip()]

    if reminders is not None:
        overrides = [{"method": "popup", "minutes": max(0, int(minutes))} for minutes in reminders]
        payload["reminders"] = {"useDefault": False, "overrides": overrides}

    if recurrence is not None:
        payload["recurrence"] = recurrence

    return payload


def _google_calendar_create_event(
    token: str,
    calendar_id: str,
    summary: str | None,
    description: str | None,
    location: str | None,
    start_time: str | None,
    end_time: str | None,
    timezone: str | None,
    all_day: bool | None,
    attendees: list[str] | None,
    reminders: list[int] | None,
    recurrence: list[str] | None,
    conference: bool | None,
    send_updates: str | None,
) -> dict[str, Any]:
    if not summary:
        raise Exception("summary is required to create an event")

    payload = _build_event_payload(
        summary,
        description,
        location,
        start_time,
        end_time,
        timezone,
        all_day,
        attendees,
        reminders,
        recurrence,
    )
    params: dict[str, Any] = {}
    if conference:
        params["conferenceDataVersion"] = 1
        payload.setdefault("conferenceData", {}).setdefault(
            "createRequest", {"requestId": str(uuid.uuid4())}
        )
    if send_updates:
        params["sendUpdates"] = send_updates

    event = _google_calendar_api_request(
        "POST", _events_path(calendar_id), token, params=params, data=payload
    )
    if not isinstance(event, dict):
        raise Exception("Unexpected response when creating event")
    return {"action": "create_event", "event": _format_calendar_event(event)}


def _google_calendar_update_event(
    token: str,
    calendar_id: str,
    event_id: str,
    summary: str | None,
    description: str | None,
    location: str | None,
    start_time: str | None,
    end_time: str | None,
    timezone: str | None,
    all_day: bool | None,
    attendees: list[str] | None,
    reminders: list[int] | None,
    recurrence: list[str] | None,
    conference: bool | None,
    send_updates: str | None,
) -> dict[str, Any]:
    payload = _build_event_payload(
        summary,
        description,
        location,
        start_time,
        end_time,
        timezone,
        all_day,
        attendees,
        reminders,
        recurrence,
    )

    if not payload and not conference:
        return {"error": "No fields to update provided"}

    params: dict[str, Any] = {}
    if conference:
        params["conferenceDataVersion"] = 1
    if send_updates:
        params["sendUpdates"] = send_updates

    event = _google_calendar_api_request(
        "PATCH",
        _events_path(calendar_id, event_id),
        token,
        params=params,
        data=payload,
    )
    if not isinstance(event, dict):
        raise Exception("Unexpected response when updating event")
    return {"action": "update_event", "event": _format_calendar_event(event)}


def _google_calendar_delete_event(
    token: str, calendar_id: str, event_id: str, send_updates: str | None
) -> dict[str, Any]:
    params = {"sendUpdates": send_updates} if send_updates else None
    _google_calendar_api_request(
        "DELETE", _events_path(calendar_id, event_id), token, params=params
    )
    return {
        "action": "delete_event",
        "success": True,
        "event_id": event_id,
        "calendar_id": calendar_id,
        "message": "Event deleted",
    }


def _google_calendar_respond_event(
    token: str,
    calendar_id: str,
    event_id: str,
    response_status: str,
    user_email: str | None,
    send_updates: str | None,
) -> dict[str, Any]:
    if not user_email:
        raise Exception(
            "Connected Google account email unknown. Ask the user to reconnect Google Calendar."
        )
    allowed_status = {"accepted", "tentative", "declined"}
    status_lower = response_status.lower()
    if status_lower not in allowed_status:
        raise Exception("response_status must be one of 'accepted', 'tentative', or 'declined'")

    payload = {
        "attendees": [
            {
                "email": user_email,
                "responseStatus": status_lower,
            }
        ]
    }
    params = {"sendUpdates": send_updates} if send_updates else None
    event = _google_calendar_api_request(
        "PATCH",
        _events_path(calendar_id, event_id),
        token,
        params=params,
        data=payload,
    )
    if not isinstance(event, dict):
        raise Exception("Unexpected response when updating RSVP")
    return {
        "action": "respond_event",
        "event": _format_calendar_event(event),
        "response_status": status_lower,
    }


# Map of action names for validation
_CALENDAR_ACTIONS = {
    "list_calendars",
    "list_events",
    "get_event",
    "create_event",
    "update_event",
    "delete_event",
    "respond_event",
}


@tool
def google_calendar(
    action: str,
    calendar_id: str | None = None,
    event_id: str | None = None,
    time_min: str | None = None,
    time_max: str | None = None,
    max_results: int | None = None,
    query: str | None = None,
    summary: str | None = None,
    description: str | None = None,
    location: str | None = None,
    start_time: str | None = None,
    end_time: str | None = None,
    all_day: bool | None = None,
    timezone: str | None = None,
    attendees: list[str] | None = None,
    reminders: list[int] | None = None,
    recurrence: list[str] | None = None,
    conference: bool | None = None,
    response_status: str | None = None,
    send_updates: str | None = None,
) -> str:
    """Manage Google Calendar events and calendars.

    Actions:
    - "list_calendars": List calendars available to the user.
    - "list_events": List events within a time range. Without calendar_id (or
      with "primary") it covers every calendar the user selected, merged;
      name another calendar_id to list that one alone. Over a range longer than
      about a week events come without their details (notes, attendees, call link).
    - "get_event": Fetch a single event in full by event_id and its calendar_id.
    - "create_event": Create a new event (requires summary, start_time, end_time or all_day date).
    - "update_event": Update an existing event (requires event_id and at least one field to change).
    - "delete_event": Delete an event permanently (requires event_id).
    - "respond_event": RSVP to an event invitation (event_id + response_status: accepted/tentative/declined).

    Dates must be ISO 8601 strings. Use calendar_id="primary" when unsure.
    Use Todoist for flexible tasks and Google Calendar for time-bound commitments.
    """

    if not _is_google_calendar_configured():
        return tool_error("Google Calendar integration not configured", retriable=False)

    token_info = _get_google_calendar_access_token()
    if not token_info:
        return not_connected_result("google_calendar")

    # The gate sees the whole call: in a run update_event is gated only when
    # times or attendees change; in chat a delete waits on the turn's card
    if held := check_autonomous_permission(
        "google_calendar", call_arguments(google_calendar, locals())
    ):
        return held

    token, calendar_email = token_info
    every_selected = calendar_id in (None, "primary")
    calendar_id = calendar_id or "primary"

    missing = _missing_event_args(action, event_id, response_status)
    if missing:
        return tool_error(missing)

    # Checked above for every action that uses them
    eid = event_id or ""
    # create_event's and update_event's shared trailing arguments, in order
    fields = (
        summary,
        description,
        location,
        start_time,
        end_time,
        timezone,
        all_day,
        attendees,
        reminders,
        recurrence,
        conference,
        send_updates,
    )
    handlers: dict[str, Callable[[], Any]] = {
        "list_calendars": lambda: _google_calendar_list_calendars(token),
        "list_events": lambda: _compact_long_listing(
            _google_calendar_list_selected_events(token, time_min, time_max, max_results, query)
            if every_selected
            else _google_calendar_list_events(
                token, calendar_id, time_min, time_max, max_results, query
            )
        ),
        "get_event": lambda: _google_calendar_get_event(token, calendar_id, eid),
        "create_event": lambda: _google_calendar_create_event(token, calendar_id, *fields),
        "update_event": lambda: _google_calendar_update_event(token, calendar_id, eid, *fields),
        "delete_event": lambda: _google_calendar_delete_event(
            token, calendar_id, eid, send_updates
        ),
        "respond_event": lambda: _google_calendar_respond_event(
            token, calendar_id, eid, response_status or "", calendar_email, send_updates
        ),
    }
    return _run_calendar_action(action, handlers.get(action))


def _run_calendar_action(action: str, handler: Callable[[], Any] | None) -> str:
    """Run the action's handler and shape its result or error for the model."""
    if handler is None:
        return tool_error(f"Unknown action: {action}", available_actions=list(_CALENDAR_ACTIONS))

    try:
        return action_result(handler())

    except CalendarDisconnectedError:
        return not_connected_result("google_calendar", was_connected=True)
    except Exception as exc:  # pragma: no cover - network interaction
        logger.exception(
            "Google Calendar tool error",
            extra={"action": action, "error": str(exc)},
        )
        return tool_error(str(exc), action=action)


def _start_key(event: _Json) -> datetime:
    """When an event starts, for ordering events merged from several calendars
    (an all-day event sorts at local midnight of its date)."""
    try:
        if event.get("start"):
            # tz-naive: a timed event's dateTime carries its offset
            return datetime.fromisoformat(event["start"]).astimezone(UTC)
        if event.get("start_date"):
            return local_date_start(date.fromisoformat(event["start_date"]))
    except ValueError:
        pass
    return datetime.max.replace(tzinfo=UTC)


def _merged_events(listings: dict[str, _Json]) -> list[_Json]:
    """The calendars' events in start order, each tagged with its calendar, and
    one meeting on two selected calendars (or "primary" and its own id) once."""
    events: list[_Json] = []
    seen: set[str] = set()
    for calendar_id, listing in listings.items():
        for event in listing["events"]:
            if event.get("id") in seen:
                continue
            seen.add(event.get("id") or "")
            events.append({**event, "calendar_id": calendar_id})
    return sorted(events, key=_start_key)


# What a compact event keeps, and the details it only names
_COMPACT_FIELDS = ("summary", "start", "end", "start_date", "end_date", "location")
_DETAIL_FIELDS = ("description", "attendees", "conference")

_COMPACT_NOTE = (
    "Long range, so this list has every event but not its details: `more` names what an "
    "event also has. When the answer needs any of it (notes, who is invited, the call "
    'link), fetch it before answering: action="get_event" with that event\'s id as event_id '
    "and its calendar_id - several in one step if needed - or list_events again over a "
    f"range of up to {Config.GOOGLE_CALENDAR_DETAILED_MAX_DAYS} days, which has the details."
)


def _compact_event(event: _Json, calendar_id: str) -> _Json:
    """An event's title, time and place, with the ids get_event needs and the
    names of the details left out."""
    compact: _Json = {"id": event.get("id"), "calendar_id": event.get("calendar_id", calendar_id)}
    compact |= {key: event[key] for key in _COMPACT_FIELDS if event.get(key)}
    if event.get("status") not in (None, "confirmed"):
        compact["status"] = event["status"]
    # A declined meeting does not take the user's time
    mine = next((a for a in event.get("attendees") or [] if a.get("self")), None)
    if mine and mine.get("response_status") != "accepted":
        compact["my_response"] = mine.get("response_status")
    if more := [key for key in _DETAIL_FIELDS if event.get(key)]:
        compact["more"] = more
    return compact


def _compact_long_listing(listing: _Json) -> _Json:
    """The listing without its events' details when it spans more than
    GOOGLE_CALENDAR_DETAILED_MAX_DAYS. Jan 2 2027: six weeks in full were 381k
    characters, re-sent on every later call of the turn ($0.87)."""
    span = _bound(listing["time_max"]) - _bound(listing["time_min"])
    if span <= timedelta(days=Config.GOOGLE_CALENDAR_DETAILED_MAX_DAYS):
        return listing
    calendar_id = str(listing.get("calendar_id") or "primary")
    events = [_compact_event(event, calendar_id) for event in listing["events"]]
    logger.info(
        "Calendar list compacted",
        extra={
            "days": span.days,
            "events": len(events),
            "chars_before": len(str(listing["events"])),
            "chars_after": len(str(events)),
        },
    )
    return {**listing, "compact": _COMPACT_NOTE, "events": events}


def _google_calendar_list_selected_events(
    token: str,
    time_min: str | None,
    time_max: str | None,
    max_results: int | None,
    query: str | None,
) -> _Json:
    """list_events over every calendar the user selected, merged in start order.

    Dec 9 2026: the briefing listed "primary" while its user had a personal
    calendar selected too, so every briefing missed that calendar's events.
    """
    calendar_ids = _selected_calendar_ids()
    if len(calendar_ids) == 1:
        return _google_calendar_list_events(
            token, calendar_ids[0], time_min, time_max, max_results, query
        )
    time_min_val, time_max_val = _calendar_time_range(time_min, time_max)
    listings: dict[str, _Json] = {}
    unavailable: list[str] = []
    last_error: Exception | None = None
    for calendar_id in calendar_ids:
        try:
            listings[calendar_id] = _google_calendar_list_events(
                token, calendar_id, time_min_val, time_max_val, max_results, query
            )
        except CalendarDisconnectedError:
            raise
        except Exception as error:  # noqa: BLE001 - one calendar failing must not hide the rest
            # A calendar id is often an email and the error carries Google's
            # body: log the position and the error type only
            logger.warning(
                "Listing one calendar failed",
                extra={
                    "calendar_index": calendar_ids.index(calendar_id),
                    "error_type": type(error).__name__,
                },
            )
            unavailable.append(calendar_id)
            last_error = error
    if last_error is not None and not listings:
        raise last_error
    events = _merged_events(listings)
    incomplete = [cid for cid, listing in listings.items() if listing.get("incomplete")]
    result: _Json = {
        "action": "list_events",
        "calendars": calendar_ids,
        "time_min": time_min_val,
        "time_max": time_max_val,
        "count": len(events),
        "events": events,
    }
    if unavailable:
        result["unavailable_calendars"] = unavailable
    if incomplete:
        result["incomplete"] = (
            f"More events exist in this range in {', '.join(incomplete)}. "
            "Narrow time_min/time_max or raise max_results before saying that's everything."
        )
    return result


def _missing_event_args(
    action: str, event_id: str | None, response_status: str | None
) -> str | None:
    """The error for an event action called without the ids it needs, else None."""
    if action in ("get_event", "update_event", "delete_event") and not event_id:
        return f"event_id is required for {action}"
    if action == "respond_event" and (not event_id or not response_status):
        return "event_id and response_status are required for respond_event"
    return None


def is_google_calendar_available() -> bool:
    """Check if Google Calendar integration is configured."""
    return _is_google_calendar_configured()


def event_label(args: Mapping[str, object]) -> str | None:
    """The event a delete removes, as "Dentist (Thu 12 Nov 09:00)" (for its
    card, src/agent/chat_changes.py)."""
    token_info = _get_google_calendar_access_token()
    if not token_info or not args.get("event_id"):
        return None
    calendar_id = str(args.get("calendar_id") or "primary")
    event = _google_calendar_api_request(
        "GET", _events_path(calendar_id, str(args["event_id"])), token_info[0]
    )
    if not isinstance(event, dict):
        return None
    title = str(event.get("summary") or "(no title)")
    when = _short_when(event.get("start") or {})
    return f"{title} ({when})" if when else title


def _short_when(start: Mapping[str, object]) -> str:
    """The start as the event states it: Thu 12 Nov 09:00 (all-day: Thu 12 Nov)."""
    if start.get("dateTime"):
        stated = str(start["dateTime"])
        moment = datetime.fromisoformat(stated)  # tz-naive: the event's own wall time
        return moment.strftime("%a %-d %b %H:%M")
    if start.get("date"):
        day = datetime.fromisoformat(str(start["date"]))  # tz-naive: an all-day date
        return day.strftime("%a %-d %b")
    return ""
