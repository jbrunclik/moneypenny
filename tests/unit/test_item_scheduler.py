"""The every-minute scheduler drives scheduled items through their lifecycle
(src/agent/item_scheduler.py): fire, run, back off, catch missed ones,
expire, stop after failures. The model run and the push sender are faked."""

from __future__ import annotations

import uuid
from collections.abc import Generator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock, patch

import pytest

from src.agent import item_scheduler
from src.agent.item_runner import RunOutcome
from src.config import Config
from src.db.models import use_database
from src.db.models.dataclasses import ScheduledItem
from src.utils.logging import get_request_id, request_id_scope

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User

_NOW = datetime(2026, 11, 13, 17, 0, tzinfo=UTC)  # Fri 18:00 in Prague


@pytest.fixture
def db(test_database: Database, monkeypatch: pytest.MonkeyPatch) -> Generator[Database]:
    monkeypatch.setattr(Config, "APP_TIMEZONE", "Europe/Prague")
    with use_database(test_database):
        yield test_database


@pytest.fixture
def push() -> Generator[MagicMock]:
    sent = MagicMock()
    with patch("src.agent.item_runner.send_push_to_user", sent):
        yield sent


@pytest.fixture
def runs() -> Generator[MagicMock]:
    with patch("src.agent.item_scheduler.run_model_item") as run:
        run.return_value = RunOutcome("silent", "")
        yield run


def _add(
    db: Database, user: User, conversation: Conversation, **overrides: object
) -> ScheduledItem:
    item = ScheduledItem(
        id=str(uuid.uuid4()),
        user_id=user.id,
        conversation_id=conversation.id,
        kind="reminder",
        text="Call the plumber",
        end_condition=None,
        schedule=None,
        interval_hours=None,
        next_run_at=_NOW,
        expires_at=None,
        status="active",
        last_result=None,
        quiet_runs=0,
        failures=0,
        created_at=_NOW - timedelta(days=1),
    )
    return db.add_item(replace(item, **overrides))  # type: ignore[arg-type]


def _watcher(
    db: Database, user: User, conversation: Conversation, **overrides: object
) -> ScheduledItem:
    fields: dict[str, object] = {
        "kind": "watcher",
        "text": "the school's job board",
        "end_condition": "a teacher job is posted",
        "interval_hours": 24,
    }
    return _add(db, user, conversation, **(fields | overrides))


def _deliveries(db: Database, conversation: Conversation) -> list[tuple[str, str | None]]:
    return [
        (m.content, m.delivery["label"] if m.delivery else None)
        for m in db.get_messages(conversation.id)
    ]


