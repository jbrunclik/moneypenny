"""Tool display metadata and formatting for the chat agent.

This module contains tool metadata for UI display and functions
for extracting human-readable details from tool calls.
"""

from collections.abc import Callable, Mapping
from typing import Any

from src.agent.tools import get_all_tool_names, get_available_tools
from src.agent.tools.context import get_conversation_context
from src.db.models import db
from src.utils.logging import get_logger

logger = get_logger(__name__)

# ============ Tool Metadata ============

# Tool metadata for display in the UI
# Maps tool function name to display information
# icon: key used by frontend to look up SVG icon (search, link, sparkles, code, checklist)
# IMPORTANT: Tool names here must match the @tool decorated function names in tools.py
TOOL_METADATA: dict[str, dict[str, str]] = {
    "web_search": {
        "label": "Searching the web",
        "label_past": "Searched",
        "icon": "search",
    },
    "fetch_url": {
        "label": "Fetching page",
        "label_past": "Fetched",
        "icon": "link",
    },
    "research": {
        "label": "Researching",
        "label_past": "Researched",
        "icon": "search",
    },
    "delegate_task": {
        "label": "Delegating research",
        "label_past": "Delegated research",
        "icon": "sparkles",
    },
    "browser": {
        "label": "Browsing the web",
        "label_past": "Browsed",
        "icon": "globe",
    },
    "generate_image": {
        "label": "Generating image",
        "label_past": "Generated image",
        "icon": "image",
    },
    "execute_code": {
        "label": "Running code",
        "label_past": "Ran code",
        "icon": "code",
    },
    "todoist": {
        "label": "Managing tasks",
        "label_past": "Managed tasks",
        "icon": "checklist",
    },
    "refresh_planner_dashboard": {
        "label": "Refreshing planner",
        "label_past": "Refreshed planner",
        "icon": "refresh",
    },
    "whatsapp": {
        "label": "Sending WhatsApp message",
        "label_past": "Sent WhatsApp message",
        "icon": "message",
    },
    "kv_store": {
        "label": "Accessing storage",
        "label_past": "Accessed storage",
        "icon": "database",
    },
    # Memory writes are shown like any other tool: the user should see when
    # something was learned about them, at the moment it happens, rather than
    # having to open the memories popup to find out.
    "manage_memory": {
        "label": "Updating memory",
        "label_past": "Updated memory",
        "icon": "brain",
    },
    "search_memory": {
        "label": "Searching memory",
        "label_past": "Searched memory",
        "icon": "brain",
    },
    "manage_documents": {
        "label": "Saving document",
        "label_past": "Saved document",
        "icon": "file",
    },
    "open_document": {
        "label": "Opening saved document",
        "label_past": "Opened saved document",
        "icon": "file",
    },
    "manage_notes": {
        "label": "Saving note",
        "label_past": "Saved note",
        "icon": "file",
    },
    "search_notes": {
        "label": "Searching notes",
        "label_past": "Searched notes",
        "icon": "file",
    },
    "open_note": {
        "label": "Opening note",
        "label_past": "Opened note",
        "icon": "file",
    },
    "search_conversations": {
        "label": "Searching past conversations",
        "label_past": "Searched past conversations",
        "icon": "history",
    },
    "read_conversation": {
        "label": "Reading a past conversation",
        "label_past": "Read a past conversation",
        "icon": "history",
    },
    # Registered unconditionally, like every other entry: these are static
    # display strings, so gating them on whether credentials happen to be
    # configured only creates a machine where the tool renders as a raw
    # function name.
    "google_calendar": {
        "label": "Organizing calendar",
        "label_past": "Organized calendar",
        "icon": "calendar",
    },
    # Health & training. garmin_connect is one of the most-used tools in the
    # app; without an entry here it rendered as a bare "Used garmin_connect".
    "garmin_connect": {
        "label": "Reading Garmin data",
        "label_past": "Read Garmin data",
        "icon": "activity",
    },
    "garmin_workout": {
        "label": "Updating Garmin workout",
        "label_past": "Updated Garmin workout",
        "icon": "activity",
    },
    "rouvy_workout": {
        "label": "Updating Rouvy workout",
        "label_past": "Updated Rouvy workout",
        "icon": "activity",
    },
    # Places & routing
    "search_places": {
        "label": "Searching places",
        "label_past": "Searched places",
        "icon": "map-pin",
    },
    "save_place": {
        "label": "Saving a place",
        "label_past": "Saved a place",
        "icon": "map-pin",
    },
    "list_places": {
        "label": "Listing saved places",
        "label_past": "Listed saved places",
        "icon": "map-pin",
    },
    "delete_place": {
        "label": "Removing a saved place",
        "label_past": "Removed a saved place",
        "icon": "map-pin",
    },
    "get_route": {
        "label": "Planning a route",
        "label_past": "Planned a route",
        "icon": "map-pin",
    },
    "get_weather": {
        "label": "Checking the weather",
        "label_past": "Checked the weather",
        "icon": "weather",
    },
    # Files
    "create_artifact": {
        "label": "Building an artifact",
        "label_past": "Built an artifact",
        "icon": "sparkles",
    },
    "update_artifact": {
        "label": "Updating the artifact",
        "label_past": "Updated the artifact",
        "icon": "sparkles",
    },
    "read_artifact": {
        "label": "Reading the artifact",
        "label_past": "Read the artifact",
        "icon": "file",
    },
    "create_file": {
        "label": "Creating a file",
        "label_past": "Created a file",
        "icon": "file",
    },
    "load_skill": {
        "label": "Reading instructions",
        "label_past": "Read instructions",
        "icon": "file",
    },
    "retrieve_file": {
        "label": "Opening a file",
        "label_past": "Opened a file",
        "icon": "file",
    },
    # Agent control
    "trigger_agent": {
        "label": "Triggering an agent",
        "label_past": "Triggered an agent",
        "icon": "robot",
    },
    "request_approval": {
        "label": "Requesting approval",
        "label_past": "Requested approval",
        "icon": "lock",
    },
    # Extract-only metadata tools (see tools/metadata.py). They do no work the
    # user asked for, but they DO emit tool_start events, so without an entry
    # here the trace would show a raw function name.
    "propose_deep_research": {
        "label": "Suggesting deep research",
        "label_past": "Suggested deep research",
        "icon": "search",
    },
    "set_conversation_title": {
        "label": "Naming the conversation",
        "label_past": "Renamed the conversation",
        "icon": "edit",
    },
    "record_conversation_facts": {
        "label": "Noting settled facts",
        "label_past": "Noted settled facts",
        "icon": "edit",
    },
    "ask_choice": {
        "label": "Asking which one",
        "label_past": "Asked which one",
        "icon": "checklist",
    },
    "plan_time_blocks": {
        "label": "Finding time",
        "label_past": "Found time",
        "icon": "calendar",
    },
    "read_next_week": {
        "label": "Reading next week",
        "label_past": "Read next week",
        "icon": "calendar",
    },
    "schedule": {
        "label": "Scheduling",
        "label_past": "Scheduled",
        "icon": "history",
    },
    "create_standing_chat": {
        "label": "Setting up a standing chat",
        "label_past": "Set up a standing chat",
        "icon": "history",
    },
    "edit_standing_chat": {
        "label": "Changing settings",
        "label_past": "Proposed a settings change",
        "icon": "edit",
    },
    "propose_setup_change": {
        "label": "Suggesting an improvement",
        "label_past": "Suggested an improvement",
        "icon": "edit",
    },
    "propose_instruction_change": {
        "label": "Suggesting an instruction",
        "label_past": "Suggested an instruction",
        "icon": "edit",
    },
    "manage_project": {
        "label": "Updating projects",
        "label_past": "Updated projects",
        "icon": "folder",
    },
}

