"""Unit tests for the Garmin tool's guard logic (T2 leftovers).

The garth API itself is not exercised - these cover the connection guard,
action dispatch, error mapping and the bulky-field stripping that keeps
50-200KB activity payloads out of LLM context.
"""

import json
from unittest.mock import MagicMock, patch

import pytest

from src.agent.tools.garmin import garmin_connect, safe_api_call
from src.agent.tools.garmin_courses import (
    detect_climbs,
    profile_samples,
    slim_course_detail,
    slim_course_summary,
)
from src.agent.tools.garmin_payloads import strip_bulky_fields


def _advertised_actions() -> list[str]:
    """The actions the tool offers, as it lists them for an unknown one."""
    with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
        result = json.loads(garmin_connect.invoke({"action": "fly_to_moon"}))
    return list(result["available_actions"])


def _ramp(d0, d1, e0, e1, step=50):
    """Straight elevation ramp of (distance_m, elevation_m) points, inclusive."""
    pts = []
    d = d0
    span = d1 - d0
    while d <= d1:
        frac = (d - d0) / span if span else 0
        pts.append((float(d), e0 + (e1 - e0) * frac))
        d += step
    return pts


class TestClimbDetection:
    def test_flat_profile_has_no_climbs(self):
        pts = _ramp(0, 3000, 100, 100)
        assert detect_climbs(pts) == []

    def test_single_climb(self):
        # 100 m gain over 2 km = 5% grade
        pts = _ramp(0, 2000, 100, 200)
        climbs = detect_climbs(pts)
        assert len(climbs) == 1
        c = climbs[0]
        assert c["gain_m"] == 100
        assert c["length_km"] == 2.0
        assert 4.5 <= c["avg_grade_pct"] <= 5.5

    def test_small_bump_below_threshold_ignored(self):
        # 15 m gain — below the 25 m minimum
        assert detect_climbs(_ramp(0, 500, 100, 115)) == []

    def test_climb_descent_climb_gives_two(self):
        pts = _ramp(0, 1000, 100, 170) + _ramp(1000, 2000, 170, 100) + _ramp(2000, 3000, 100, 160)
        climbs = detect_climbs(pts)
        assert len(climbs) == 2
        assert climbs[0]["start_km"] == 0.0
        assert climbs[1]["start_km"] == 2.0

    def test_small_dip_within_climb_does_not_split(self):
        # rise, tiny 8 m dip (< 12 m tolerance), rise again -> one climb
        pts = _ramp(0, 1000, 100, 160) + _ramp(1000, 1100, 160, 152) + _ramp(1100, 2000, 152, 210)
        climbs = detect_climbs(pts)
        assert len(climbs) == 1


class TestProfileAndSummary:
    def test_profile_downsamples_to_n(self):
        pts = _ramp(0, 10000, 100, 300, step=10)  # 1001 points
        prof = profile_samples(pts, 32)
        assert len(prof) == 32
        assert prof[0] == {"km": 0.0, "elev_m": 100}
        assert prof[-1]["km"] == 10.0

    def test_profile_keeps_all_when_fewer_than_n(self):
        pts = [(0.0, 100.0), (500.0, 120.0), (1000.0, 110.0)]
        prof = profile_samples(pts, 32)
        assert len(prof) == 3

    def test_slim_course_summary(self):
        item = {
            "courseId": 1,
            "courseName": "Test",
            "activityType": {"typeKey": "gravel_cycling"},
            "distanceInMeters": 86363.28,
            "elevationGainInMeters": 1218.91,
            "elevationLossInMeters": 1221.3,
            "favorite": False,
        }
        assert slim_course_summary(item) == {
            "course_id": 1,
            "name": "Test",
            "activity_type": "gravel_cycling",
            "distance_km": 86.36,
            "elevation_gain_m": 1219,
            "elevation_loss_m": 1221,
            "favorite": False,
        }

    def test_slim_course_detail_uses_exact_totals_and_derives_climbs(self):
        geo = [{"distance": d, "elevation": e} for d, e in _ramp(0, 2000, 100, 200)]
        detail = {
            "courseId": 9,
            "courseName": "D",
            "distanceMeter": 2000.0,
            "elevationGainMeter": 101.0,
            "elevationLossMeter": 0.0,
            "geoPoints": geo,
        }
        out = slim_course_detail(detail)
        assert out["distance_km"] == 2.0
        assert out["elevation_gain_m"] == 101  # exact Garmin value, not derived
        assert out["climb_count"] == 1
        assert out["min_elevation_m"] == 100
        assert out["max_elevation_m"] == 200


