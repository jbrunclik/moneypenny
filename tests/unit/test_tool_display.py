"""Tests for tool display metadata and detail extraction.

Every tool the model can call must have a TOOL_METADATA entry: without one the
thinking trace falls back to a raw "Used <function_name>" pill. A Sep 2026
audit found three of the five most-called tools (garmin_connect, kv_store,
cite_sources) in exactly that state.
"""

import re
from pathlib import Path
from unittest.mock import patch

import pytest

from src.agent.tool_display import TOOL_METADATA, extract_tool_detail
from src.agent.tools import get_all_tool_names


class TestMetadataCoverage:
    def test_no_metadata_for_tools_that_do_not_exist(self) -> None:
        """Must NOT use get_available_tools(): integration tools disappear from it
        when credentials are absent, so comparing against it passes on a
        configured laptop and fails in CI (which is exactly what happened)."""
        unknown = sorted(set(TOOL_METADATA) - get_all_tool_names())
        assert not unknown, f"metadata for tools that do not exist: {unknown}"

    def test_metadata_covers_every_tool_that_exists(self) -> None:
        """Stronger than the bindable check and config-independent: no tool
        anywhere in the registry may be missing a label, even one this
        environment cannot currently bind."""
        missing = sorted(get_all_tool_names() - set(TOOL_METADATA))
        assert not missing, f"tools with no TOOL_METADATA entry: {missing}"

    def test_entries_are_complete(self) -> None:
        for name, meta in TOOL_METADATA.items():
            assert meta.get("label"), f"{name} has no present-tense label"
            assert meta.get("label_past"), f"{name} has no past-tense label"
            assert meta.get("icon"), f"{name} has no icon"

    def test_every_icon_key_is_mapped_in_the_frontend(self) -> None:
        """An unmapped icon key silently degrades to the generic brain icon."""
        source = Path("web/src/components/thinking-details.ts").read_text()
        # The value type (IconHtml, string) doesn't matter - only the keys do
        block = re.split(r"const ICON_MAP: Record<string, \w+> = \{", source)[1].split("};")[0]
        mapped = set(re.findall(r"^\s*'?([a-z-]+)'?:", block, re.M))
        used = {meta["icon"] for meta in TOOL_METADATA.values()}
        assert not (used - mapped), f"icons missing from ICON_MAP: {sorted(used - mapped)}"


class TestGarminDetail:
    def test_snapshot_shows_the_date(self) -> None:
        detail = extract_tool_detail(
            "garmin_connect", {"action": "get_readiness_snapshot", "date_str": "2026-09-06"}
        )
        assert detail == "readiness snapshot · 2026-09-06"

    def test_activity_details_shows_the_id(self) -> None:
        detail = extract_tool_detail(
            "garmin_connect", {"action": "get_activity_details", "activity_id": "42"}
        )
        assert detail == "activity · 42"

    def test_activity_blocks_shows_the_id(self) -> None:
        detail = extract_tool_detail(
            "garmin_connect", {"action": "get_activity_blocks", "activity_id": "42"}
        )
        assert detail == "activity blocks · 42"

    def test_activity_list_shows_filters(self) -> None:
        detail = extract_tool_detail(
            "garmin_connect",
            {"action": "get_activities", "activity_type": "cycling", "limit": 5},
        )
        assert detail == "recent activities · cycling · last 5"

    def test_unknown_action_degrades_readably(self) -> None:
        """A new action must not print as a bare snake_case identifier."""
        assert extract_tool_detail("garmin_connect", {"action": "get_new_metric"}) == "new metric"