# Place/routing tools share one detail formatter.
_PLACE_TOOLS = frozenset(
    {"search_places", "save_place", "list_places", "delete_place", "get_route", "get_weather"}
)


# Tools that exist but are only bound in specific contexts, so they never show
# up in get_available_tools(): planner mode, program/agent conversations, and
# the autonomous-agent tool set.
_CONDITIONAL_TOOLS = frozenset(
    {
        "refresh_planner_dashboard",
        "plan_time_blocks",  # planner mode only
        "read_next_week",  # planner mode only
        "kv_store",
        "browser",
        "request_approval",
        "trigger_agent",
        "propose_deep_research",
        "record_conversation_facts",  # behind CONVERSATION_FACTS_ENABLED
        "schedule",  # ordinary non-anonymous chats only
        "create_standing_chat",  # ordinary non-anonymous chats only
        "ask_choice",  # ordinary chats only, never for agents
        "propose_setup_change",  # interactive standing chats only
        "propose_instruction_change",  # ordinary non-anonymous chats only
        "manage_project",  # ordinary non-anonymous chats only
    }
)


def validate_tool_names() -> None:
    """Check TOOL_METADATA against the real tool registry, both directions.

    Runs at import time. The reverse check is the important one: a tool with no
    metadata entry silently renders in the UI as a raw "Used <function_name>"
    pill, which is how garmin_connect, kv_store and (the since-removed) cite_sources - three of the
    five most-called tools - ended up unlabelled for months.
    """
    # Two different sets, deliberately. Whether a metadata entry is LEGITIMATE
    # is config-independent (get_all_tool_names), because integration tools
    # vanish from get_available_tools() when their credentials are absent -
    # checking against that would flag garmin_connect/todoist/places as
    # "unknown" on any machine without those keys, CI included.
    unknown = set(TOOL_METADATA) - get_all_tool_names()
    if unknown:
        logger.warning(
            "TOOL_METADATA contains unknown tool names",
            extra={"unknown": sorted(unknown), "known": sorted(get_all_tool_names())},
        )

    # Whether an entry is MISSING is config-dependent: only warn about tools
    # this environment can actually bind, so an unconfigured integration is
    # silent rather than noisy.
    bindable = {tool.name for tool in get_available_tools()} | _CONDITIONAL_TOOLS
    unlabelled = bindable - set(TOOL_METADATA)
    if unlabelled:
        logger.warning(
            "Tools missing TOOL_METADATA (they will render as raw function names "
            "in the thinking trace)",
            extra={"tools": sorted(unlabelled)},
        )


