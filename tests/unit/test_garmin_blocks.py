"""get_activity_blocks: workout blocks and their numbers from an activity's 1 s stream.

The details payload has the shape Garmin's activity-details endpoint returned
for indoor rides recorded on a watch (probed Dec 21 2026): `metricDescriptors`
naming each column and one `activityDetailMetrics` row per second, with
made-up numbers here.
"""

import json
import time
from typing import Any
from unittest.mock import MagicMock, patch

from src.agent.tools.garmin import garmin_connect
from src.agent.tools.garmin_blocks import (
    BLOCKS_MAX,
    ELAPSED_MAX_SECONDS,
    PAUSES_MAX,
    PROFILE_MAX_POINTS,
    blocks_payload,
    clock,
    parse_segments,
)

_START_MS = 1_797_753_028_000.0
_KEYS = ["directTimestamp", "directPower", "directHeartRate", "directBikeCadence", "sumDuration"]


def _details(
    power: list[float],
    hr: list[float] | None = None,
    pauses: dict[int, int] | None = None,
    with_power: bool = True,
) -> dict[str, Any]:
    """A details payload: one row per riding second; pauses = {sample index: seconds}."""
    heart = hr or [130.0] * len(power)
    keys = _KEYS if with_power else [k for k in _KEYS if k != "directPower"]
    descriptors = [{"metricsIndex": i, "key": k} for i, k in enumerate(keys)]
    rows, clock = [], 0
    for i, watts in enumerate(power):
        clock += (pauses or {}).get(i, 0)
        values = {
            "directTimestamp": _START_MS + clock * 1000,
            "directPower": watts,
            "directHeartRate": heart[i],
            "directBikeCadence": 90.0,
            "sumDuration": float(i),
        }
        rows.append({"metrics": [values[k] for k in keys]})
        clock += 1
    return {"metricDescriptors": descriptors, "activityDetailMetrics": rows}


def _intervals() -> list[float]:
    """10 min warm-up at 100 W, 2 x (5 min at 200 W, 3 min at 90 W), 5 min at 60 W."""
    return [100.0] * 600 + ([200.0] * 300 + [90.0] * 180) * 2 + [60.0] * 300