class TestOtherToolDetails:
    def test_kv_store_shows_the_key(self) -> None:
        detail = extract_tool_detail("kv_store", {"action": "merge", "key": "cycling:progress"})
        assert detail == "merge: cycling:progress"

    def test_kv_list_shows_the_prefix(self) -> None:
        assert extract_tool_detail("kv_store", {"action": "list", "key": "cycling:"}) == (
            "list keys: cycling:*"
        )

    def test_garmin_workout_counts_edits(self) -> None:
        detail = extract_tool_detail(
            "garmin_workout", {"action": "update", "workout_id": "9", "edits": [1, 2]}
        )
        assert detail == "update workout 9 (2 edits)"

    def test_route_reads_as_a_journey(self) -> None:
        detail = extract_tool_detail(
            "get_route", {"origin": "Prague", "destination": "Brno", "mode": "bike"}
        )
        assert detail == "Prague → Brno (bike)"

    def test_place_search_includes_the_area(self) -> None:
        detail = extract_tool_detail("search_places", {"query": "coffee", "near": "Karlin"})
        assert detail == "coffee near Karlin"

    def test_place_search_omits_the_default_area(self) -> None:
        assert extract_tool_detail("search_places", {"query": "coffee", "near": "current"}) == (
            "coffee"
        )

    def test_title_change_shows_the_new_title(self) -> None:
        detail = extract_tool_detail("set_conversation_title", {"title": "🚴 Sunday ride"})
        assert detail == "🚴 Sunday ride"

    def test_whatsapp_shows_the_message(self) -> None:
        detail = extract_tool_detail("whatsapp", {"message": "Dinner at 7?"})
        assert detail == "Dinner at 7?"

    def test_browser_batch_lists_its_steps(self) -> None:
        steps = [
            {"action": "navigate", "url": "https://example.com/login"},
            {"action": "type", "selector": "#user", "text": "x"},
            {"action": "click", "selector": "#go"},
        ]
        detail = extract_tool_detail("browser", {"actions": steps})
        assert detail == "navigate: https://example.com/login → type → click"

    def test_load_skill_shows_the_skill_name(self) -> None:
        assert extract_tool_detail("load_skill", {"name": "office-documents"}) == "office-documents"

    def test_browser_batch_without_dict_steps_has_no_detail(self) -> None:
        assert extract_tool_detail("browser", {"actions": ["navigate"]}) is None

    def test_single_browser_action_shows_the_step(self) -> None:
        detail = extract_tool_detail("browser", {"action": "click", "selector": "#go"})
        assert detail == extract_tool_detail(
            "browser", {"actions": [{"action": "click", "selector": "#go"}]}
        )

    def test_batched_web_search_joins_every_query(self) -> None:
        detail = extract_tool_detail("web_search", {"query": "a", "queries": ["b", "c"]})
        assert detail == "a | b | c"

    def test_research_shows_the_question(self) -> None:
        assert extract_tool_detail("research", {"question": "Why?"}) == "Why?"

    def test_research_without_a_question_shows_its_queries(self) -> None:
        # The tool defaults the question to the first query, so the model often
        # sends queries alone; the row must still say what it looked up.
        detail = extract_tool_detail("research", {"queries": ["hylo comod", "systane"]})
        assert detail == "hylo comod | systane"

    def test_artifact_tools_show_the_title(self) -> None:
        assert extract_tool_detail("create_artifact", {"title": "Plan"}) == "Plan"
        assert extract_tool_detail("update_artifact", {"title": "Plan v2"}) == "Plan v2"

    def test_delegated_task_is_cut_to_200_chars(self) -> None:
        assert extract_tool_detail("delegate_task", {"task": "x" * 300}) == "x" * 200

    def test_empty_url_still_shows_as_given(self) -> None:
        assert extract_tool_detail("fetch_url", {"url": ""}) == ""

    def test_empty_title_has_no_detail(self) -> None:
        assert extract_tool_detail("set_conversation_title", {"title": ""}) is None

    def test_search_conversations_shows_the_query(self) -> None:
        assert extract_tool_detail("search_conversations", {"query": "trip"}) == "trip"

    def test_calendar_needs_an_action(self) -> None:
        assert extract_tool_detail("google_calendar", {}) is None
        assert extract_tool_detail("google_calendar", {"action": "list_calendars"}) == (
            "list_calendars"
        )

    def test_memory_needs_operations(self) -> None:
        assert extract_tool_detail("manage_memory", {}) is None

    def test_rouvy_needs_an_action(self) -> None:
        assert extract_tool_detail("rouvy_workout", {}) is None
        assert extract_tool_detail("rouvy_workout", {"action": "list"}) is not None

    def test_file_tools_describe_the_file(self) -> None:
        assert extract_tool_detail("create_file", {"filename": "a.csv"}) == "a.csv"
        assert extract_tool_detail("retrieve_file", {"message_id": "m1", "file_index": 2}) == (
            "file 2 from an earlier message"
        )
        assert extract_tool_detail("retrieve_file", {}) is None

    def test_trigger_agent_shows_the_agent(self) -> None:
        assert extract_tool_detail("trigger_agent", {"agent_name": "Watcher"}) == "Watcher"

    def test_approval_shows_a_snippet_of_the_action(self) -> None:
        assert extract_tool_detail("request_approval", {"action_description": "Send it"}) == (
            "Send it"
        )
        assert extract_tool_detail("request_approval", {}) is None

    def test_unknown_tool_yields_no_detail(self) -> None:
        assert extract_tool_detail("not_a_tool", {"anything": 1}) is None

    def test_missing_args_never_raise(self) -> None:
        """tool_call args can arrive partial; extraction must degrade, not crash."""
        for name in TOOL_METADATA:
            extract_tool_detail(name, {})
            extract_tool_detail(name, {"action": ""})