# ============ Detail Extraction Functions ============

# Human phrasing for garmin_connect actions. Anything unmapped falls back to
# the action name with its get_ prefix stripped, so a new action still reads
# sensibly in the UI without a change here.
_GARMIN_ACTION_LABELS = {
    "get_readiness_snapshot": "readiness snapshot",
    "get_morning_summary": "morning summary",
    "get_stats": "daily stats",
    "get_heart_rates": "heart rate",
    "get_sleep_data": "sleep",
    "get_stress_data": "stress",
    "get_hrv_data": "HRV",
    "get_spo2_data": "blood oxygen",
    "get_body_composition": "body composition",
    "get_activities": "recent activities",
    "get_activity_details": "activity",
    "get_activity_blocks": "activity blocks",
    "get_training_readiness": "training readiness",
    "get_training_status": "training status",
    "get_steps": "steps",
    "get_courses": "saved routes",
    "get_course_details": "route",
}


def _format_todoist_detail(tool_args: dict[str, Any]) -> str:
    """Format Todoist tool args into a human-readable detail string.

    Args:
        tool_args: Parsed arguments dictionary with 'action' and other params

    Returns:
        Detail string like "list_tasks: today" or "add_task: Buy milk"
    """
    action = str(tool_args.get("action", ""))
    if action == "list_tasks":
        filter_str = tool_args.get("filter_string") or tool_args.get("filter", "all")
        return f"list_tasks: {filter_str}"

    if action == "list_sections":
        project_id = tool_args.get("project_id", "") or "?"
        return f"list_sections: project {project_id}"

    if action in {"add_task", "update_task"}:
        task_label = tool_args.get("content") or tool_args.get("task_id", "")
        return f"{action}: {str(task_label)[:60]}"

    if action in {"complete_task", "uncomplete_task", "delete_task", "reopen_task", "get_task"}:
        return f"{action}: {tool_args.get('task_id', '')}"

    if action in {"add_project", "update_project"}:
        project_label = tool_args.get("project_name") or tool_args.get("project_id", "")
        return f"{action}: {project_label}"

    if action in {"delete_project", "archive_project", "unarchive_project", "get_project"}:
        return f"{action}: {tool_args.get('project_id', '')}"

    if action in {"share_project", "unshare_project"}:
        email = tool_args.get("collaborator_email", "")
        return f"{action}: {email}"

    if action in {"add_section", "update_section"}:
        section_name = tool_args.get("section_name") or tool_args.get("section_id", "")
        return f"{action}: {section_name}"

    if action in {"delete_section", "get_section"}:
        return f"{action}: {tool_args.get('section_id', '')}"

    # Anything else, list_projects included, shows the bare action
    return action