class TestCourseDispatch:
    def test_get_courses_slims_and_filters(self):
        raw = [
            {
                "courseId": 1,
                "courseName": "Ride",
                "activityType": {"typeKey": "gravel_cycling"},
                "distanceInMeters": 1000,
                "elevationGainInMeters": 10,
                "elevationLossInMeters": 10,
            },
            {
                "courseId": 2,
                "courseName": "Run",
                "activityType": {"typeKey": "trail_running"},
                "distanceInMeters": 500,
                "elevationGainInMeters": 5,
                "elevationLossInMeters": 5,
            },
        ]
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", return_value=raw),
        ):
            out = json.loads(
                garmin_connect.invoke({"action": "get_courses", "activity_type": "cycling"})
            )
        assert out["count"] == 1
        assert out["courses"][0]["name"] == "Ride"

    def test_get_course_details_requires_course_id(self):
        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            out = json.loads(garmin_connect.invoke({"action": "get_course_details"}))
        assert "course_id is required" in out["error"]

    def test_course_actions_in_action_set(self):
        assert {"get_courses", "get_course_details"} <= set(_advertised_actions())


class TestGarminGuards:
    def test_not_connected(self) -> None:
        with patch("src.agent.tools.garmin.get_garmin_client", return_value=None):
            result = json.loads(garmin_connect.invoke({"action": "get_stats"}))
        assert result["error"] == "Garmin not connected"
        assert result["retriable"] is False

    def test_unknown_action_lists_available(self) -> None:
        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            result = json.loads(garmin_connect.invoke({"action": "fly_to_moon"}))
        assert "Unknown action" in result["error"]
        assert result["available_actions"] == sorted(result["available_actions"])
        assert "get_stats" in result["available_actions"]

    def test_activity_details_requires_id(self) -> None:
        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            result = json.loads(garmin_connect.invoke({"action": "get_activity_details"}))
        assert "activity_id is required" in result["error"]

    def test_get_stats_happy_path(self) -> None:
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch(
                "src.agent.tools.garmin.safe_api_call",
                return_value={"totalSteps": 12000},
            ),
        ):
            result = json.loads(
                garmin_connect.invoke({"action": "get_stats", "date_str": "2026-06-10"})
            )
        assert result["action"] == "get_stats"
        assert result["date"] == "2026-06-10"

    @pytest.mark.parametrize(
        ("action", "api_method", "result_key"),
        [
            ("get_stats", "get_stats", "stats"),
            ("get_heart_rates", "get_heart_rates", "heart_rates"),
            ("get_sleep_data", "get_sleep_data", "sleep"),
            ("get_stress_data", "get_stress_data", "stress"),
            ("get_hrv_data", "get_hrv_data", "hrv"),
            ("get_spo2_data", "get_spo2_data", "spo2"),
            ("get_body_composition", "get_body_composition", "body_composition"),
            ("get_training_readiness", "get_training_readiness", "training_readiness"),
            ("get_training_status", "get_training_status", "training_status"),
            ("get_steps", "get_steps_data", "steps"),
        ],
    )
    def test_daily_reads_call_their_api_for_the_date(
        self, action: str, api_method: str, result_key: str
    ) -> None:
        garmin = MagicMock()
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=garmin),
            patch("src.agent.tools.garmin.safe_api_call", return_value={"v": 1}) as call,
        ):
            result = json.loads(garmin_connect.invoke({"action": action, "date_str": "2026-06-10"}))
        call.assert_called_once_with(garmin, api_method, "2026-06-10")
        assert result == {"action": action, "date": "2026-06-10", result_key: {"v": 1}}

    def test_course_details_requires_id(self) -> None:
        with patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()):
            result = json.loads(garmin_connect.invoke({"action": "get_course_details"}))
        assert "course_id is required" in result["error"]

    def test_get_activities_applies_limit(self) -> None:
        activities = [{"activityId": i} for i in range(30)]
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", return_value=activities),
        ):
            result = json.loads(garmin_connect.invoke({"action": "get_activities", "limit": 5}))
        assert result["count"] == 5

    def test_api_error_is_contained(self) -> None:
        """Errors surface as JSON error envelopes, never as raised exceptions."""
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch(
                "src.agent.tools.garmin.safe_api_call",
                side_effect=Exception("Garmin session has expired."),
            ),
        ):
            result = json.loads(garmin_connect.invoke({"action": "get_stats"}))
        assert "expired" in result["error"]