class TestBlockDetection:
    def test_power_steps_become_blocks(self) -> None:
        result = blocks_payload(_details(_intervals()), None)
        assert isinstance(result, dict)
        found = [(b["start"], b["duration"], b["avg_w"]) for b in result["blocks"]]
        assert found == [
            ("0:00:00", "10:00", 100),
            ("0:10:00", "5:00", 200),
            ("0:15:00", "3:00", 90),
            ("0:18:00", "5:00", 200),
            ("0:23:00", "3:00", 90),
            ("0:26:00", "5:00", 60),
        ]

    def test_noise_within_a_block_does_not_split_it(self) -> None:
        # +-8 W wobble every 20 s (a simulated route) stays one block
        wobble = [150.0 + (8 if (i // 20) % 2 else -8) for i in range(1200)]
        result = blocks_payload(_details(wobble), None)
        assert isinstance(result, dict)
        assert len(result["blocks"]) == 1
        assert result["blocks"][0]["avg_w"] == 150

    def test_short_spike_is_not_a_block(self) -> None:
        power = [150.0] * 600 + [400.0] * 15 + [150.0] * 600
        result = blocks_payload(_details(power), None)
        assert isinstance(result, dict)
        assert len(result["blocks"]) == 1

    def test_pause_ends_a_block_and_is_listed_on_the_elapsed_clock(self) -> None:
        # 20 min, a 10 min pause, 20 min, all at the same power
        result = blocks_payload(_details([150.0] * 2400, pauses={1200: 600}), None)
        assert isinstance(result, dict)
        assert [(b["start"], b["end"]) for b in result["blocks"]] == [
            ("0:00:00", "0:20:00"),
            ("0:30:00", "0:50:00"),
        ]
        assert result["pauses"] == [{"at": "0:20:00", "duration": "10:00"}]
        assert result["elapsed"] == "0:50:00"
        assert result["moving"] == "0:40:00"

    def test_without_power_blocks_split_only_at_pauses(self) -> None:
        details = _details([0.0] * 1200, pauses={600: 120}, with_power=False)
        result = blocks_payload(details, None)
        assert isinstance(result, dict)
        assert len(result["blocks"]) == 2
        assert "avg_w" not in result["blocks"][0]
        assert result["blocks"][0]["avg_hr"] == 130
        assert "no power" in result["note"]


class TestBlockNumbers:
    def test_steady_block_numbers(self) -> None:
        hr = [120.0] * 600 + [150.0] * 600
        block = blocks_payload(_details([100.0] * 600 + [200.0] * 600, hr), None)
        assert isinstance(block, dict)
        hard = block["blocks"][1]
        assert hard["avg_w"] == 200
        assert hard["np_w"] == 200
        assert hard["avg_hr"] == 150
        assert hard["max_hr"] == 150
        assert hard["cadence"] == 90

    def test_np_weights_surges_above_average(self) -> None:
        # 30 s at 300 W / 30 s at 100 W: average 200, NP well above it
        power = ([300.0] * 30 + [100.0] * 30) * 20
        result = blocks_payload(_details(power), "0:00-20:00")
        assert isinstance(result, dict)
        block = result["blocks"][0]
        assert block["avg_w"] == 200
        assert block["np_w"] > 215

    def test_decoupling_for_long_blocks(self) -> None:
        # same power, HR drifts 140 -> 154: Pw:HR falls by about 5% in the second half
        hr = [140.0] * 600 + [147.0] * 600
        result = blocks_payload(_details([150.0] * 1200, hr), None)
        assert isinstance(result, dict)
        assert result["blocks"][0]["decoupling_pct"] == 4.8

    def test_short_blocks_have_no_decoupling(self) -> None:
        result = blocks_payload(_details(_intervals()), None)
        assert isinstance(result, dict)
        assert "decoupling_pct" not in result["blocks"][1]


class TestSegments:
    def test_explicit_windows_on_the_elapsed_clock(self) -> None:
        result = blocks_payload(_details(_intervals()), "10:00-15:00, 0:18:00-0:23:00")
        assert isinstance(result, dict)
        assert [(b["start"], b["duration"], b["avg_w"]) for b in result["blocks"]] == [
            ("0:10:00", "5:00", 200),
            ("0:18:00", "5:00", 200),
        ]
        assert "segments" in result["source"]

    def test_window_over_a_pause_counts_riding_time_only(self) -> None:
        details = _details([150.0] * 2400, pauses={1200: 600})
        result = blocks_payload(details, "15:00-35:00")
        assert isinstance(result, dict)
        assert result["blocks"][0]["duration"] == "10:00"

    def test_parse_segments(self) -> None:
        assert parse_segments("1:00-2:30,1:00:00-1:20:00", 7200) == [(60, 150), (3600, 4800)]

    def test_bad_segments_explain_the_format(self) -> None:
        for text in ("ten to twenty", "20:00-10:00", "0:00-3:00:00"):
            message = parse_segments(text, 3600)
            assert isinstance(message, str)
            assert "h:mm:ss" in message


class TestProfile:
    def test_one_value_per_elapsed_minute_with_none_while_paused(self) -> None:
        result = blocks_payload(_details([150.0] * 240, pauses={120: 120}), None)
        assert isinstance(result, dict)
        assert result["profile"] == {
            "minutes_per_point": 1,
            "power_w": [150, 150, None, None, 150, 150],
            "hr_bpm": [130, 130, None, None, 130, 130],
        }

    def test_long_activity_profile_widens_its_points(self) -> None:
        # 6 h: 360 minutes become at most PROFILE_MAX_POINTS points
        result = blocks_payload(_details([150.0] * 6 * 3600), None)
        assert isinstance(result, dict)
        profile = result["profile"]
        assert profile["minutes_per_point"] == 3
        assert len(profile["hr_bpm"]) == 120
        assert len(profile["hr_bpm"]) <= PROFILE_MAX_POINTS


class TestBounds:
    def test_many_pauses_are_capped_with_a_count(self) -> None:
        pauses = {i * 70: 30 for i in range(1, 60)}
        result = blocks_payload(_details([150.0] * 60 * 70, pauses=pauses), None)
        assert isinstance(result, dict)
        assert len(result["pauses"]) == PAUSES_MAX
        assert "59 pauses" in result["pauses_note"]

    def test_rows_days_after_the_start_are_dropped(self) -> None:
        # the last row three days after the ride (a watch left paused)
        details = _details([150.0] * 600, pauses={599: 3 * 86400})
        result = blocks_payload(details, None)
        assert isinstance(result, dict)
        assert result["elapsed"] == clock(599)
        assert result["pauses"] == []
        assert ELAPSED_MAX_SECONDS < 3 * 86400

    def test_a_long_variable_ride_stays_quick_and_bounded(self) -> None:
        # 8 h alternating 100 / 250 W every 61 s: worst case for the splitter
        power = [100.0 if (i // 61) % 2 else 250.0 for i in range(8 * 3600)]
        started = time.monotonic()
        result = blocks_payload(_details(power), None)
        assert time.monotonic() - started < 10
        assert isinstance(result, dict)
        assert len(result["blocks"]) <= BLOCKS_MAX
        assert len(json.dumps(result)) < 12_000


class TestEmptyStream:
    def test_no_samples_is_an_error_message(self) -> None:
        assert isinstance(blocks_payload({"metricDescriptors": []}, None), str)


class TestToolAction:
    def _invoke(self, client: MagicMock, **args: Any) -> dict[str, Any]:
        with (
            patch("src.agent.tools.garmin.get_garmin_client", return_value=client),
            patch("src.agent.tools.garmin._persist_refreshed_tokens"),
        ):
            payload: dict[str, Any] = json.loads(
                garmin_connect.invoke({"action": "get_activity_blocks", **args})
            )
            return payload

    def test_fetches_the_full_stream_and_returns_blocks(self) -> None:
        client = MagicMock()
        client.get_activity_details.return_value = _details(_intervals())
        result = self._invoke(client, activity_id="123")
        assert result["action"] == "get_activity_blocks"
        assert len(result["blocks"]) == 6
        args, kwargs = client.get_activity_details.call_args
        assert args == ("123",)
        assert kwargs["maxchart"] >= 20000
        assert kwargs["maxpoly"] == 0

    def test_passes_segments(self) -> None:
        client = MagicMock()
        client.get_activity_details.return_value = _details(_intervals())
        result = self._invoke(client, activity_id="123", segments="10:00-15:00")
        assert len(result["blocks"]) == 1

    def test_requires_activity_id(self) -> None:
        result = self._invoke(MagicMock())
        assert "activity_id" in result["error"]

    def test_bad_segments_are_a_tool_error(self) -> None:
        client = MagicMock()
        client.get_activity_details.return_value = _details(_intervals())
        result = self._invoke(client, activity_id="123", segments="soon")
        assert "h:mm:ss" in result["error"]

    def test_every_param_has_a_concrete_type(self) -> None:
        for name, schema in garmin_connect.args.items():
            assert "type" in schema or "anyOf" in schema, name

    def test_single_lap_ride_details_point_to_blocks(self) -> None:
        client = MagicMock()
        client.get_activity.return_value = {"summaryDTO": {"normalizedPower": 116.0}}
        client.get_activity_splits.return_value = {"lapDTOs": [{"duration": 6000}]}
        client.get_activity_exercise_sets.return_value = {}
        client.get_activity_hr_in_timezones.return_value = []
        result = self._invoke(client, action="get_activity_details", activity_id="9")
        assert "get_activity_blocks" in result["next_step"]

    def test_multi_lap_or_powerless_details_have_no_pointer(self) -> None:
        client = MagicMock()
        client.get_activity.return_value = {"summaryDTO": {"averageHR": 120}}
        client.get_activity_splits.return_value = {"lapDTOs": [{"duration": 6000}]}
        client.get_activity_exercise_sets.return_value = {}
        client.get_activity_hr_in_timezones.return_value = []
        result = self._invoke(client, action="get_activity_details", activity_id="9")
        assert "next_step" not in result