def _format_calendar_detail(tool_args: dict[str, Any]) -> str:
    """Format Google Calendar tool args into a human-readable detail string.

    Args:
        tool_args: Parsed arguments dictionary with 'action' and other params

    Returns:
        Detail string like "list_events: primary 2024-01-01 → 2024-01-07"
    """
    action = str(tool_args.get("action", ""))
    calendar_id = tool_args.get("calendar_id", "primary")

    if action == "list_events":
        start = tool_args.get("time_min")
        end = tool_args.get("time_max")
        if start and end:
            return f"list_events: {calendar_id} {start} → {end}"
        return f"list_events: {calendar_id}"
    if action == "list_calendars":
        return "list_calendars"
    if action == "create_event":
        summary = tool_args.get("summary", "")
        return f"create_event: {summary}"
    if action == "update_event":
        summary = tool_args.get("summary")
        event_id = tool_args.get("event_id", "")
        if summary:
            return f"update_event: {summary}"
        return f"update_event: {event_id}"
    if action == "delete_event":
        return f"delete_event: {tool_args.get('event_id', '')}"
    if action == "respond_event":
        status = tool_args.get("response_status", "")
        return f"respond_event: {status}"
    if action == "get_event":
        return f"get_event: {tool_args.get('event_id', '')}"
    return action


def _format_garmin_detail(tool_args: dict[str, Any]) -> str:
    """Garmin read as 'what, for when' - e.g. 'sleep · 2026-09-05'."""
    action = str(tool_args.get("action", ""))
    label = _GARMIN_ACTION_LABELS.get(action, action.removeprefix("get_").replace("_", " "))

    if action in {"get_activity_details", "get_activity_blocks"}:
        return f"{label} · {tool_args.get('activity_id', '')}"
    if action == "get_course_details":
        return f"{label} · course {tool_args.get('course_id', '')}"
    if action in {"get_activities", "get_courses"}:
        bits = [label]
        if tool_args.get("activity_type"):
            bits.append(str(tool_args["activity_type"]))
        if tool_args.get("limit"):
            bits.append(f"last {tool_args['limit']}")
        return " · ".join(bits)
    if tool_args.get("date_str"):
        return f"{label} · {tool_args['date_str']}"
    return label


def _format_garmin_workout_detail(tool_args: dict[str, Any]) -> str:
    """Garmin workout edit as 'action: target'."""
    action = str(tool_args.get("action", ""))
    if action == "search_exercises":
        return f"search exercises: {tool_args.get('query', '')}"
    if action == "update":
        edits = tool_args.get("edits")
        count = len(edits) if isinstance(edits, list) else None
        suffix = f" ({count} edits)" if count else ""
        return f"update workout {tool_args.get('workout_id', '')}{suffix}"
    if action in {"get", "delete"}:
        return f"{action} workout {tool_args.get('workout_id', '')}"
    return action


def _format_rouvy_detail(tool_args: dict[str, Any]) -> str:
    """Rouvy workout op as 'action: name-or-id'."""
    action = str(tool_args.get("action", ""))
    name = tool_args.get("name")
    if name:
        return f"{action}: {_snippet(str(name), 55)}"
    if tool_args.get("workout_id"):
        return f"{action}: workout {tool_args['workout_id']}"
    return action


def _format_kv_detail(tool_args: dict[str, Any]) -> str:
    """KV op as 'verb key' - the sports/language programs lean on this heavily."""
    action = str(tool_args.get("action", ""))
    key = str(tool_args.get("key") or "")
    if action == "list":
        return f"list keys{f': {key}*' if key else ''}"
    if not key:
        return action
    return f"{action}: {key}"


