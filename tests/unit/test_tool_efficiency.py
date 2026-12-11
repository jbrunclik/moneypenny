"""Tests for the tool-efficiency work (Sep 2026).

A prod log audit found the agent drip-feeding one tool call per round: 866
web_search calls across 864 separate rounds, 99% single-query, plus 57
get-then-set kv_store round pairs and a Garmin client rebuilt (two extra HTTP
round trips) on every single call. These cover the mechanisms added to stop
that: per-turn call counting, the batching nudges attached to search results,
kv_store merge, and the cached Garmin session.
"""

import json
import logging
from typing import ClassVar
from unittest.mock import MagicMock, patch

import pytest

from src.agent.tool_results import set_current_request_id
from src.agent.tools.agent_kv import kv_store
from src.agent.tools.turn_usage import (
    get_tool_call_count,
    record_tool_call,
    reset_turn_usage,
)
from src.auth.garmin_auth import GarminAuthError
from src.services import garmin_session
from src.utils.json_merge import merge_patch


@pytest.fixture
def turn():
    """A request-scoped turn, torn down so counts never leak between tests."""
    set_current_request_id("test-request")
    reset_turn_usage()
    yield
    reset_turn_usage()
    set_current_request_id(None)


class TestTurnUsage:
    def test_counts_increment_within_a_turn(self, turn) -> None:
        assert record_tool_call("web_search") == 1
        assert record_tool_call("web_search") == 2
        assert get_tool_call_count("web_search") == 2

    def test_tools_counted_independently(self, turn) -> None:
        record_tool_call("web_search")
        assert record_tool_call("fetch_url") == 1
        assert get_tool_call_count("web_search") == 1

    def test_separate_turns_do_not_share_counts(self, turn) -> None:
        record_tool_call("web_search")
        set_current_request_id("another-request")
        try:
            assert get_tool_call_count("web_search") == 0
        finally:
            reset_turn_usage()
            set_current_request_id("test-request")

    def test_no_request_context_is_inert(self) -> None:
        """Evals and unit tests run without a request; counting must not blow up."""
        set_current_request_id(None)
        assert record_tool_call("web_search") == 0
        assert get_tool_call_count("web_search") == 0


class TestBatchingNudge:
    # The escalating 2nd/3rd-search text nudges were removed Sep 30 2026 (measured
    # no effect); a repeat single search now runs as research - see
    # tests/unit/test_search_escalation.py

    def test_batched_call_counts_as_one_search(self, turn) -> None:
        """A five-query call is the desired behaviour, so it must not self-nudge."""
        with patch(
            "src.agent.tools.web._search_one",
            side_effect=lambda q, n, *_: {"query": q, "results": []},
        ):
            from src.agent.tools.web import web_search

            result = json.loads(web_search.invoke({"queries": ["a", "b", "c", "d", "e"]}))
        assert len(result["searches"]) == 5
        assert "_efficiency" not in result

    def test_chained_fetch_nudge_only_after_a_search(self, turn) -> None:
        """fetch_url opening a search result is nudged toward research; fetching
        a URL the user gave (no search this turn) is not."""
        from src.agent.tools.web import fetch_url

        page = MagicMock(status_code=200, is_redirect=False, headers={"content-type": "text/html"})
        page.text = "<html><body><p>" + "Plenty of page text. " * 20 + "</p></body></html>"
        with patch("src.agent.tools.web._fetch_response", return_value=(page, None, None)):
            before = fetch_url.invoke({"url": "https://example.com/a"})
            record_tool_call("web_search")
            after = fetch_url.invoke({"url": "https://example.com/b"})
        assert "EFFICIENCY" not in before
        assert "EFFICIENCY" in after and "research" in after