class TestSafeApiCall:
    def _garmin_raising(self, message: str) -> MagicMock:
        garmin = MagicMock()
        garmin.get_stats.side_effect = Exception(message)
        return garmin

    def test_expired_session_mapped(self) -> None:
        with pytest.raises(Exception, match=r"expired\. Please reconnect"):
            safe_api_call(self._garmin_raising("401 unauthorized"), "get_stats")

    def test_rate_limit_mapped(self) -> None:
        with pytest.raises(Exception, match="rate limited"):
            safe_api_call(self._garmin_raising("429 too many requests"), "get_stats")

    def test_forbidden_mapped(self) -> None:
        with pytest.raises(Exception, match="access denied"):
            safe_api_call(self._garmin_raising("403 forbidden"), "get_stats")

    def test_other_errors_re_raise(self) -> None:
        with pytest.raises(Exception, match="weird failure"):
            safe_api_call(self._garmin_raising("weird failure"), "get_stats")

    def test_success_persists_refreshed_tokens(self) -> None:
        garmin = MagicMock()
        garmin.get_stats.return_value = {"ok": True}
        with patch("src.agent.tools.garmin._persist_refreshed_tokens") as mock_persist:
            result = safe_api_call(garmin, "get_stats")
        assert result == {"ok": True}
        mock_persist.assert_called_once_with(garmin)


class TestConcurrentReadsSaveRefreshedTokens:
    """Dec 9 2026: Garmin sessions died every 2-3 days for both users. The
    readiness snapshot and the morning summary - all the scheduled jobs run -
    fetch their sections in a thread pool, and each section copied the pool
    thread's empty context instead of the caller's, so a token refresh during
    them was never saved (no user id): the stored refresh token went stale."""

    def test_a_snapshot_section_saves_refreshed_tokens_for_the_user(self) -> None:
        from contextvars import copy_context

        from src.agent.tools.context import set_conversation_context

        garmin = MagicMock()
        garmin.get_activities_by_date.return_value = []

        def run() -> None:
            set_conversation_context("conv-1", "user-1")
            with (
                patch("src.agent.tools.garmin.get_garmin_client", return_value=garmin),
                patch("src.agent.tools.garmin.persist_tokens_if_changed") as persist,
            ):
                garmin_connect.invoke(
                    {"action": "get_readiness_snapshot", "date_str": "2026-12-09"}
                )
            users = {c.args[0] for c in persist.call_args_list}
            assert users == {"user-1"}
            assert persist.call_count == 6  # every section, none skipped for a missing user

        copy_context().run(run)


class TestStripBulkyFields:
    def test_long_lists_are_summarized(self) -> None:
        data = {"waypoints": list(range(500)), "name": "Run"}
        stripped = strip_bulky_fields(data, max_list_items=20)
        assert stripped["name"] == "Run"
        assert "500 items omitted" in stripped["waypoints"]

    def test_short_lists_pass_through(self) -> None:
        data = {"splits": [1, 2, 3]}
        assert strip_bulky_fields(data)["splits"] == [1, 2, 3]

    def test_nested_structures(self) -> None:
        data = {"summary": {"laps": [{"metrics": list(range(100))}]}}
        stripped = strip_bulky_fields(data, max_list_items=10)
        assert "100 items omitted" in stripped["summary"]["laps"][0]["metrics"]


class TestBulkyFieldStripping:
    """Garmin payloads carry per-minute series that blew a briefing run
    to ~150k input tokens - stripping keeps summaries only."""

    def test_time_series_keys_dropped_summaries_kept(self) -> None:
        from src.agent.tools.garmin import strip_bulky_fields

        sleep_payload = {
            "dailySleepDTO": {
                "sleepTimeSeconds": 27360,
                "deepSleepSeconds": 5460,
                "remSleepSeconds": 6840,
                "sleepScores": {"overall": {"value": 82}},
            },
            "sleepMovement": [{"startGMT": i, "activityLevel": 1.2} for i in range(480)],
            "sleepHeartRate": [{"value": 52, "startGMT": i} for i in range(456)],
            "hrvData": [{"value": 55}] * 3,
            "avgOvernightHrv": 55,
        }

        slimmed = strip_bulky_fields(sleep_payload)
        assert slimmed["dailySleepDTO"]["sleepScores"]["overall"]["value"] == 82
        assert slimmed["avgOvernightHrv"] == 55
        assert "sleepMovement" not in slimmed
        assert "sleepHeartRate" not in slimmed
        # Short lists survive
        assert slimmed["hrvData"] == [{"value": 55}] * 3

    def test_unknown_long_lists_collapse_to_note(self) -> None:
        from src.agent.tools.garmin import strip_bulky_fields

        payload = {"someNewSeries": [{"t": i} for i in range(300)], "avg": 7}
        slimmed = strip_bulky_fields(payload)
        assert slimmed["avg"] == 7
        assert isinstance(slimmed["someNewSeries"], str)
        assert "300 items omitted" in slimmed["someNewSeries"]

    def test_payload_size_reduction_is_drastic(self) -> None:
        import json

        from src.agent.tools.garmin import strip_bulky_fields

        payload = {
            "dailySleepDTO": {"sleepTimeSeconds": 27360},
            "sleepMovement": [
                {"startGMT": f"2026-06-12T0{i % 10}:00", "level": 1.5} for i in range(500)
            ],
            "stressValuesArray": [[1718000000 + i, 25] for i in range(480)],
        }
        before = len(json.dumps(payload))
        after = len(json.dumps(strip_bulky_fields(payload)))
        assert after < before / 10