def _format_places_detail(tool_name: str, tool_args: dict[str, Any]) -> str | None:
    """Place/route args as the thing being looked up."""
    if tool_name == "search_places":
        query = str(tool_args.get("query") or "")
        near = str(tool_args.get("near") or "")
        if near and near != "current":
            return f"{query} near {near}"
        return query or None
    if tool_name in {"save_place", "delete_place"}:
        return str(tool_args.get("name") or "") or None
    if tool_name == "get_route":
        origin = tool_args.get("origin", "")
        destination = tool_args.get("destination", "")
        mode = tool_args.get("mode", "car")
        return f"{origin} → {destination} ({mode})"
    if tool_name == "get_weather":
        location = str(tool_args.get("location") or "current")
        return "here" if location == "current" else location
    return None


def _format_browser_step(step: dict[str, Any]) -> str:
    action = str(step.get("action"))
    if action == "navigate" and "url" in step:
        return f"navigate: {step['url']}"
    if action in ("click", "type") and "selector" in step:
        return f"{action}: {str(step['selector'])[:50]}"
    return action


def _snippet(text: str, limit: int) -> str:
    """First line of `text`, truncated to `limit` chars with an ellipsis."""
    line = text.strip().split("\n", 1)[0]
    return line[: limit - 1] + "…" if len(line) > limit else line


def _fetch_memory_content(memory_id: str) -> str | None:
    """Current content of a memory, for a pre-execution diff.

    extract_tool_detail runs at tool_start, before the write executes, so the
    DB still holds the OLD content here. Best-effort: returns None when there
    is no user context or the lookup fails, so the pill degrades gracefully.
    """
    if not memory_id:
        return None
    try:
        _, user_id = get_conversation_context()
        if not user_id:
            return None
        memory = db.get_memory(memory_id, user_id)
        return memory.content if memory else None
    except Exception:  # display nicety; never break the pill
        logger.debug("Memory lookup for tool display failed", exc_info=True)
        return None


def _format_memory_op(op: dict[str, Any]) -> str | None:
    """One memory operation as 'verb: what changed' (a compact diff)."""
    action = str(op.get("action"))
    new_content = str(op.get("content") or "").strip()
    if action == "add":
        return f"remembered: {_snippet(new_content, 55)}" if new_content else "remembered"
    if action == "patch":
        # patch carries both sides of the edit, so no lookup is needed
        old_text = str(op.get("old_text") or "").strip()
        new_text = str(op.get("new_text") or "").strip()
        if old_text and new_text:
            return f"updated: {_snippet(old_text, 35)} → {_snippet(new_text, 35)}"
        if old_text:
            return f"updated: removed {_snippet(old_text, 47)}"
        return "updated"
    if action == "delete":
        old = _fetch_memory_content(str(op.get("id") or "").strip())
        return f"forgot: {_snippet(old, 55)}" if old else "forgot"
    return None


def _format_memory_detail(tool_args: dict[str, Any]) -> str:
    """Summarize memory operations as a diff, e.g.
    "updated: oat milk lattes → black coffee; remembered: Has two kids".

    Shows up to two entries verbatim, then "(+N more)" to keep the pill compact.
    """
    operations = tool_args.get("operations")
    if not isinstance(operations, list):
        return "updated memory"

    parts: list[str] = []
    for op in operations:
        if isinstance(op, dict):
            label = _format_memory_op(op)
            if label:
                parts.append(label)

    if not parts:
        return "updated memory"
    if len(parts) <= 2:
        return "; ".join(parts)
    return f"{'; '.join(parts[:2])} (+{len(parts) - 2} more)"


def _fetch_conversation_title(conversation_id: str) -> str | None:
    """Title of a past conversation, for the read_conversation pill.

    Best-effort: None when there is no user context or the lookup fails.
    """
    if not conversation_id:
        return None
    try:
        _, user_id = get_conversation_context()
        if not user_id:
            return None
        conversation = db.get_conversation(conversation_id, user_id)
        return conversation.title if conversation else None
    except Exception:  # display nicety; never break the pill
        logger.debug("Conversation lookup for tool display failed", exc_info=True)
        return None