class TestMergePatch:
    def test_adds_and_overwrites_scalars(self) -> None:
        assert merge_patch({"a": 1, "b": 2}, {"b": 3, "c": 4}) == {"a": 1, "b": 3, "c": 4}

    def test_nested_objects_merge_rather_than_replace(self) -> None:
        base = {"progress": {"squat": 100, "bench": 60}}
        assert merge_patch(base, {"progress": {"bench": 65}}) == {
            "progress": {"squat": 100, "bench": 65}
        }

    def test_null_deletes_a_key(self) -> None:
        assert merge_patch({"a": 1, "b": 2}, {"b": None}) == {"a": 1}

    def test_base_is_not_mutated(self) -> None:
        base = {"a": {"b": 1}}
        merge_patch(base, {"a": {"c": 2}})
        assert base == {"a": {"b": 1}}


class TestKvMerge:
    """kv_store merge collapses the get-then-set pattern into one round."""

    def _invoke(self, args: dict, stored: str | None, count: int = 0) -> str:
        with (
            patch(
                "src.agent.tools.agent_kv.get_conversation_context",
                return_value=("c1", "u1"),
            ),
            patch("src.agent.tools.agent_kv.get_standing_namespace", return_value="sports"),
            patch("src.agent.tools.agent_kv.db") as mock_db,
        ):
            mock_db.kv_get.return_value = stored
            mock_db.kv_count.return_value = count
            result = kv_store.invoke(args)
            self.written = mock_db.kv_set.call_args[0][3] if mock_db.kv_set.call_args else None
        return result

    def test_merges_into_existing_object(self) -> None:
        self._invoke(
            {"action": "merge", "key": "cycling:progress", "value": '{"ftp": 265}'},
            stored='{"ftp": 250, "weight": 74}',
        )
        assert json.loads(self.written) == {"ftp": 265, "weight": 74}

    def test_creates_the_key_when_absent(self) -> None:
        self._invoke(
            {"action": "merge", "key": "cycling:goals", "value": '{"target": "sub-3h"}'},
            stored=None,
        )
        assert json.loads(self.written) == {"target": "sub-3h"}

    def test_rejects_non_object_patch(self) -> None:
        result = self._invoke({"action": "merge", "key": "k", "value": "[1, 2]"}, stored=None)
        assert "requires a JSON object" in result

    def test_rejects_merging_into_a_non_object(self) -> None:
        result = self._invoke({"action": "merge", "key": "k", "value": '{"a": 1}'}, stored="[1, 2]")
        assert "not a JSON object" in result

    def test_invalid_action_lists_merge(self) -> None:
        result = self._invoke({"action": "frobnicate", "key": "k"}, stored=None)
        assert "merge" in result

    def test_rejects_a_missing_key_or_invalid_json(self) -> None:
        no_key = self._invoke({"action": "merge", "value": '{"a": 1}'}, stored=None)
        bad_patch = self._invoke({"action": "merge", "key": "k", "value": "{oops"}, stored=None)
        bad_stored = self._invoke({"action": "merge", "key": "k", "value": '{"a": 1}'}, "{oops")
        assert "'key' is required for 'merge' action." in no_key
        assert "Value must be valid JSON." in bad_patch
        assert "is not valid JSON. Use 'set' to replace it." in bad_stored
        assert self.written is None

    def test_a_new_key_in_a_full_namespace_is_refused(self) -> None:
        result = self._invoke(
            {"action": "merge", "key": "k", "value": '{"a": 1}'}, stored=None, count=1000
        )
        assert "reached the maximum of 1000 keys" in result
        assert self.written is None

    def test_an_oversized_merge_result_is_refused(self) -> None:
        stored = json.dumps({"big": "x" * 65530})
        result = self._invoke({"action": "merge", "key": "k", "value": '{"more": 1}'}, stored)
        assert "Merged value too large" in result
        assert self.written is None