class TestExtractToolDetail:
    """Tests for extract_tool_detail."""

    def test_web_search_extracts_query(self) -> None:
        """Should extract query from web_search tool args."""
        result = extract_tool_detail("web_search", {"query": "best pizza in Prague"})
        assert result == "best pizza in Prague"

    def test_fetch_url_extracts_url(self) -> None:
        """Should extract URL from fetch_url tool args."""
        result = extract_tool_detail("fetch_url", {"url": "https://example.com/page"})
        assert result == "https://example.com/page"

    def test_generate_image_extracts_prompt(self) -> None:
        """Should extract prompt from generate_image tool args."""
        result = extract_tool_detail("generate_image", {"prompt": "A cat on a rainbow"})
        assert result == "A cat on a rainbow"

    def test_execute_code_extracts_first_line(self) -> None:
        """Should extract first line of code from execute_code tool args."""
        code = "print('Hello')\nprint('World')"
        result = extract_tool_detail("execute_code", {"code": code})
        assert result == "print('Hello')"

    def test_execute_code_truncates_long_lines(self) -> None:
        """Should truncate long first lines to 50 chars."""
        code = "x = " + "a" * 100 + "\nmore code"
        result = extract_tool_detail("execute_code", {"code": code})
        assert result is not None
        assert len(result) == 50

    def test_todoist_list_tasks(self) -> None:
        """Should extract action and filter for list_tasks."""
        result = extract_tool_detail("todoist", {"action": "list_tasks", "filter": "today"})
        assert result == "list_tasks: today"

    def test_todoist_list_tasks_default_filter(self) -> None:
        """Should use 'all' as default filter for list_tasks."""
        result = extract_tool_detail("todoist", {"action": "list_tasks"})
        assert result == "list_tasks: all"

    def test_todoist_add_task(self) -> None:
        """Should extract action and content for add_task."""
        result = extract_tool_detail("todoist", {"action": "add_task", "content": "Buy milk"})
        assert result == "add_task: Buy milk"

    def test_todoist_add_task_truncates(self) -> None:
        """Should truncate long task content."""
        long_content = "x" * 100
        result = extract_tool_detail("todoist", {"action": "add_task", "content": long_content})
        assert result == f"add_task: {'x' * 60}"

    def test_todoist_complete_task(self) -> None:
        """Should extract action and task_id for complete_task."""
        result = extract_tool_detail("todoist", {"action": "complete_task", "task_id": "123456"})
        assert result == "complete_task: 123456"

    def test_todoist_list_projects(self) -> None:
        """Should return just action for list_projects."""
        result = extract_tool_detail("todoist", {"action": "list_projects"})
        assert result == "list_projects"

    def test_unknown_tool_returns_none(self) -> None:
        """Should return None for unknown tool."""
        result = extract_tool_detail("unknown_tool", {"data": "value"})
        assert result is None

    def test_missing_required_arg_returns_none(self) -> None:
        """Should return None when required arg is missing."""
        result = extract_tool_detail("web_search", {})
        assert result is None