def _open_document_detail(args: Mapping[str, object]) -> str | None:
    """The saved document's title, for the open_document pill (best-effort)."""
    ref = str(args.get("id") or "").strip()
    if not ref:
        return None
    try:
        _, user_id = get_conversation_context()
        if not user_id:
            return None
        found = [d for d in db.list_documents(user_id) if d.id.startswith(ref)]
        return found[0].title if len(found) == 1 else None
    except Exception:  # display nicety; never break the pill
        logger.debug("Document lookup for tool display failed", exc_info=True)
        return None


def _open_note_detail(args: Mapping[str, object]) -> str | None:
    """The note's title, for the open_note pill (best-effort)."""
    ref = str(args.get("id") or "").strip()
    try:
        _, user_id = get_conversation_context()
        if not user_id or not ref:
            return None
        found = [n for n in db.list_notes(user_id) if n.id.startswith(ref)]
        return found[0].title if len(found) == 1 else None
    except Exception:  # display nicety; never break the pill
        logger.debug("Note lookup for tool display failed", exc_info=True)
        return None


DetailFormatter = Callable[[dict[str, Any]], str | None]


def _truthy_arg(key: str, limit: int | None = None) -> DetailFormatter:
    """A formatter showing a non-empty argument as is (cut to `limit` chars)."""
    return lambda args: str(args[key])[:limit] if args.get(key) else None


def _given_arg(key: str) -> DetailFormatter:
    """A formatter showing an argument whenever it was passed, even empty."""
    return lambda args: str(args[key]) if key in args else None


def _with_action(formatter: DetailFormatter) -> DetailFormatter:
    """A formatter applying an action-based one when an action was passed."""
    return lambda args: formatter(args) if "action" in args else None


def _web_search_detail(args: dict[str, Any]) -> str | None:
    if not (args.get("query") or args.get("queries")):
        return None
    parts = [str(args["query"])] if args.get("query") else []
    batched = args.get("queries")
    if isinstance(batched, list):
        parts.extend(str(q) for q in batched)
    return " | ".join(parts)


def _research_detail(args: dict[str, object]) -> str | None:
    """The question, or the queries when the model sent those alone."""
    if args.get("question"):
        return str(args["question"])
    queries: object = args.get("queries")
    if not isinstance(queries, list) or not queries:
        return None
    return " | ".join(str(q) for q in queries)


def _browser_detail(args: dict[str, Any]) -> str | None:
    if isinstance(args.get("actions"), list):
        steps = [s for s in args["actions"] if isinstance(s, dict)]
        if not steps:
            return None
        return " → ".join(
            [_format_browser_step(steps[0])] + [str(s.get("action")) for s in steps[1:]]
        )
    if "action" in args:
        return _format_browser_step(args)
    return None


def _execute_code_detail(args: dict[str, Any]) -> str | None:
    # Show first line of code as detail
    return str(args["code"]).split("\n")[0][:50] if "code" in args else None


def _memory_detail(args: dict[str, Any]) -> str | None:
    return _format_memory_detail(args) if "operations" in args else None


def _read_conversation_detail(args: dict[str, Any]) -> str | None:
    if not args.get("conversation_id"):
        return None
    return _fetch_conversation_title(str(args["conversation_id"]).strip())


def _whatsapp_detail(args: dict[str, Any]) -> str | None:
    return _snippet(str(args["message"]), 60) if args.get("message") else None


def _retrieve_file_detail(args: dict[str, Any]) -> str | None:
    if not args.get("message_id"):
        return None
    return f"file {args.get('file_index', 0)} from an earlier message"


def _documents_detail(args: Mapping[str, object]) -> str | None:
    """The titles saved, or the actions taken ("Flat lease; deleted 1")."""
    operations = args.get("operations")
    if not isinstance(operations, list):
        return None
    titles = [str(op["title"]) for op in operations if isinstance(op, dict) and op.get("title")]
    if titles:
        return _snippet("; ".join(titles), 70)
    actions = [str(op.get("action")) for op in operations if isinstance(op, dict)]
    return f"{', '.join(actions)} ({len(actions)})" if actions else None


def _approval_detail(args: dict[str, Any]) -> str | None:
    if not args.get("action_description"):
        return None
    return _snippet(str(args["action_description"]), 70)