class TestGarminSessionCache:
    """The client is cached per user; a token change invalidates it at once."""

    def setup_method(self) -> None:
        garmin_session.clear_sessions()

    def teardown_method(self) -> None:
        garmin_session.clear_sessions()

    @staticmethod
    def _user(token: str) -> MagicMock:
        user = MagicMock()
        user.garmin_token = token
        return user

    def test_second_call_reuses_the_session(self) -> None:
        with (
            patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")),
            patch(
                "src.services.garmin_session.create_client_from_tokens",
                return_value=MagicMock(),
            ) as mock_create,
        ):
            first = garmin_session.get_client("u1")
            second = garmin_session.get_client("u1")

        assert first is second
        mock_create.assert_called_once()

    def test_changed_token_rebuilds_immediately(self) -> None:
        """A reconnect rewrites the token; every worker must drop its session."""
        with (
            patch(
                "src.services.garmin_session.create_client_from_tokens",
                side_effect=lambda t: MagicMock(name=t),
            ) as mock_create,
        ):
            with patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")):
                first = garmin_session.get_client("u1")
            with patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-b")):
                second = garmin_session.get_client("u1")

        assert first is not second
        assert mock_create.call_count == 2

    def test_no_token_means_not_connected(self) -> None:
        with patch("src.db.models.db.get_user_by_id", return_value=self._user("")):
            assert garmin_session.get_client("u1") is None

    def test_login_failure_returns_none(self) -> None:
        with (
            patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")),
            patch(
                "src.services.garmin_session.create_client_from_tokens",
                # create_client_from_tokens wraps every failure in GarminAuthError
                side_effect=GarminAuthError("session expired"),
            ),
        ):
            assert garmin_session.get_client("u1") is None

    def test_unchanged_tokens_are_not_rewritten(self) -> None:
        """Persisting on every API call meant 4 identical DB writes per details call."""
        client = MagicMock()
        with (
            patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")),
            patch("src.services.garmin_session.create_client_from_tokens", return_value=client),
        ):
            garmin_session.get_client("u1")

        with (
            patch("src.services.garmin_session.refresh_and_serialize", return_value="tok-a"),
            patch("src.db.models.db.refresh_user_garmin_token") as mock_update,
        ):
            garmin_session.persist_tokens_if_changed("u1", client)

        mock_update.assert_not_called()

    def test_rotated_tokens_are_written_back(self) -> None:
        client = MagicMock()
        with (
            patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")),
            patch("src.services.garmin_session.create_client_from_tokens", return_value=client),
        ):
            garmin_session.get_client("u1")

        with (
            patch("src.services.garmin_session.refresh_and_serialize", return_value="tok-rotated"),
            patch("src.db.models.db.refresh_user_garmin_token") as mock_update,
        ):
            garmin_session.persist_tokens_if_changed("u1", client)

        mock_update.assert_called_once_with("u1", "tok-a", "tok-rotated")

    def test_a_saved_refresh_is_logged_apart_from_a_reconnect(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        """ "User Garmin connected" is written on a reconnect and on a saved
        refresh alike; the review counts reconnects (Dec 9 2026)."""
        caplog.set_level(logging.INFO)
        client = MagicMock()
        with (
            patch("src.db.models.db.get_user_by_id", return_value=self._user("tok-a")),
            patch("src.services.garmin_session.create_client_from_tokens", return_value=client),
        ):
            garmin_session.get_client("u1")
        with (
            patch("src.services.garmin_session.refresh_and_serialize", return_value="tok-rotated"),
            patch("src.db.models.db.refresh_user_garmin_token"),
        ):
            garmin_session.persist_tokens_if_changed("u1", client)
        [line] = [r for r in caplog.records if r.getMessage() == "Garmin refreshed tokens saved"]
        assert line.user_id == "u1"  # type: ignore[attr-defined]


class TestGarminRefreshAfterDisconnect:
    """A refresh in flight must not undo a disconnect or a reconnect (Dec 2026)."""

    def setup_method(self) -> None:
        garmin_session.clear_sessions()

    def teardown_method(self) -> None:
        garmin_session.clear_sessions()

    @pytest.fixture
    def stored(self, test_database, test_user):
        from src.db.models import set_database

        previous = set_database(test_database)
        test_database.update_user_garmin_token(test_user.id, "tok-a")
        client = MagicMock()
        with patch("src.services.garmin_session.create_client_from_tokens", return_value=client):
            assert garmin_session.get_client(test_user.id) is client
        yield test_database, test_user.id, client
        set_database(previous)

    def _refresh(self, user_id: str, client: MagicMock) -> None:
        with patch("src.services.garmin_session.refresh_and_serialize", return_value="tok-rot"):
            garmin_session.persist_tokens_if_changed(user_id, client)

    def test_a_refresh_is_saved(self, stored) -> None:
        database, user_id, client = stored
        self._refresh(user_id, client)
        assert database.get_user_by_id(user_id).garmin_token == "tok-rot"

    def test_a_disconnect_during_a_refresh_stays_disconnected(self, stored) -> None:
        database, user_id, client = stored
        database.update_user_garmin_token(user_id, None)
        self._refresh(user_id, client)
        assert database.get_user_by_id(user_id).garmin_token is None

    def test_a_reconnect_during_a_refresh_keeps_the_new_login(self, stored) -> None:
        database, user_id, client = stored
        database.update_user_garmin_token(user_id, "tok-new-login")
        self._refresh(user_id, client)
        assert database.get_user_by_id(user_id).garmin_token == "tok-new-login"


class TestReadinessSnapshot:
    """One call replaces readiness + sleep + HRV + stats + status + activities."""

    def _invoke(self, mapping: dict) -> dict:
        def fake(garmin, method, *args, **kwargs):
            val = mapping.get(method, {})
            if isinstance(val, Exception):
                raise val
            return val

        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", side_effect=fake),
        ):
            from src.agent.tools.garmin import garmin_connect

            return json.loads(
                garmin_connect.invoke(
                    {"action": "get_readiness_snapshot", "date_str": "2026-09-06"}
                )
            )

    def test_gathers_every_section(self) -> None:
        out = self._invoke(
            {
                "get_training_readiness": {"score": 72},
                "get_sleep_data": {"dailySleepDTO": {"sleepTimeSeconds": 27000}},
                "get_hrv_data": {"hrvSummary": {"lastNightAvg": 58}},
                "get_stats": {"bodyBatteryAtWakeTime": 81},
                "get_training_status": {"trainingStatus": "productive"},
                "get_activities_by_date": [{"activityId": 1}, {"activityId": 2}],
            }
        )
        assert out["action"] == "get_readiness_snapshot"
        assert out["date"] == "2026-09-06"
        assert out["training_readiness"] == {"score": 72}
        assert out["hrv"] == {"hrvSummary": {"lastNightAvg": 58}}
        assert out["stats"] == {"bodyBatteryAtWakeTime": 81}
        assert out["training_status"] == {"trainingStatus": "productive"}
        assert len(out["recent_activities"]) == 2

    def test_a_failing_section_does_not_sink_the_snapshot(self) -> None:
        """Not every device reports HRV; the rest of the snapshot must survive."""
        out = self._invoke(
            {
                "get_training_readiness": {"score": 60},
                "get_hrv_data": Exception("no HRV for this device"),
            }
        )
        assert out["training_readiness"] == {"score": 60}
        assert "no HRV" in out["hrv"]["error"]

    def test_snapshot_is_an_advertised_action(self) -> None:
        from src.agent.tools.garmin import garmin_connect

        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            listed = json.loads(garmin_connect.invoke({"action": "no_such_action"}))
        assert "get_readiness_snapshot" in listed["available_actions"]