class TestFormatTodoistDetail:
    """Todoist calls show their action and its subject."""

    def test_list_tasks_with_filter(self) -> None:
        """Should format list_tasks with filter."""
        result = extract_tool_detail("todoist", {"action": "list_tasks", "filter": "overdue"})
        assert result == "list_tasks: overdue"

    def test_list_tasks_without_filter(self) -> None:
        """Should use 'all' default for list_tasks."""
        result = extract_tool_detail("todoist", {"action": "list_tasks"})
        assert result == "list_tasks: all"

    def test_add_task(self) -> None:
        """Should format add_task with content."""
        result = extract_tool_detail("todoist", {"action": "add_task", "content": "Buy groceries"})
        assert result == "add_task: Buy groceries"

    def test_update_task(self) -> None:
        """Should format update_task with task_id."""
        result = extract_tool_detail("todoist", {"action": "update_task", "task_id": "abc123"})
        assert result == "update_task: abc123"

    def test_delete_task(self) -> None:
        """Should format delete_task with task_id."""
        result = extract_tool_detail("todoist", {"action": "delete_task", "task_id": "xyz789"})
        assert result == "delete_task: xyz789"

    def test_add_project(self) -> None:
        result = extract_tool_detail("todoist", {"action": "add_project", "project_name": "Work"})
        assert result == "add_project: Work"

    def test_share_project(self) -> None:
        result = extract_tool_detail(
            "todoist", {"action": "share_project", "collaborator_email": "teammate@example.com"}
        )
        assert result == "share_project: teammate@example.com"

    def test_add_section(self) -> None:
        result = extract_tool_detail(
            "todoist", {"action": "add_section", "section_name": "Backlog"}
        )
        assert result == "add_section: Backlog"

    def test_unknown_action(self) -> None:
        """Should return just action for unknown actions."""
        result = extract_tool_detail("todoist", {"action": "some_new_action"})
        assert result == "some_new_action"


class TestFormatCalendarDetail:
    """Calendar calls show their action and its subject."""

    def test_list_events_with_range(self) -> None:
        result = extract_tool_detail(
            "google_calendar",
            {
                "action": "list_events",
                "calendar_id": "work",
                "time_min": "2024-01-01T00:00:00Z",
                "time_max": "2024-01-07T00:00:00Z",
            },
        )
        assert result == "list_events: work 2024-01-01T00:00:00Z → 2024-01-07T00:00:00Z"

    def test_create_event(self) -> None:
        result = extract_tool_detail(
            "google_calendar", {"action": "create_event", "summary": "Sprint review"}
        )
        assert result == "create_event: Sprint review"

    def test_delete_event(self) -> None:
        result = extract_tool_detail(
            "google_calendar", {"action": "delete_event", "event_id": "evt-1"}
        )
        assert result == "delete_event: evt-1"

    def test_respond_event(self) -> None:
        result = extract_tool_detail(
            "google_calendar", {"action": "respond_event", "response_status": "accepted"}
        )
        assert result == "respond_event: accepted"