def _schedule_detail(tool_args: dict[str, object]) -> str | None:
    """'preview: Call the plumber', 'confirmed', 'list'..."""
    action = str(tool_args.get("action") or "")
    if action != "create":
        return action or None
    if tool_args.get("confirm"):
        return "confirmed"  # a confirm carries no fields: it stores the previewed item
    text = str(tool_args.get("text") or "")
    return f"preview: {_snippet(text, 50)}" if text else "preview"


def _standing_create_detail(tool_args: dict[str, object]) -> str | None:
    """'preview: Cycling coach' or 'confirmed'."""
    if tool_args.get("confirm"):
        return "confirmed"
    name = str(tool_args.get("name") or "")
    return f"preview: {_snippet(name, 50)}" if name else "preview"


def _project_detail(tool_args: dict[str, object]) -> str | None:
    """'create: Bikes, move_chat: Home' - each operation's verb and name."""
    ops = tool_args.get("operations")
    if not isinstance(ops, list):
        return None
    parts = []
    for op in ops[:3]:
        if not isinstance(op, dict):
            continue
        name = str(op.get("name") or op.get("project") or "")
        verb = str(op.get("op") or "")
        parts.append(f"{verb}: {_snippet(name, 30)}" if name else verb)
    return ", ".join(p for p in parts if p) or None


def _facts_detail(tool_args: dict[str, object]) -> str | None:
    """Fact edits as their keys - e.g. 'partition-walls, -blinds'."""
    sets = tool_args.get("set")
    removes = tool_args.get("remove")
    keys = (
        [str(f.get("key")) for f in sets if isinstance(f, dict)] if isinstance(sets, list) else []
    )
    if isinstance(removes, list):
        keys += [f"-{k}" for k in removes]
    return ", ".join(k for k in keys if k) or None


_DETAIL_FORMATTERS: dict[str, DetailFormatter] = {
    "research": _research_detail,
    "create_artifact": _truthy_arg("title"),
    "update_artifact": _truthy_arg("title"),
    "delegate_task": _truthy_arg("task", 200),
    "web_search": _web_search_detail,
    "browser": _browser_detail,
    "fetch_url": _given_arg("url"),
    "generate_image": _given_arg("prompt"),
    "execute_code": _execute_code_detail,
    "todoist": _with_action(_format_todoist_detail),
    "google_calendar": _with_action(_format_calendar_detail),
    "manage_memory": _memory_detail,
    "manage_documents": _documents_detail,
    "open_document": _open_document_detail,
    "manage_notes": _documents_detail,
    "search_notes": _truthy_arg("query"),
    "open_note": _open_note_detail,
    "search_memory": _truthy_arg("query"),
    "search_conversations": _truthy_arg("query"),
    "read_conversation": _read_conversation_detail,
    "garmin_connect": _with_action(_format_garmin_detail),
    "garmin_workout": _with_action(_format_garmin_workout_detail),
    "rouvy_workout": _with_action(_format_rouvy_detail),
    "kv_store": _with_action(_format_kv_detail),
    "whatsapp": _whatsapp_detail,
    "load_skill": _truthy_arg("name"),
    "create_file": _truthy_arg("filename"),
    "retrieve_file": _retrieve_file_detail,
    "trigger_agent": _truthy_arg("agent_name"),
    "request_approval": _approval_detail,
    "set_conversation_title": _truthy_arg("title"),
    "record_conversation_facts": _facts_detail,
    "schedule": _schedule_detail,
    "create_standing_chat": _standing_create_detail,
    "manage_project": _project_detail,
    "ask_choice": _truthy_arg("question"),
    "propose_setup_change": _truthy_arg("reason", 80),
    "propose_instruction_change": _truthy_arg("reason", 80),
}


def extract_tool_detail(tool_name: str, tool_args: dict[str, Any]) -> str | None:
    """Extract a human-readable detail string from complete tool arguments.

    This is used when we have the complete tool_calls with parsed args dict.

    Args:
        tool_name: Name of the tool being called
        tool_args: Parsed arguments dictionary

    Returns:
        Detail string to display in UI, or None if no detail available
    """
    if tool_name in _PLACE_TOOLS:
        return _format_places_detail(tool_name, tool_args)
    formatter = _DETAIL_FORMATTERS.get(tool_name)
    return formatter(tool_args) if formatter else None


# Run validation on import to catch tool name mismatches early
validate_tool_names()