def test_reminder_posts_a_labelled_turn_pushes_and_is_deleted(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _add(db, test_user, test_conversation)

    result = item_scheduler.run_due_items(_NOW)

    assert result.fired == 1
    # In its chat too: a push the phone drops must not lose the reminder
    assert _deliveries(db, test_conversation) == [("Call the plumber", "Reminder · Fri 18:00")]
    push.assert_called_once()
    assert push.call_args.args[1:3] == ("Reminder", "Call the plumber")
    assert push.call_args.kwargs["tag"] == f"item-{item.id}"
    assert db.list_items(test_user.id) == []


def test_check_in_posts_a_labelled_turn_pushes_and_is_deleted(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _add(db, test_user, test_conversation, kind="check_in", text="How's the tail?")

    item_scheduler.run_due_items(_NOW)

    assert _deliveries(db, test_conversation) == [("How's the tail?", "Check-in · Fri 18:00")]
    push.assert_called_once()
    assert db.list_items(test_user.id) == []


def test_late_within_grace_fires(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _add(db, test_user, test_conversation, next_run_at=_NOW - timedelta(hours=3))

    result = item_scheduler.run_due_items(_NOW)

    assert (result.fired, result.missed) == (1, 0)
    push.assert_called_once()


def test_late_past_grace_is_missed(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _add(db, test_user, test_conversation, next_run_at=_NOW - timedelta(hours=7))

    result = item_scheduler.run_due_items(_NOW)

    assert (result.fired, result.missed) == (0, 1)
    [(text, label)] = _deliveries(db, test_conversation)
    assert text == "Missed (was due Fri 13 Nov 2026 11:00): Call the plumber"
    assert label == "Reminder · missed"
    push.assert_not_called()
    assert db.list_items(test_user.id) == []


def test_watcher_silent_backs_off(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation, quiet_runs=6)

    item_scheduler.run_due_items(_NOW)

    stored = db.get_item(item.id, test_user.id)
    assert stored is not None
    assert (stored.quiet_runs, stored.next_run_at) == (7, _NOW + timedelta(hours=48))
    assert db.get_messages(test_conversation.id) == []
    push.assert_not_called()


def test_a_watcher_with_an_end_date_does_not_back_off(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(
        db, test_user, test_conversation, quiet_runs=6, expires_at=_NOW + timedelta(days=10)
    )

    item_scheduler.run_due_items(_NOW)

    stored = db.get_item(item.id, test_user.id)
    assert stored is not None
    assert stored.next_run_at == _NOW + timedelta(hours=24)


def test_back_off_is_capped_at_weekly() -> None:
    assert item_scheduler.next_watch_run(_NOW, 24, 70, has_until=False) == _NOW + timedelta(
        hours=168
    )
    assert item_scheduler.next_watch_run(_NOW, 6, 7, has_until=False) == _NOW + timedelta(hours=12)


def test_watcher_report_delivers_and_resets_quiet_runs(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation, quiet_runs=5)
    runs.return_value = RunOutcome("report", "A caretaker job was posted.")

    item_scheduler.run_due_items(_NOW)

    assert _deliveries(db, test_conversation) == [
        ("A caretaker job was posted.", "Watcher · update")
    ]
    stored = db.get_item(item.id, test_user.id)
    assert stored is not None
    assert (stored.quiet_runs, stored.last_result) == (0, "A caretaker job was posted.")
    push.assert_called_once()


def test_watcher_done_delivers_and_is_deleted(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _watcher(db, test_user, test_conversation)
    runs.return_value = RunOutcome("done", "A teacher job is posted.")

    item_scheduler.run_due_items(_NOW)

    assert _deliveries(db, test_conversation) == [("A teacher job is posted.", "Watcher · found")]
    assert db.list_items(test_user.id) == []


def test_watcher_expired_posts_stopped_turn_without_push(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _watcher(db, test_user, test_conversation, created_at=_NOW - timedelta(days=31))

    result = item_scheduler.run_due_items(_NOW)

    assert result.expired == 1
    [(text, label)] = _deliveries(db, test_conversation)
    assert text.startswith("Stopped watching: the school's job board")
    assert label == "Watcher · stopped"
    runs.assert_not_called()
    push.assert_not_called()
    assert db.list_items(test_user.id) == []


def test_three_failures_stop_the_watcher(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation, failures=1)
    runs.return_value = RunOutcome("failed", "", error="llm down")

    item_scheduler.run_due_items(_NOW)
    stored = db.get_item(item.id, test_user.id)
    assert stored is not None and stored.failures == 2
    push.assert_not_called()  # a failed run on its own stays quiet

    item_scheduler.run_due_items(stored.next_run_at)

    [(text, label)] = _deliveries(db, test_conversation)
    assert text.startswith("Stopped watching - kept failing")
    assert label == "Watcher · stopped"
    assert db.list_items(test_user.id) == []
    push.assert_called_once()  # one alert: it would otherwise vanish unnoticed


def test_a_success_resets_the_failures(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation, failures=2)

    item_scheduler.run_due_items(_NOW)

    stored = db.get_item(item.id, test_user.id)
    assert stored is not None and stored.failures == 0


def test_recurring_runs_on_its_cron_and_stays(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _add(
        db, test_user, test_conversation, kind="recurring", schedule="0 9 * * 1", text="School menu"
    )
    runs.return_value = RunOutcome("report", "Monday: soup and schnitzel.")

    item_scheduler.run_due_items(_NOW)

    stored = db.get_item(item.id, test_user.id)
    assert stored is not None
    assert stored.next_run_at == datetime(2026, 11, 16, 8, 0, tzinfo=UTC)  # Mon 09:00 Prague
    assert _deliveries(db, test_conversation) == [
        ("Monday: soup and schnitzel.", "Recurring · Fri 18:00")
    ]


def test_recurring_until_date_expires_quietly(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _add(
        db,
        test_user,
        test_conversation,
        kind="recurring",
        schedule="0 9 * * 1",
        text="School menu",
        expires_at=_NOW - timedelta(minutes=1),
    )

    item_scheduler.run_due_items(_NOW)

    [(text, label)] = _deliveries(db, test_conversation)
    assert text == "Stopped: reached its end date - School menu"
    assert label == "Recurring · stopped"
    push.assert_not_called()
    assert db.list_items(test_user.id) == []


def test_the_next_run_never_passes_the_expiry(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    expiry = _NOW + timedelta(hours=5)
    item = _watcher(db, test_user, test_conversation, interval_hours=168, expires_at=expiry)

    item_scheduler.run_due_items(_NOW)

    stored = db.get_item(item.id, test_user.id)
    assert stored is not None and stored.next_run_at == expiry


def test_resume_runs_once(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation, next_run_at=_NOW - timedelta(days=14))

    item_scheduler.run_due_items(_NOW)
    item_scheduler.run_due_items(_NOW + timedelta(minutes=1))

    assert runs.call_count == 1
    stored = db.get_item(item.id, test_user.id)
    assert stored is not None and stored.next_run_at == _NOW + timedelta(hours=24)


def test_stale_runs_are_reset_each_tick(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _watcher(db, test_user, test_conversation)
    db.claim_due_items(_NOW - timedelta(hours=1))  # a crashed run left it "running"

    result = item_scheduler.run_due_items(_NOW)

    assert result.run == 1


def test_one_bad_item_does_not_stop_the_tick(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _watcher(db, test_user, test_conversation)
    _add(db, test_user, test_conversation, text="Second")
    runs.side_effect = RuntimeError("boom")

    result = item_scheduler.run_due_items(_NOW)

    assert result.fired == 1


def test_a_bare_done_delivers_what_was_found(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _watcher(db, test_user, test_conversation)
    runs.return_value = RunOutcome("done", "")

    item_scheduler.run_due_items(_NOW)

    [(text, label)] = _deliveries(db, test_conversation)
    assert text == "Found: a teacher job is posted (the school's job board)"
    assert label == "Watcher · found"
    assert push.call_args.args[2] == text


def test_an_empty_recurring_report_is_silent(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    _add(
        db, test_user, test_conversation, kind="recurring", schedule="0 9 * * 1", text="School menu"
    )
    runs.return_value = RunOutcome("done", "")

    item_scheduler.run_due_items(_NOW)

    assert db.get_messages(test_conversation.id) == []
    push.assert_not_called()


def test_one_offs_fire_before_model_runs(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    order: list[str] = []
    runs.side_effect = lambda *a: order.append("run") or RunOutcome("silent", "")
    push.side_effect = lambda *a, **k: order.append("push")
    _watcher(db, test_user, test_conversation, next_run_at=_NOW - timedelta(minutes=5))
    _add(db, test_user, test_conversation, next_run_at=_NOW)

    item_scheduler.run_due_items(_NOW)

    assert order == ["push", "run"]


def _budgets_seen(runs: MagicMock) -> list[float | None]:
    """The run time budget each model run started with (turn_budget's var)."""
    from src.agent import turn_budget

    seen: list[float | None] = []

    def run(*_args: object, **_kwargs: object) -> RunOutcome:
        seen.append(turn_budget.initial_state([])["turn_time_budget_s"])
        return RunOutcome("silent", "")

    runs.side_effect = run
    return seen


@pytest.mark.parametrize(("elapsed", "budget"), [(0.0, 180.0), (100.0, 80.0)])
def test_a_run_gets_the_time_left_before_the_pass_deadline(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
    elapsed: float,
    budget: float,
) -> None:
    # systemd kills the pass at 300 s: a run must finish by the 270 s deadline,
    # with 90 s of margin for one more tool round and the final reply
    ticks = iter([0.0, elapsed])
    monkeypatch.setattr(item_scheduler, "_monotonic", lambda: next(ticks, elapsed))
    seen = _budgets_seen(runs)
    _watcher(db, test_user, test_conversation)

    assert item_scheduler.run_due_items(_NOW).run == 1
    assert seen == [pytest.approx(budget, abs=0.5)]


def test_a_run_with_too_little_time_left_waits_for_the_next_pass(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 270 - 150 - 90 = 30 s left, under the 60 s minimum: not started
    ticks = iter([0.0, 0.0, 150.0])
    monkeypatch.setattr(item_scheduler, "_monotonic", lambda: next(ticks, 150.0))
    first = _watcher(db, test_user, test_conversation, next_run_at=_NOW - timedelta(minutes=2))
    second = _watcher(db, test_user, test_conversation, next_run_at=_NOW - timedelta(minutes=1))

    result = item_scheduler.run_due_items(_NOW)

    assert result.run == 1
    stored = db.get_item(second.id, test_user.id)
    assert stored is not None
    assert (stored.status, stored.next_run_at, stored.failures) == ("active", second.next_run_at, 0)
    assert db.get_item(first.id, test_user.id).next_run_at > _NOW  # type: ignore[union-attr]


def test_a_reminder_fires_even_past_the_deadline(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(item_scheduler, "_monotonic", lambda: 1000.0)
    _add(db, test_user, test_conversation, kind="reminder", text="Call the plumber")

    assert item_scheduler.run_due_items(_NOW).fired == 1


def test_a_failing_recovery_does_not_stop_the_tick(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _watcher(db, test_user, test_conversation)
    runs.side_effect = RuntimeError("boom")
    monkeypatch.setattr(item_scheduler, "_give_back", MagicMock(side_effect=RuntimeError("locked")))

    result = item_scheduler.run_due_items(_NOW)  # must not raise

    assert result.run == 1


def test_a_result_after_cancel_is_dropped(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation)

    def cancel_during_run(*_: object) -> RunOutcome:
        db.delete_item(item.id, test_user.id)  # the user cancels while it runs
        return RunOutcome("report", "A caretaker job was posted.")

    runs.side_effect = cancel_during_run

    item_scheduler.run_due_items(_NOW)

    assert db.get_messages(test_conversation.id) == []
    push.assert_not_called()


def test_a_result_after_the_chat_is_trashed_is_dropped(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    item = _watcher(db, test_user, test_conversation)

    def trash_during_run(*_: object) -> RunOutcome:
        db.trash_conversation(test_conversation.id, test_user.id)
        return RunOutcome("done", "A teacher job is posted.")

    runs.side_effect = trash_during_run

    item_scheduler.run_due_items(_NOW)

    assert db.get_messages(test_conversation.id) == []
    push.assert_not_called()
    db.restore_conversation(test_conversation.id, test_user.id)
    stored = db.get_item(item.id, test_user.id)
    assert stored is not None and stored.status == "active"  # runs again once restored


# Standing jobs (phase 2 plan, A3): looser limits, pause with one alert, budget


def _job(
    db: Database, user: User, conversation: Conversation, **overrides: object
) -> ScheduledItem:
    fields: dict[str, object] = {
        "kind": "recurring",
        "text": "Send the morning briefing.",
        "schedule": "15 7 * * *",
        "grants": ["*"],
    }
    return _add(db, user, conversation, **(fields | overrides))


def _stored(db: Database, item: ScheduledItem) -> ScheduledItem:
    stored = db.get_item(item.id, item.user_id)
    assert stored is not None
    return stored


def test_standing_job_has_no_expiry(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation, expires_at=_NOW - timedelta(days=1))

    item_scheduler.run_due_items(_NOW)

    runs.assert_called_once()
    assert _stored(db, job).status == "active"


def test_standing_job_cron_runs_in_its_timezone(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation, timezone="America/New_York")

    item_scheduler.run_due_items(_NOW)

    # Fri 12:00 in New York -> next 07:15 there is Sat 12:15 UTC
    assert _stored(db, job).next_run_at == datetime(2026, 11, 14, 12, 15, tzinfo=UTC)


def test_any_cron_for_standing_hourly_ok(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation, schedule="0 * * * *")

    item_scheduler.run_due_items(_NOW)

    assert _stored(db, job).next_run_at == _NOW + timedelta(hours=1)


def test_over_budget_skips_without_counting_a_failure(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation, budget_usd=0.1)
    earlier = db.add_message(test_conversation.id, "assistant", "earlier run")
    db.save_message_cost(
        earlier.id, test_conversation.id, test_user.id, "m", 1, 1, 0.2, job_id=job.id
    )

    item_scheduler.run_due_items(_NOW)

    runs.assert_not_called()
    stored = _stored(db, job)
    assert (stored.failures, stored.status) == (0, "active")
    assert stored.next_run_at > _NOW
    [execution] = db.get_job_runs(job.id)
    assert execution.status == "failed"
    assert "over its daily budget" in (execution.error_message or "")


def test_a_light_item_without_a_budget_gets_the_default(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    """Nov 17 2026: watchers, recurring items and older jobs had no daily
    budget at all; UNATTENDED_DAILY_BUDGET_USD now applies to them."""
    watcher = _watcher(db, test_user, test_conversation)
    earlier = db.add_message(test_conversation.id, "assistant", "earlier run")
    spent = Config.UNATTENDED_DAILY_BUDGET_USD
    db.save_message_cost(
        earlier.id, test_conversation.id, test_user.id, "m", 1, 1, spent, job_id=watcher.id
    )

    item_scheduler.run_due_items(_NOW)

    runs.assert_not_called()
    assert _stored(db, watcher).next_run_at > _NOW


def test_an_own_budget_beats_the_default(
    db: Database, test_user: User, test_conversation: Conversation
) -> None:
    assert (
        item_scheduler.daily_budget(_job(db, test_user, test_conversation, budget_usd=0.3)) == 0.3
    )
    unset = _job(db, test_user, test_conversation, budget_usd=None)
    assert item_scheduler.daily_budget(unset) == Config.UNATTENDED_DAILY_BUDGET_USD


def test_standing_job_pauses_after_failures_with_one_alert(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation, failures=2)
    runs.return_value = RunOutcome("failed", "", error="Garmin login expired")

    item_scheduler.run_due_items(_NOW)

    stored = _stored(db, job)
    assert (stored.status, stored.paused_reason, stored.grants) == ("paused", "failures", ["*"])
    [(text, label)] = _deliveries(db, test_conversation)
    assert text.startswith("Paused after 3 failed runs: Garmin login expired")
    assert label is not None and "paused" in label
    push.assert_called_once()


def test_resume_clears_failures_and_reason(
    db: Database, test_user: User, test_conversation: Conversation
) -> None:
    job = _job(db, test_user, test_conversation, failures=3)
    db.set_item_paused(job.id, test_user.id, True, reason="failures")

    db.set_item_paused(job.id, test_user.id, False)

    stored = _stored(db, job)
    assert (stored.status, stored.failures, stored.paused_reason) == ("active", 0, None)


def test_standing_job_waits_while_its_approval_is_pending(
    make_run_card: Any,
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
) -> None:
    job = _job(db, test_user, test_conversation)
    make_run_card(job)

    item_scheduler.run_due_items(_NOW)

    runs.assert_not_called()
    stored = _stored(db, job)
    assert (stored.status, stored.failures) == ("active", 0)
    assert stored.next_run_at > _NOW


def test_run_job_now_claims_the_job_so_the_scheduler_skips_it(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation)
    claimed_meanwhile: list[list[ScheduledItem]] = []

    def run(item: ScheduledItem, user: User, **kwargs: object) -> RunOutcome:
        claimed_meanwhile.append(db.claim_due_items(_NOW))  # the scheduler's tick
        return RunOutcome("silent", "")

    runs.side_effect = run

    item_scheduler.run_job_now(job, test_user)

    assert claimed_meanwhile == [[]]
    stored = _stored(db, job)
    assert (stored.status, stored.next_run_at) == ("active", job.next_run_at)


def test_run_job_now_refuses_a_job_already_running(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation)
    [_] = db.claim_due_items(_NOW)  # the scheduler is running it

    with pytest.raises(item_scheduler.JobBusyError):
        item_scheduler.run_job_now(job, test_user)

    runs.assert_not_called()


def test_run_job_now_keeps_a_paused_job_paused(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    job = _job(db, test_user, test_conversation)
    db.set_item_paused(job.id, test_user.id, True, reason="failures")

    item_scheduler.run_job_now(job, test_user)

    stored = _stored(db, job)
    assert (stored.status, stored.paused_reason) == ("paused", "failures")


def test_run_job_now_refuses_a_job_waiting_for_approval(
    make_run_card: Any,
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
) -> None:
    job = _job(db, test_user, test_conversation)
    make_run_card(job)

    with pytest.raises(item_scheduler.JobHeldError, match="approval"):
        item_scheduler.run_job_now(job, test_user)

    runs.assert_not_called()


def test_a_run_resumed_after_an_approval_pushes_its_report(
    db: Database, test_user: User, test_conversation: Conversation, push: MagicMock, runs: MagicMock
) -> None:
    """The user may have tapped Approve from a push and left: the report
    of the run their answer resumed reaches them the same way."""
    job = _job(db, test_user, test_conversation)
    runs.return_value = RunOutcome("report", "Added the task.")

    item_scheduler.run_job_now(job, test_user, message="[Action approved: x]", trigger="approval")

    push.assert_called_once()


def test_each_item_logs_under_its_own_id(
    db: Database, test_user: User, test_conversation: Conversation, runs: MagicMock
) -> None:
    """The scheduler has no HTTP request: every run gets an id of its own."""
    seen: list[str | None] = []

    def run(*_args: object, **_kwargs: object) -> RunOutcome:
        seen.append(get_request_id())
        return RunOutcome("silent", "")

    runs.side_effect = run
    _watcher(db, test_user, test_conversation)
    _watcher(db, test_user, test_conversation)
    with request_id_scope(None):  # as in the timer process
        item_scheduler.run_due_items(_NOW)
        assert get_request_id() is None
    assert len(seen) == 2
    assert None not in seen
    assert seen[0] != seen[1]


def test_a_reminder_whose_delivery_failed_is_tried_again(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A one-off was deleted when its delivery raised before the chat message
    was posted: the reminder was simply gone (codebase review, Dec 18 2026)."""
    item = _add(db, test_user, test_conversation, kind="reminder", text="Call the plumber")
    real = item_scheduler.deliver
    calls = {"n": 0}

    def flaky(*args: Any, **kwargs: Any) -> Any:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("database is locked")
        return real(*args, **kwargs)

    monkeypatch.setattr(item_scheduler, "deliver", flaky)

    item_scheduler.run_due_items(_NOW)
    kept = db.get_item(item.id, test_user.id)
    assert kept is not None and kept.failures == 1

    assert item_scheduler.run_due_items(_NOW + timedelta(minutes=1)).fired == 1
    assert db.get_item(item.id, test_user.id) is None


def test_a_reminder_that_keeps_failing_is_dropped_in_the_end(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _add(db, test_user, test_conversation, kind="check_in", text="How was the run?")
    monkeypatch.setattr(item_scheduler, "deliver", MagicMock(side_effect=RuntimeError("boom")))

    for minute in range(Config.SCHEDULE_ITEM_MAX_FAILURES):
        item_scheduler.run_due_items(_NOW + timedelta(minutes=minute))

    assert db.get_item(item.id, test_user.id) is None


def test_a_posted_reminder_is_not_posted_again_when_its_delete_fails(
    db: Database,
    test_user: User,
    test_conversation: Conversation,
    push: MagicMock,
    runs: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _add(db, test_user, test_conversation, kind="reminder", text="Call the plumber")
    real_delete = type(db).delete_item
    fails = {"left": 1}

    def flaky_delete(self: Database, item_id: str, user_id: str | None = None) -> bool:
        if fails["left"]:
            fails["left"] -= 1
            raise RuntimeError("database is locked")
        return real_delete(self, item_id, user_id)

    monkeypatch.setattr(type(db), "delete_item", flaky_delete)

    item_scheduler.run_due_items(_NOW)
    item_scheduler.run_due_items(_NOW + timedelta(minutes=1))

    posted = [m for m in db.get_messages(test_conversation.id) if m.content == "Call the plumber"]
    assert len(posted) == 1
    assert db.get_item(item.id, test_user.id) is None