class TestMemoryDiffDetail:
    """manage_memory pills show which entry changed and how (a compact diff).

    The detail is extracted at tool_start (pre-execution), so the DB still
    holds the OLD content - fetched via _fetch_memory_content, which tests
    patch to avoid real DB/context.
    """

    def test_add_shows_new_content_snippet(self) -> None:
        # add has no prior content, so no lookup is needed
        result = extract_tool_detail(
            "manage_memory", {"operations": [{"action": "add", "content": "Runs marathons"}]}
        )
        assert result == "remembered: Runs marathons"

    def test_patch_shows_the_span_diff(self) -> None:
        # patch carries both sides of the change, so no lookup is needed
        result = extract_tool_detail(
            "manage_memory",
            {
                "operations": [
                    {
                        "action": "patch",
                        "id": "m1",
                        "old_text": "oat milk lattes",
                        "new_text": "black coffee",
                    }
                ]
            },
        )
        assert result == "updated: oat milk lattes → black coffee"

    def test_patch_removing_a_span_says_so(self) -> None:
        result = extract_tool_detail(
            "manage_memory",
            {
                "operations": [
                    {"action": "patch", "id": "m1", "old_text": " and jazz", "new_text": ""}
                ]
            },
        )
        assert result == "updated: removed and jazz"

    def test_category_only_patch_shows_bare_verb(self) -> None:
        result = extract_tool_detail(
            "manage_memory", {"operations": [{"action": "patch", "id": "m1", "category": "goal"}]}
        )
        assert result == "updated"

    def test_delete_shows_what_was_forgotten(self) -> None:
        with patch(
            "src.agent.tool_display._fetch_memory_content", return_value="Used to work at Acme"
        ):
            result = extract_tool_detail(
                "manage_memory", {"operations": [{"action": "delete", "id": "m9"}]}
            )
        assert result == "forgot: Used to work at Acme"

    def test_delete_without_old_content_shows_bare_verb(self) -> None:
        with patch("src.agent.tool_display._fetch_memory_content", return_value=None):
            result = extract_tool_detail(
                "manage_memory", {"operations": [{"action": "delete", "id": "m9"}]}
            )
        assert result == "forgot"

    def test_caps_at_two_entries_with_more_suffix(self) -> None:
        ops = [
            {"action": "add", "content": "Alpha"},
            {"action": "add", "content": "Beta"},
            {"action": "add", "content": "Gamma"},
        ]
        result = extract_tool_detail("manage_memory", {"operations": ops})
        assert result == "remembered: Alpha; remembered: Beta (+1 more)"

    def test_long_snippets_are_truncated(self) -> None:
        result = extract_tool_detail(
            "manage_memory",
            {
                "operations": [
                    {"action": "patch", "id": "m1", "old_text": "O" * 60, "new_text": "N" * 60}
                ]
            },
        )
        # each side of the diff is truncated to 35 chars (34 + ellipsis)
        assert result == f"updated: {'O' * 34}… → {'N' * 34}…"

    def test_non_list_operations_returns_default(self) -> None:
        assert extract_tool_detail("manage_memory", {"operations": "nope"}) == "updated memory"


class TestSearchAndReadDetails:
    """search_memory shows its query; read_conversation shows the title."""

    def test_search_memory_extracts_query(self) -> None:
        result = extract_tool_detail("search_memory", {"query": "coffee preferences"})
        assert result == "coffee preferences"

    def test_read_conversation_shows_title(self) -> None:
        with patch(
            "src.agent.tool_display._fetch_conversation_title", return_value="Trip planning"
        ):
            result = extract_tool_detail("read_conversation", {"conversation_id": "c1"})
        assert result == "Trip planning"

    def test_read_conversation_without_title_returns_none(self) -> None:
        with patch("src.agent.tool_display._fetch_conversation_title", return_value=None):
            result = extract_tool_detail("read_conversation", {"conversation_id": "c1"})
        assert result is None


@pytest.mark.parametrize(
    ("args", "detail"),
    [
        (
            {"action": "create", "kind": "watcher", "text": "the school's job board"},
            "preview: the school's job board",
        ),
        ({"action": "create", "confirm": True}, "confirmed"),
        ({"action": "list"}, "list"),
    ],
)
def test_schedule_detail(args: dict[str, object], detail: str) -> None:
    assert extract_tool_detail("schedule", args) == detail


@pytest.mark.parametrize(
    ("args", "detail"),
    [
        ({"name": "Cycling coach", "instructions": "..."}, "preview: Cycling coach"),
        ({"confirm": True}, "confirmed"),
    ],
)
def test_standing_create_detail(args: dict[str, object], detail: str) -> None:
    assert extract_tool_detail("create_standing_chat", args) == detail