class TestActivityBreakdowns:
    """get_activity_details attaches per-set / HR-zone / per-lap data that
    live in dedicated endpoints (get_activity returns only the summary)."""

    @staticmethod
    def _dispatch(mapping: dict) -> object:
        """Build a safe_api_call side_effect dispatching on method name.

        A mapped Exception is raised; an unmapped method returns {}.
        """

        def fake(garmin: object, method: str, *args: object, **kwargs: object) -> object:
            val = mapping.get(method, {})
            if isinstance(val, Exception):
                raise val
            return val

        return fake

    def _invoke(self, mapping: dict) -> dict:
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=MagicMock()),
            patch("src.agent.tools.garmin.safe_api_call", side_effect=self._dispatch(mapping)),
        ):
            return json.loads(
                garmin_connect.invoke({"action": "get_activity_details", "activity_id": "a1"})
            )

    def test_strength_exercise_sets_slimmed(self) -> None:
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {"duration": 138.5}},
                "get_activity_exercise_sets": {
                    "exerciseSets": [
                        {
                            "setType": "ACTIVE",
                            "exercises": [{"category": "DEADLIFT", "probability": 100.0}],
                            "repetitionCount": 28,
                            "weight": 24000.0,
                            "duration": 54.606,
                            "messageIndex": 0,
                        },
                        {"setType": "REST", "exercises": [], "duration": 181.6},
                        {
                            "setType": "ACTIVE",
                            "exercises": [{"category": "PUSH_UP"}],
                            "repetitionCount": 23,
                            "weight": None,
                            "duration": 46.8,
                        },
                    ]
                },
            }
        )
        sets = out["exercise_sets"]
        assert [s.get("reps") for s in sets if s["setType"] == "ACTIVE"] == [28, 23]
        # noise fields (messageIndex, probability, startTime) are dropped;
        # weight is converted from grams to kg (24000 g -> 24.0 kg)
        assert sets[0] == {
            "setType": "ACTIVE",
            "category": "DEADLIFT",
            "reps": 28,
            "weight_kg": 24.0,
            "duration_s": 54.6,
        }

    def test_hr_zones_converted_to_minutes(self) -> None:
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {"averagePower": 115}},
                "get_activity_hr_in_timezones": [
                    {"zoneNumber": 1, "secsInZone": 426.0, "zoneLowBoundary": 96},
                    {"zoneNumber": 2, "secsInZone": 4512.0, "zoneLowBoundary": 115},
                ],
            }
        )
        assert out["hr_zones"] == [
            {"zone": 1, "minutes": 7.1, "low_bpm": 96},
            {"zone": 2, "minutes": 75.2, "low_bpm": 115},
        ]
        assert "exercise_sets" not in out  # no sets for a ride

    def test_multi_lap_splits_exposed(self) -> None:
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {}},
                "get_activity_splits": {
                    "lapDTOs": [
                        {"distance": 5000, "duration": 600, "averageHR": 140, "averagePower": 200},
                        {"distance": 5000, "duration": 620, "averageHR": 150, "averagePower": 210},
                    ]
                },
            }
        )
        assert len(out["laps"]) == 2
        assert out["laps"][0]["lap"] == 1
        assert out["laps"][0]["distance_km"] == 5.0
        assert out["laps"][1]["avg_power"] == 210

    def test_single_lap_omitted(self) -> None:
        """One lap == the whole activity, already in the summary - skip it."""
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {}},
                "get_activity_splits": {"lapDTOs": [{"distance": 32000, "duration": 5400}]},
            }
        )
        assert "laps" not in out

    def test_laps_capped_with_note(self) -> None:
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {}},
                "get_activity_splits": {
                    "lapDTOs": [{"distance": 1000, "duration": 200} for _ in range(45)]
                },
            }
        )
        assert len(out["laps"]) == 40
        assert "first 40 of 45" in out["laps_note"]

    def test_breakdown_endpoint_errors_are_swallowed(self) -> None:
        """A failing breakdown endpoint must not fail the details call."""
        out = self._invoke(
            {
                "get_activity": {"summaryDTO": {"duration": 100}},
                "get_activity_exercise_sets": Exception("500 server error"),
                "get_activity_hr_in_timezones": Exception("403 forbidden"),
            }
        )
        assert out["action"] == "get_activity_details"
        assert "exercise_sets" not in out
        assert "hr_zones" not in out
