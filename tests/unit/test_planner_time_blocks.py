"""Time blocks: the rules a plan must keep, and the card that reserves them."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from src.agent.proposals import resolve, turn_note
from src.agent.tool_results import set_current_request_id
from src.agent.tools import time_blocks as tool_module
from src.agent.tools.context import set_conversation_context
from src.agent.tools.time_blocks import (
    BlockEditError,
    TimeBlockArg,
    edit_block,
    plan_time_blocks,
    read_next_week,
)
from src.api.utils import proposal_to_response
from src.db.models import use_database
from src.services.planner.dashboard import place_tasks
from src.services.planner.google_calendar import CalendarWriteError, format_event
from src.services.planner.models import (
    Member,
    PlannerDashboard,
    PlannerDay,
    PlannerEvent,
    PlannerTask,
)
from src.services.planner.responsibility import assign_owners, shared_calendar_members
from src.services.planner.time_blocks import (
    TimeBlock,
    block_problems,
    days_through_next_week,
    deadline,
    event_body,
    flag_misfits,
    reserved_blocks,
)
from src.services.planner.todoist import split_overdue

if TYPE_CHECKING:
    from src.db.models import Conversation, Database, User

# Thu 17 Dec 2026, 10:00 in Prague
NOW = datetime(2026, 12, 17, 9, 0, tzinfo=UTC)
NEWS = PlannerTask(id="news", content="Finish the newsletter", due_date="2026-12-17T16:00:00")
PHOTOS = PlannerTask(id="photos", content="Sort the photos", due_date="2026-12-17")
LATE = PlannerTask(id="late", content="Return the parcel", due_date="2026-12-12")
SCHOOL = PlannerEvent(
    id="school",
    summary="School play",
    start="2026-12-17T14:00:00+01:00",
    end="2026-12-17T15:00:00+01:00",
    calendar_id="family@group",
)


def _dashboard(*events: PlannerEvent) -> PlannerDashboard:
    days = [
        PlannerDay(date=f"2026-12-{17 + i}", day_name="Today" if i == 0 else "Later")
        for i in range(7)
    ]
    days[0].tasks = [NEWS, PHOTOS]
    days[0].events = list(events)
    return PlannerDashboard(
        days=days, overdue_tasks=[LATE], todoist_connected=True, calendar_connected=True
    )


def _block(task: PlannerTask, start: str, end: str, day: int = 17) -> TimeBlock:
    def at(clock: str) -> datetime:
        return datetime.fromisoformat(f"2026-12-{day}T{clock}:00+01:00")

    return TimeBlock(task.id, task.content, at(start), at(end))


def _reserved(task: PlannerTask, start: str, end: str) -> PlannerEvent:
    return PlannerEvent(
        id=f"r-{task.id}",
        summary=task.content,
        start=f"2026-12-17T{start}:00+01:00",
        end=f"2026-12-17T{end}:00+01:00",
        calendar_id="primary",
        task_id=task.id,
    )


class TestRules:
    def test_free_time_before_the_deadline_is_fine(self) -> None:
        blocks = [_block(NEWS, "15:00", "16:00"), _block(PHOTOS, "21:00", "23:30")]
        assert block_problems(_dashboard(SCHOOL), blocks, NOW) == []

    def test_a_block_may_not_end_after_the_deadline(self) -> None:
        (problem,) = block_problems(_dashboard(), [_block(NEWS, "15:30", "16:30")], NOW)
        assert "due Thu 17 Dec 16:00" in problem

    def test_a_date_only_deadline_is_the_end_of_that_day(self) -> None:
        assert deadline(PHOTOS) == datetime(2026, 12, 17, 23, 0, tzinfo=UTC)
        (problem,) = block_problems(_dashboard(), [_block(PHOTOS, "10:00", "11:00", day=18)], NOW)
        assert "ends after it" in problem

    def test_an_overdue_task_can_still_get_time(self) -> None:
        assert block_problems(_dashboard(), [_block(LATE, "12:00", "12:30")], NOW) == []

    def test_taken_time_is_not_free(self) -> None:
        (problem,) = block_problems(_dashboard(SCHOOL), [_block(PHOTOS, "14:30", "15:30")], NOW)
        assert "overlaps “School play” (14:00–15:00)" in problem

    def test_someone_elses_event_does_not_count(self) -> None:
        theirs = replace(SCHOOL, takes_my_time=False)
        assert block_problems(_dashboard(theirs), [_block(PHOTOS, "14:30", "15:30")], NOW) == []

    def test_a_task_that_has_time_is_not_planned_twice(self) -> None:
        reserved = replace(SCHOOL, id="b1", summary=PHOTOS.content, task_id="photos")
        (problem,) = block_problems(_dashboard(reserved), [_block(PHOTOS, "18:00", "19:00")], NOW)
        assert "already has Thu 17 Dec, 14:00–15:00 reserved" in problem
        more = replace(_block(PHOTOS, "18:00", "19:00"), adds=True)
        assert block_problems(_dashboard(reserved), [more], NOW) == []

    def test_a_move_frees_the_time_it_leaves(self) -> None:
        dashboard = _dashboard(_reserved(NEWS, "12:00", "13:00"))
        here = reserved_blocks(dashboard)["r-news"]
        half_hour_later = replace(here, start=here.start + timedelta(minutes=30))
        photos = _block(PHOTOS, "11:30", "12:30")
        assert block_problems(dashboard, [half_hour_later, photos], NOW) == []
        assert block_problems(dashboard, [photos], NOW, [here]) == []
        assert "overlaps" in block_problems(dashboard, [photos], NOW)[0]

    @pytest.mark.parametrize(("start", "said"), [("12:30", "changed meanwhile"), (None, "changed")])
    def test_time_moved_by_hand_meanwhile_is_left_alone(self, start: str | None, said: str) -> None:
        planned = reserved_blocks(_dashboard(_reserved(NEWS, "12:00", "13:00")))["r-news"]
        now_there = [_reserved(NEWS, start, "13:00")] if start else []
        problems = block_problems(_dashboard(*now_there), [], NOW, [planned])
        assert len(problems) == 1
        assert said in problems[0]

    def test_time_under_way_cannot_be_moved(self) -> None:
        dashboard = _dashboard(_reserved(NEWS, "09:30", "11:00"))
        (problem,) = block_problems(dashboard, [], NOW, [reserved_blocks(dashboard)["r-news"]])
        assert "already begun" in problem

    def test_the_plan_reaches_the_end_of_next_week(self) -> None:
        # Monday sees two whole weeks, Sunday its own day and the next week
        assert days_through_next_week(date(2026, 12, 14)) == 14
        assert days_through_next_week(date(2026, 12, 20)) == 8

    @pytest.mark.parametrize(
        ("block", "said"),
        [
            (_block(PHOTOS, "09:00", "09:30"), "already passed"),
            (_block(PHOTOS, "12:00", "12:00"), "end must be after"),
            (_block(replace(PHOTOS, id="gone"), "12:00", "13:00"), "not an open task"),
        ],
    )
    def test_impossible_blocks(self, block: TimeBlock, said: str) -> None:
        (problem,) = block_problems(_dashboard(), [block], NOW)
        assert said in problem

    def test_two_blocks_may_not_overlap(self) -> None:
        blocks = [_block(NEWS, "12:00", "13:00"), _block(PHOTOS, "12:30", "13:30")]
        (problem,) = block_problems(_dashboard(), blocks, NOW)
        assert "overlap each other" in problem

    @pytest.mark.parametrize("source", ["calendar_error", "todoist_error"])
    def test_a_source_that_did_not_answer_is_not_an_empty_day(self, source: str) -> None:
        dashboard = _dashboard()
        setattr(dashboard, source, "timeout")
        (problem,) = block_problems(dashboard, [_block(PHOTOS, "12:00", "13:00")], NOW)
        assert "did not answer" in problem


class TestMisfits:
    """What a change around the plan broke (Dec 17 2026)."""

    def _flag(self, *events: PlannerEvent, done: tuple[str, ...] = ()) -> str | None:
        dashboard = _dashboard(_reserved(NEWS, "14:15", "15:15"), *events)
        flag_misfits(dashboard, set(done), NOW)
        return dashboard.days[0].events[0].needs_change

    def test_time_that_still_fits_is_not_flagged(self) -> None:
        assert self._flag() is None
        assert self._flag(replace(SCHOOL, takes_my_time=False)) is None

    def test_an_event_moved_over_it(self) -> None:
        assert self._flag(SCHOOL) == "Overlaps School play, 14:00–15:00"

    def test_its_task_is_done(self) -> None:
        assert self._flag(SCHOOL, done=("news",)) == "Task is done"

    def test_a_deadline_moved_before_it(self) -> None:
        dashboard = _dashboard(_reserved(NEWS, "15:30", "16:30"))
        flag_misfits(dashboard, set(), NOW)
        assert dashboard.days[0].events[0].needs_change == "Ends after the deadline, due 16:00"

    def test_what_is_over_is_not_flagged(self) -> None:
        dashboard = _dashboard(_reserved(NEWS, "08:00", "09:00"))
        flag_misfits(dashboard, {"news"}, NOW)
        assert dashboard.days[0].events[0].needs_change is None


class TestTimedTasks:
    """Dec 17 2026: a task due at a time was on no day at all (only plain dates matched)."""

    def test_a_timed_task_is_on_its_day(self) -> None:
        days = [PlannerDay(date="2026-12-17", day_name="Today")]
        place_tasks(days, [NEWS])
        assert days[0].tasks == [NEWS]

    def test_a_timed_task_of_an_earlier_day_is_overdue(self) -> None:
        raw = {"id": "1", "content": "Call", "due": {"date": "2020-01-01T10:00:00"}}
        upcoming, overdue = split_overdue([raw], {}, {})
        assert upcoming == []
        assert [task.id for task in overdue] == ["1"]


MEMBERS = {
    "family@group": [Member(id="u1", name="Eva"), Member(id="u2", name="Petr")],
}


class TestOwners:
    def _assigned(self, owners: list[str], usual: dict[str, list[str]]) -> PlannerEvent:
        event = replace(SCHOOL, owner_ids=owners)
        assign_owners([event], "u1", MEMBERS, usual)
        return event

    def test_the_named_person_has_it(self) -> None:
        event = self._assigned(["u2"], {"family@group": ["u1"]})
        assert (event.owner_ids, event.owner_is_usual, event.takes_my_time) == (
            ["u2"],
            False,
            False,
        )

    def test_nobody_named_follows_the_usual_person(self) -> None:
        event = self._assigned([], {"family@group": ["u1"]})
        assert (event.owner_ids, event.owner_is_usual, event.takes_my_time) == (["u1"], True, True)

    def test_without_a_usual_person_it_counts_for_everyone(self) -> None:
        event = self._assigned([], {})
        assert (event.owner_ids, event.takes_my_time) == ([], True)

    def test_someone_who_left_the_calendar_does_not_keep_it(self) -> None:
        assert self._assigned(["gone"], {}).takes_my_time is True

    def test_a_calendar_is_shared_when_two_people_selected_it(self, test_user: User) -> None:
        eva = replace(
            test_user, id="u1", name="Eva N", google_calendar_selected_ids=["primary", "f"]
        )
        petr = replace(
            test_user, id="u2", name="Petr N", google_calendar_selected_ids=["f", "work"]
        )
        assert shared_calendar_members([eva, petr]) == {
            "f": [{"id": "u1", "name": "Eva"}, {"id": "u2", "name": "Petr"}]
        }

    def test_an_event_brings_its_owner_and_task(self) -> None:
        event = format_event(
            {
                "id": "e",
                "extendedProperties": {
                    "shared": {"moneypenny_owner": "u1,u2"},
                    "private": {"moneypenny_task": "news"},
                },
            }
        )
        assert (event.owner_ids, event.task_id) == (["u1", "u2"], "news")


@pytest.fixture
def planner_chat(
    test_database: Database, test_user: User, test_conversation: Conversation
) -> Iterator[list[dict[str, Any]]]:
    """The planner over the fixture day; yields the events written to the calendar."""
    written: list[dict[str, Any]] = []
    with (
        use_database(test_database),
        patch.object(tool_module, "_fresh_dashboard", side_effect=lambda _: _dashboard(SCHOOL)),
        patch.object(tool_module, "user_tokens", return_value=(test_user.id, "t", "cal", None)),
        patch.object(tool_module, "utc_now", return_value=NOW),
        patch.object(
            tool_module, "insert_own_event", side_effect=lambda _, body: written.append(body)
        ),
    ):
        set_conversation_context(test_conversation.id, test_user.id)
        set_current_request_id("req-blocks")
        yield written
        set_conversation_context(None, None)
        set_current_request_id(None)


def _plan(*blocks: tuple[str, str, str]) -> str:
    args = [TimeBlockArg(task_id=t, start=s, end=e) for t, s, e in blocks]
    return str(plan_time_blocks.invoke({"blocks": args}))


TWO = (
    ("photos", "2026-12-17T17:30", "2026-12-17T18:15"),
    ("news", "2026-12-17T12:00", "2026-12-17T13:00"),
)


class TestCard:
    def _card(self, database: Database, conversation: Conversation) -> Any:
        (card,) = database.kind_proposals(conversation.id, "time_blocks")
        return card

    def test_the_card_shows_each_time_with_its_deadline(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        assert "PROPOSAL shown" in _plan(*TWO)
        card = self._card(test_database, test_conversation)
        assert card.summary == "Reserve time for 2 tasks"
        assert list(card.details.items()) == [
            ("Thu 17 Dec, 12:00–13:00", "Finish the newsletter · due\u00a016:00"),
            ("Thu 17 Dec, 17:30–18:15", "Sort the photos · due\u00a0that\u00a0day"),
        ]
        assert card.options[0]["label"] == "Reserve 2 time blocks"
        assert planner_chat == []

    def test_a_plan_that_breaks_a_rule_is_not_shown(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        answer = _plan(("news", "2026-12-17T14:30", "2026-12-17T15:30"))
        assert "overlaps “School play”" in answer
        assert test_database.kind_proposals(test_conversation.id, "time_blocks") == []

    def _edit(self, card: Any, index: int, start: str, minutes: int) -> Any:
        return edit_block(card, proposal_to_response(card)["blocks"][index]["id"], start, minutes)

    def test_one_block_gets_another_time_and_the_rest_stays(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        card = self._card(test_database, test_conversation)
        changed = self._edit(card, 1, "2026-12-17T18:00", 30)
        assert list(changed.details) == ["Thu 17 Dec, 12:00–13:00", "Thu 17 Dec, 18:00–18:30"]
        assert [b["minutes"] for b in proposal_to_response(changed)["blocks"]] == [60, 30]
        assert planner_chat == []
        assert resolve(changed, 0, "button").state == "approved"
        assert planner_chat[1]["start"]["dateTime"] == "2026-12-17T18:00:00+01:00"

    def test_a_time_that_breaks_a_rule_leaves_the_card(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        card = self._card(test_database, test_conversation)
        with pytest.raises(BlockEditError, match="due Thu 17 Dec 16:00"):
            self._edit(card, 0, "2026-12-17T15:30", 60)
        with pytest.raises(BlockEditError, match="overlap each other"):
            self._edit(card, 1, "2026-12-17T12:30", 45)
        assert self._card(test_database, test_conversation).details == card.details

    def test_the_agent_hears_the_times_the_user_set(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        self._edit(self._card(test_database, test_conversation), 1, "2026-12-17T18:00", 30)
        resolve(self._card(test_database, test_conversation), None, "button")
        assert "18:00–18:30: Sort the photos" in (turn_note(test_conversation.id) or "")

    def test_yes_writes_private_events_that_name_their_task(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        done = resolve(self._card(test_database, test_conversation), 0, "button")
        assert done.state == "approved"
        assert done.result and done.result.startswith("Time reserved: Finish the newsletter")
        assert [e["summary"] for e in planner_chat] == ["Finish the newsletter", "Sort the photos"]
        assert planner_chat[0]["extendedProperties"]["private"] == {"moneypenny_task": "news"}
        assert planner_chat[0]["visibility"] == "private"

    def test_a_schedule_that_changed_meanwhile_reserves_nothing(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        lunch = replace(
            SCHOOL,
            summary="Lunch",
            start="2026-12-17T12:30:00+01:00",
            end="2026-12-17T13:30:00+01:00",
        )
        with patch.object(tool_module, "_fresh_dashboard", return_value=_dashboard(lunch)):
            done = resolve(self._card(test_database, test_conversation), 0, "button")
        assert done.state == "failed"
        assert done.result and "overlaps “Lunch”" in done.result
        assert planner_chat == []

    def test_a_partial_failure_says_which_one(
        self, planner_chat: Any, test_database: Database, test_conversation: Conversation
    ) -> None:
        _plan(*TWO)
        answers = [None, CalendarWriteError("Google Calendar did not answer.")]
        with patch.object(tool_module, "insert_own_event", side_effect=answers):
            done = resolve(self._card(test_database, test_conversation), 0, "button")
        assert done.state == "approved"
        assert done.result and "Not done: Sort the photos" in done.result

    def test_sending_it_twice_is_one_event(self) -> None:
        block = _block(NEWS, "12:00", "13:00")
        assert event_body(replace(block, event_id="abc"))["id"] == "abc"

    def test_every_parameter_has_a_type(self) -> None:
        assert "array" in json.dumps(plan_time_blocks.args["blocks"])


class TestRepair:
    """A card that moves and releases what is already reserved."""

    @pytest.fixture
    def writes(self, planner_chat: Any) -> Iterator[list[tuple[str, ...]]]:
        writes: list[tuple[str, ...]] = []
        day = _dashboard(
            _reserved(NEWS, "14:15", "15:15"), SCHOOL, _reserved(PHOTOS, "16:30", "17:15")
        )
        with (
            patch.object(tool_module, "_fresh_dashboard", side_effect=lambda _: day),
            patch.object(
                tool_module,
                "patch_event",
                side_effect=lambda _, calendar, event, body: writes.append(
                    ("move", calendar, event, body["start"]["dateTime"], body["end"]["dateTime"])
                ),
            ),
            patch.object(
                tool_module,
                "delete_own_event",
                side_effect=lambda _, event: writes.append(("delete", event)),
            ),
        ):
            yield writes

    def _card(self, database: Database, conversation: Conversation) -> Any:
        (card,) = database.kind_proposals(conversation.id, "time_blocks")
        return card

    def _move(self, start: str, end: str, **more: Any) -> str:
        block = TimeBlockArg(
            task_id="news",
            start=f"2026-12-17T{start}",
            end=f"2026-12-17T{end}",
            event_id="r-news",
        )
        return str(plan_time_blocks.invoke({"blocks": [block], **more}))

    def test_only_what_changes_is_on_the_card_and_written(
        self, writes: Any, planner_chat: Any, test_database: Database, test_conversation: Any
    ) -> None:
        assert "PROPOSAL shown" in self._move("15:00", "15:30")
        card = self._card(test_database, test_conversation)
        assert card.summary == "Move reserved time"
        assert list(card.details.items()) == [
            ("Thu 17 Dec, 15:00–15:30", "Finish the newsletter · was 14:15–15:15 · due\u00a016:00")
        ]
        assert writes == []
        done = resolve(card, 0, "button")
        assert done.result == "Time moved: Finish the newsletter, Thu 17 Dec 15:00–15:30."
        assert writes == [
            (
                "move",
                "primary",
                "r-news",
                "2026-12-17T15:00:00+01:00",
                "2026-12-17T15:30:00+01:00",
            )
        ]
        assert planner_chat == []

    def test_release_is_its_own_row(
        self, writes: Any, test_database: Database, test_conversation: Any
    ) -> None:
        self._move("16:00", "16:00")  # refused: no length
        self._move("15:00", "16:00", release=["r-photos"])
        card = self._card(test_database, test_conversation)
        assert list(card.details) == [
            "Thu 17 Dec, 15:00–16:00",
            "Release Thu 17 Dec, 16:30–17:15",
        ]
        assert card.options[0]["label"] == "Change the plan"
        # The editor's times are the first rows; a released one has none
        assert len(proposal_to_response(card)["blocks"]) == 1
        edited = edit_block(card, "r-news", "2026-12-17T15:15", 45)
        assert "was 14:15–15:15" in str(edited.details)
        resolve(edited, 0, "button")
        assert [write[:2] for write in writes] == [("delete", "r-photos"), ("move", "primary")]

    def test_an_event_that_reserves_no_time_cannot_be_released(self, writes: Any) -> None:
        answer = str(plan_time_blocks.invoke({"release": ["school"]}))
        assert "not time reserved for a task: school" in answer

    def test_another_tasks_time_is_not_moved(self, writes: Any) -> None:
        block = TimeBlockArg(
            task_id="photos", start="2026-12-17T18:00", end="2026-12-17T19:00", event_id="r-news"
        )
        assert "is not time reserved for task photos" in str(
            plan_time_blocks.invoke({"blocks": [block]})
        )


class TestNextWeek:
    def test_it_reads_monday_to_sunday_with_the_time_already_reserved(
        self, planner_chat: Any
    ) -> None:
        first = date(2026, 12, 17)
        days = [
            PlannerDay(date=(first + timedelta(days=i)).isoformat(), day_name="x")
            for i in range(days_through_next_week(first))
        ]
        days[0].events = [_reserved(LATE, "12:00", "13:30")]
        for i in (3, 4, 10):  # Sun 20, Mon 21, Sun 27
            days[i].tasks = [replace(LATE, due_date=days[i].date)]
        week = PlannerDashboard(days=days, todoist_connected=True, calendar_connected=True)
        with patch.object(tool_module, "_fresh_dashboard", return_value=week):
            read = json.loads(read_next_week.invoke({}))
        assert [day["date"] for day in read["days"]] == ["2026-12-21", "2026-12-27"]
        assert read["days"][0]["tasks"][0]["reserved_minutes"] == 90

    def test_a_silent_source_is_not_an_empty_week(self, planner_chat: Any) -> None:
        week = replace(_dashboard(), calendar_error="timeout")
        with patch.object(tool_module, "_fresh_dashboard", return_value=week):
            assert "Google Calendar did not answer" in read_next_week.invoke({})