class TestMorningSummary:
    """The briefing's compact view of the same snapshot (Nov 11 2026: the full
    snapshot was 39k characters and pushed the briefing past its budget)."""

    _DATA: ClassVar[dict[str, object]] = {
        "get_training_readiness": [
            {"calendarDate": "2026-09-05", "score": 40, "level": "LOW"},
            {
                "calendarDate": "2026-09-06",
                "score": 72,
                "level": "MODERATE",
                "feedbackShort": "RECOVERED",
                "extra": "x" * 2000,
            },
        ],
        "get_sleep_data": {
            "dailySleepDTO": {
                "sleepTimeSeconds": 27000,
                "deepSleepSeconds": 5400,
                "lightSleepSeconds": 14400,
                "remSleepSeconds": 6000,
                "awakeSleepSeconds": 1200,
                "sleepScores": {"overall": {"value": 82, "qualifierKey": "GOOD"}},
            },
            "sleepLevels": [{"x": i} for i in range(500)],
        },
        "get_hrv_data": {
            "hrvSummary": {"lastNightAvg": 58, "weeklyAvg": 61, "status": "BALANCED"},
            "hrvReadings": [{"v": i} for i in range(300)],
        },
        "get_stats": {
            "bodyBatteryAtWakeTime": 81,
            "bodyBatteryMostRecentValue": 55,
            "restingHeartRate": 48,
            "lastSevenDaysAvgRestingHeartRate": 50,
            "totalSteps": 1200,
        },
        "get_training_status": {"latest": {"trainingStatusFeedbackPhrase": "PRODUCTIVE_1"}},
        "get_activities_by_date": [
            {
                "activityName": f"Ride {i}",
                "activityType": {"typeKey": "cycling"},
                "startTimeLocal": "2026-09-05 07:00:00",
                "duration": 3600.0,
                "distance": 30000.0,
                "averageHR": 140,
                "activityTrainingLoad": 80.4,
                "splitSummaries": [{"x": j} for j in range(50)],
            }
            for i in range(5)
        ],
    }

    def _invoke(self, mapping: dict, action: str = "get_morning_summary") -> dict:
        def fake(garmin, method, *args, **kwargs):
            val = mapping.get(method, {})
            if isinstance(val, Exception):
                raise val
            return val

        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", side_effect=fake),
        ):
            from src.agent.tools.garmin import garmin_connect

            return json.loads(garmin_connect.invoke({"action": action, "date_str": "2026-09-06"}))

    def test_keeps_the_morning_numbers(self) -> None:
        out = self._invoke(self._DATA)
        assert out["action"] == "get_morning_summary"
        assert out["wake"] == {
            "body_battery_at_wake": 81,
            "resting_hr": 48,
            "resting_hr_7d_avg": 50,
        }
        assert out["sleep"] == {
            "duration_h": 7.5,
            "score": 82,
            "quality": "GOOD",
            "deep_min": 90,
            "light_min": 240,
            "rem_min": 100,
            "awake_min": 20,
        }
        assert out["hrv"] == {"last_night_avg": 58, "weekly_avg": 61, "status": "BALANCED"}
        assert out["training_readiness"] == {
            "score": 72,
            "level": "MODERATE",
            "feedback": "RECOVERED",
        }
        assert out["training_status"] == "PRODUCTIVE_1"
        assert out["recent_activities"][0] == {
            "name": "Ride 0",
            "type": "cycling",
            "start": "2026-09-05 07:00:00",
            "duration_min": 60,
            "distance_km": 30.0,
            "avg_hr": 140,
            "training_load": 80,
        }
        assert len(out["recent_activities"]) == 3
        assert "get_readiness_snapshot" in out["note"]

    def test_is_a_small_fraction_of_the_full_snapshot(self) -> None:
        compact = json.dumps(self._invoke(self._DATA))
        full = json.dumps(self._invoke(self._DATA, "get_readiness_snapshot"))
        assert len(compact) < 1500
        assert len(compact) * 5 < len(full)

    def test_the_full_snapshot_is_unchanged(self) -> None:
        """Sports coaching needs every field: the snapshot keeps them."""
        full = self._invoke(self._DATA, "get_readiness_snapshot")
        assert full["sleep"]["dailySleepDTO"]["deepSleepSeconds"] == 5400
        assert full["stats"]["bodyBatteryMostRecentValue"] == 55
        assert len(full["recent_activities"]) == 5

    def test_a_failing_section_is_named_and_the_rest_stands(self) -> None:
        out = self._invoke({**self._DATA, "get_hrv_data": Exception("no HRV for this device")})
        assert out["hrv"] is None
        assert "no HRV" in out["errors"]["hrv"]
        assert out["wake"]["body_battery_at_wake"] == 81

    def test_missing_fields_are_left_out(self) -> None:
        out = self._invoke({})
        assert out["wake"] == {}
        assert out["sleep"] == {}
        assert out["recent_activities"] == []

    def test_is_an_advertised_action(self) -> None:
        from src.agent.tools.garmin import garmin_connect

        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            listed = json.loads(garmin_connect.invoke({"action": "no_such_action"}))
        assert "get_morning_summary" in listed["available_actions"]
