"""GET /api/jobs: every job in one overview - light items set from chats and
standing jobs (agents), with each job's recent runs and next run, needs
attention first (standing chats phase 3, E1)."""

from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from src.config import Config
from src.db.models.dataclasses import ScheduledItem
from src.services.costs import convert_currency, format_cost

if TYPE_CHECKING:
    import sqlite3

    import pytest
    from flask.testing import FlaskClient

    from src.db.models import Conversation, Database, User


def _item(db: Database, user: User, conv: Conversation, **overrides: object) -> ScheduledItem:
    item = ScheduledItem(
        id=str(uuid.uuid4()),
        user_id=user.id,
        conversation_id=conv.id,
        kind="watcher",
        text="the school's job board",
        end_condition="a teacher job is posted",
        schedule=None,
        interval_hours=24,
        next_run_at=datetime.now(UTC) + timedelta(hours=5),
        expires_at=None,
        status="active",
        last_result=None,
        quiet_runs=0,
        failures=0,
        created_at=datetime.now(UTC),
    )
    return db.add_item(replace(item, **overrides))  # type: ignore[arg-type]


def _overview(client: FlaskClient, headers: dict[str, str]) -> dict[str, Any]:
    response = client.get("/api/jobs", headers=headers)
    assert response.status_code == 200
    return response.get_json()


def test_overview_lists_light_items_and_jobs(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    item = _item(test_database, test_user, test_conversation)
    agent = test_database.create_standing_chat(test_user.id, "Coach", schedule="0 20 * * *")

    jobs = {j["id"]: j for j in _overview(client, auth_headers)["jobs"]}

    assert set(jobs) == {item.id, agent.id}
    assert (jobs[item.id]["standing"], jobs[item.id]["area"]) == (False, "chat")
    assert (jobs[agent.id]["standing"], jobs[agent.id]["area"]) == (True, "agents")
    assert jobs[agent.id]["editable"] is True
    assert jobs[item.id]["conversation_id"] == test_conversation.id


def test_overview_lists_live_chats_only(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    _item(test_database, test_user, test_conversation)
    test_database.trash_conversation(test_conversation.id, test_user.id)

    assert _overview(client, auth_headers)["jobs"] == []

    test_database.restore_conversation(test_conversation.id, test_user.id)
    assert len(_overview(client, auth_headers)["jobs"]) == 1


def test_agent_job_titled_with_its_chat(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    agent = test_database.create_standing_chat(test_user.id, "VWCE Watcher", schedule="0 18 * * 5")

    [job] = _overview(client, auth_headers)["jobs"]

    assert (job["id"], job["title"]) == (agent.id, "VWCE Watcher")
    assert "Friday" in job["when"]


def test_recent_runs_newest_seven(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    agent = test_database.create_standing_chat(test_user.id, "Coach", schedule="0 20 * * *")
    for status in (*["completed"] * 6, "failed", "completed"):
        run = test_database.create_execution(agent.id, "scheduled")
        test_database.update_execution(run.id, status=status, error_message="Garmin down")

    [job] = _overview(client, auth_headers)["jobs"]

    assert len(job["recent_runs"]) == 7
    assert job["recent_runs"][0]["status"] == "completed"
    assert job["recent_runs"][1]["status"] == "failed"


def test_each_run_has_its_own_cost(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    """A cost belongs to the run it was recorded in: from its start until the next one's."""
    agent = test_database.create_standing_chat(test_user.id, "Coach", schedule="0 20 * * *")

    def run(*costs: float) -> None:
        execution = test_database.create_execution(agent.id, "scheduled")
        for cost in costs:
            test_database.save_message_cost(
                str(uuid.uuid4()),
                agent.conversation_id,
                test_user.id,
                "gemini-3-flash-preview",
                10,
                10,
                cost,
                job_id=agent.id,
            )
        test_database.update_execution(execution.id, status="completed")

    run(0.01, 0.02)
    run()
    run(0.05)

    [job] = _overview(client, auth_headers)["jobs"]

    def shown(usd: float) -> str:
        return format_cost(convert_currency(usd, Config.COST_CURRENCY), Config.COST_CURRENCY)

    assert [r["cost_display"] for r in job["recent_runs"]] == [shown(0.05), None, shown(0.03)]


def test_needs_attention_first(
    make_run_card: Any,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    test_conversation: Conversation,
) -> None:
    soon = _item(
        test_database,
        test_user,
        test_conversation,
        next_run_at=datetime.now(UTC) + timedelta(minutes=5),
    )
    agent = test_database.create_standing_chat(test_user.id, "Coach", schedule="0 20 * * *")
    make_run_card(agent)

    jobs = _overview(client, auth_headers)["jobs"]

    assert [j["id"] for j in jobs] == [agent.id, soon.id]
    assert jobs[0]["has_pending_approval"] is True


def test_counts_for_the_sidebar(
    make_run_card: Any,
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
) -> None:
    waiting = test_database.create_standing_chat(test_user.id, "Coach", schedule="0 20 * * *")
    make_run_card(waiting)
    failing = test_database.create_standing_chat(test_user.id, "Watcher", schedule="0 18 * * 5")
    run = test_database.create_execution(failing.id, "scheduled")
    test_database.update_execution(run.id, status="failed", error_message="boom")
    test_database.add_message(failing.conversation_id or "", "assistant", "A report")

    overview = _overview(client, auth_headers)

    assert (overview["jobs_waiting"], overview["jobs_with_errors"]) == (1, 1)
    assert overview["total_unread"] == 1
    assert len(overview["pending_approvals"]) == 1


def test_never_run_jobs_have_no_next_run(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    test_database.create_standing_chat(test_user.id, "On demand")  # no schedule

    [job] = _overview(client, auth_headers)["jobs"]

    assert job["next_run_at"] is None


def test_more_jobs_take_no_more_queries(
    client: FlaskClient,
    auth_headers: dict[str, str],
    test_database: Database,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queries: list[str] = []
    run = test_database._execute_with_timing

    def counted(conn: sqlite3.Connection, query: str, params: tuple[Any, ...] = ()) -> Any:
        queries.append(query)
        return run(conn, query, params)

    monkeypatch.setattr(test_database, "_execute_with_timing", counted)

    def queries_for_overview() -> int:
        queries.clear()
        _overview(client, auth_headers)
        return len(queries)

    test_database.create_standing_chat(test_user.id, "First", schedule="0 20 * * *")
    with_one = queries_for_overview()
    for name in ("Second", "Third", "Fourth"):
        test_database.create_standing_chat(test_user.id, name, schedule="0 20 * * *")

    assert queries_for_overview() == with_one


def test_unread_and_waiting_belong_to_their_job(
    client: FlaskClient, auth_headers: dict[str, str], test_database: Database, test_user: User
) -> None:
    busy = test_database.create_standing_chat(test_user.id, "Busy", schedule="0 20 * * *")
    quiet = test_database.create_standing_chat(test_user.id, "Quiet", schedule="0 20 * * *")
    test_database.add_message(busy.conversation_id, "user", "Run")
    for text in ("one", "two"):
        test_database.add_message(busy.conversation_id, "assistant", text)
    test_database.add_message(quiet.conversation_id, "assistant", "read already")
    test_database.mark_standing_viewed(quiet.id, test_user.id)

    overview = _overview(client, auth_headers)

    unread = {j["title"]: j["unread_count"] for j in overview["jobs"]}
    assert unread == {"Busy": 2, "Quiet": 0}
    assert overview["total_unread"] == 2
