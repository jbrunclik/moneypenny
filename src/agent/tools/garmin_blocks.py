"""garmin_connect get_activity_blocks: an activity's workout blocks from its 1 s stream.

A ride the watch recorded as one lap carries no blocks in Garmin (every indoor
ride since Oct 25 2026: Rouvy's own uploads, one lap per block, were turned off
as duplicates). The activity-details endpoint still returns the whole ride at
one row per second (probed Dec 21 2026: 6,314 rows for 105 min, power from the
trainer, HR from the strap), so the blocks are found here - power steps and
pauses - and summed up server-side. Handing the model hundreds of rows instead
gets the arithmetic wrong (NP, decoupling) and resends them every later round.

Checked on three Oct 2026 rides that Rouvy also uploaded with a lap per block:
the main blocks matched Rouvy's laps to the second, the watch's power ~2% lower.
"""

import heapq
import itertools
import math
import statistics
from dataclasses import dataclass
from typing import NotRequired, TypedDict

from src.agent.tools.garmin_trends import GarminJson

# Garmin thins the stream past this many rows; 25k is ~7 h at one row a second
DETAILS_MAX_POINTS = 25_000
# A longer gap between rows is a pause (riding stopped); shorter ones are filled
PAUSE_MIN_SECONDS = 5
# A block is a power level held at least this long ...
BLOCK_MIN_SECONDS = 60
# ... that differs from its neighbours by at least this much
BLOCK_MIN_STEP_W = 12.0
# Median window that keeps route wobble and short spikes from making blocks
SMOOTH_SECONDS = 31
BLOCKS_MAX = 40
# The splitter stops at this many ranges, so a long, variable ride stays quick
SPLIT_RANGES_MAX = 4 * BLOCKS_MAX
PAUSES_MAX = 20
PROFILE_MAX_POINTS = 150
# Rows later than this after the start are dropped (a watch left paused for days)
ELAPSED_MAX_SECONDS = 24 * 3600
NP_WINDOW_SECONDS = 30
# Pw:HR decoupling only means something over a long steady effort
DECOUPLING_MIN_SECONDS = 900
SEGMENTS_MAX = 50

_SEGMENT_FORMAT = (
    "segments are comma-separated start-end windows on the activity clock (h:mm:ss or "
    'm:ss from the start, pauses included), e.g. "10:00-30:00, 0:35:00-0:55:00"'
)

Range = tuple[int, int]
# One row of the details stream: the timestamp (ms) first, then the columns
Row = tuple[float, list[object]]


class Block(TypedDict):
    n: NotRequired[int]
    start: str
    end: str
    duration: str
    avg_w: NotRequired[int]
    np_w: NotRequired[int]
    avg_hr: NotRequired[int]
    max_hr: NotRequired[int]
    cadence: NotRequired[int]
    decoupling_pct: NotRequired[float]


class Profile(TypedDict):
    minutes_per_point: int
    power_w: NotRequired[list[int | None]]
    hr_bpm: list[int | None]


class Pause(TypedDict):
    at: str
    duration: str


class BlocksResult(TypedDict):
    clock: str
    elapsed: str
    moving: str
    source: str
    pauses: list[Pause]
    blocks: list[Block]
    profile: Profile
    pauses_note: NotRequired[str]
    note: NotRequired[str]


@dataclass
class Stream:
    """An activity resampled to one slot per elapsed second (None = no reading)."""

    power: list[float | None]
    hr: list[float | None]
    cadence: list[float | None]
    moving: list[bool]
    has_power: bool
    pauses: list[Range]  # (start second, length in seconds)


def clock(seconds: int) -> str:
    hours, rest = divmod(seconds, 3600)
    return f"{hours}:{rest // 60:02d}:{rest % 60:02d}"


def _duration(seconds: int) -> str:
    return clock(seconds) if seconds >= 3600 else f"{seconds // 60}:{seconds % 60:02d}"


def _number(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) else None


def _rows(details: GarminJson, ts_index: int) -> list[Row]:
    rows: list[Row] = []
    for row in details.get("activityDetailMetrics") or []:
        metrics = row.get("metrics") if isinstance(row, dict) else None
        if isinstance(metrics, list) and len(metrics) > ts_index:
            stamp = _number(metrics[ts_index])
            if stamp is not None:
                rows.append((stamp, metrics))
    rows.sort(key=lambda r: r[0])
    return rows


def parse_stream(details: GarminJson) -> Stream | None:
    """The details payload as per-second columns, or None when it has no samples."""
    index = {
        d.get("key"): d.get("metricsIndex")
        for d in details.get("metricDescriptors") or []
        if isinstance(d, dict)
    }
    ts_index = index.get("directTimestamp")
    if not isinstance(ts_index, int):
        return None
    rows = _rows(details, ts_index)
    if not rows:
        return None
    start = rows[0][0]
    offsets = [round((stamp - start) / 1000) for stamp, _ in rows]
    rows = [row for row, s in zip(rows, offsets, strict=True) if s < ELAPSED_MAX_SECONDS]
    seconds = [s for s in offsets if s < ELAPSED_MAX_SECONDS]
    # Each row covers the seconds up to the next one, unless that gap is a pause
    spans = [
        (nxt - s if nxt - s <= PAUSE_MIN_SECONDS else 1)
        for s, nxt in zip(seconds, [*seconds[1:], seconds[-1] + 1], strict=True)
    ]
    total = seconds[-1] + 1

    def column(key: str) -> list[float | None]:
        out: list[float | None] = [None] * total
        col = index.get(key)
        if not isinstance(col, int):
            return out
        for second, span, (_, metrics) in zip(seconds, spans, rows, strict=True):
            value = _number(metrics[col]) if len(metrics) > col else None
            out[second : second + span] = [value] * span
        return out

    moving = [False] * total
    for second, span in zip(seconds, spans, strict=True):
        moving[second : second + span] = [True] * span
    pauses = [
        (s + 1, nxt - s - 1)
        for s, nxt in itertools.pairwise(seconds)
        if nxt - s > PAUSE_MIN_SECONDS
    ]
    power = column("directPower")
    return Stream(
        power=power,
        hr=column("directHeartRate"),
        cadence=column("directBikeCadence"),
        moving=moving,
        has_power=any(p for p in power),
        pauses=pauses,
    )


def _moving_parts(stream: Stream) -> list[Range]:
    parts, start = [], None
    for second, moving in enumerate([*stream.moving, False]):
        if moving and start is None:
            start = second
        elif not moving and start is not None:
            parts.append((start, second))
            start = None
    return parts


def _smooth(values: list[float]) -> list[float]:
    half = SMOOTH_SECONDS // 2
    return [statistics.median(values[max(0, i - half) : i + half + 1]) for i in range(len(values))]


def _best_cut(xs: list[float], a: int, b: int) -> int | None:
    """Where the two sides' means differ most, if by at least a step."""
    n = b - a
    if n < 2 * BLOCK_MIN_SECONDS:
        return None
    prefix = [0.0]
    for x in xs[a:b]:
        prefix.append(prefix[-1] + x)
    total = prefix[-1]
    best_gain, best_k = 0.0, 0
    for k in range(BLOCK_MIN_SECONDS, n - BLOCK_MIN_SECONDS + 1):
        diff = prefix[k] / k - (total - prefix[k]) / (n - k)
        gain = k * (n - k) / n * diff * diff
        if gain > best_gain:
            best_gain, best_k = gain, k
    if not best_k or abs(_mean(xs[a : a + best_k]) - _mean(xs[a + best_k : b])) < BLOCK_MIN_STEP_W:
        return None
    return a + best_k


def _split(xs: list[float]) -> list[Range]:
    """Binary segmentation, longest range first, until SPLIT_RANGES_MAX ranges."""
    pending: list[tuple[int, int, int]] = [(-len(xs), 0, len(xs))]
    done: list[Range] = []
    while pending and len(done) + len(pending) < SPLIT_RANGES_MAX:
        _, a, b = heapq.heappop(pending)
        cut = _best_cut(xs, a, b)
        if cut is None:
            done.append((a, b))
            continue
        heapq.heappush(pending, (a - cut, a, cut))
        heapq.heappush(pending, (cut - b, cut, b))
    return sorted(done + [(a, b) for _, a, b in pending])


def _mean(values: list[float]) -> float:
    return statistics.fmean(values) if values else 0.0


def _merge(xs: list[float], ranges: list[Range]) -> list[Range]:
    """Join neighbours whose levels ended up closer than a step."""
    merged = list(ranges)
    i = 0
    while i < len(merged) - 1:
        (a, b), (c, d) = merged[i], merged[i + 1]
        if abs(_mean(xs[a:b]) - _mean(xs[c:d])) < BLOCK_MIN_STEP_W:
            merged[i : i + 2] = [(a, d)]
            i = max(i - 1, 0)
        else:
            i += 1
    return merged


def find_blocks(stream: Stream) -> list[Range]:
    """Elapsed-second ranges of the blocks: moving parts, cut at power steps."""
    blocks: list[Range] = []
    for a, b in _moving_parts(stream):
        if not stream.has_power:
            blocks.append((a, b))
            continue
        xs = _smooth([p or 0.0 for p in stream.power[a:b]])
        blocks.extend((a + x, a + y) for x, y in _merge(xs, _split(xs)))
    return blocks


def _normalized_power(stream: Stream, a: int, b: int) -> int | None:
    rolling: list[float] = []
    for start, end in _moving_parts(stream):
        lo, hi = max(start, a), min(end, b)
        values = [p or 0.0 for p in stream.power[lo:hi]]
        window = sum(values[:NP_WINDOW_SECONDS])  # cut: the first rolling window
        for i in range(NP_WINDOW_SECONDS, len(values) + 1):
            if i > NP_WINDOW_SECONDS:
                window += values[i - 1] - values[i - 1 - NP_WINDOW_SECONDS]
            rolling.append(window / NP_WINDOW_SECONDS)
    if not rolling:
        return None
    fourth_power_mean: float = statistics.fmean(r**4 for r in rolling)
    return round(math.sqrt(math.sqrt(fourth_power_mean)))


def _decoupling(stream: Stream, seconds: list[int]) -> float | None:
    """Pw:HR drop from the first half of the block to the second, in percent."""
    half = len(seconds) // 2

    def ratio(part: list[int]) -> float | None:
        pairs = [(stream.power[t] or 0.0, stream.hr[t]) for t in part if stream.hr[t]]
        heart = _mean([h for _, h in pairs if h])
        return _mean([p for p, _ in pairs]) / heart if heart else None

    first, second = ratio(seconds[:half]), ratio(seconds[half:])
    if not first or second is None:
        return None
    return round((first - second) / first * 100, 1)


def block_stats(stream: Stream, a: int, b: int) -> Block | None:
    seconds = [t for t in range(a, b) if stream.moving[t]]
    if not seconds:
        return None
    block: Block = {
        "start": clock(a),
        "end": clock(b),
        "duration": _duration(len(seconds)),
    }
    if stream.has_power:
        block["avg_w"] = round(_mean([stream.power[t] or 0.0 for t in seconds]))
        if (np_w := _normalized_power(stream, a, b)) is not None:
            block["np_w"] = np_w
    heart = [h for t in seconds if (h := stream.hr[t])]
    if heart:
        block["avg_hr"] = round(_mean(heart))
        block["max_hr"] = round(max(heart))
    cadence = [c for t in seconds if (c := stream.cadence[t])]
    if cadence:
        block["cadence"] = round(_mean(cadence))
    long_steady = stream.has_power and heart and len(seconds) >= DECOUPLING_MIN_SECONDS
    if long_steady and (drift := _decoupling(stream, seconds)) is not None:
        block["decoupling_pct"] = drift
    return block


def _profile(stream: Stream) -> Profile:
    """One average per point of whole elapsed minutes; None for a point spent paused."""
    minutes = math.ceil(len(stream.moving) / 60)
    step = max(1, math.ceil(minutes / PROFILE_MAX_POINTS)) * 60

    def per_point(values: list[float | None]) -> list[int | None]:
        out: list[int | None] = []
        for start in range(0, len(values), step):
            moving = [
                v for t, v in enumerate(values[start : start + step], start) if stream.moving[t]
            ]
            readings = [v for v in moving if v is not None]
            out.append(round(_mean(readings)) if readings else None)
        return out

    profile: Profile = {"minutes_per_point": step // 60, "hr_bpm": per_point(stream.hr)}
    if stream.has_power:
        profile["power_w"] = per_point(stream.power)
    return profile


def _seconds(text: str) -> int | None:
    parts = text.strip().split(":")
    if len(parts) not in (2, 3) or not all(p.isdigit() for p in parts):
        return None
    total = 0
    for part in parts:
        total = total * 60 + int(part)
    return total


def parse_segments(text: str, total_seconds: int) -> list[Range] | str:
    """Windows from "m:ss-m:ss, ..." on the elapsed clock, or a message saying what's wrong."""
    windows: list[Range] = []
    for part in (p.strip() for p in text.split(",")):
        if not part:
            continue
        bounds = part.split("-")
        start, end = (
            (_seconds(bounds[0]), _seconds(bounds[1])) if len(bounds) == 2 else (None, None)
        )
        if start is None or end is None or end <= start:
            return f"Can't read segment {part!r}: {_SEGMENT_FORMAT}"
        if end > total_seconds:
            return f"Segment {part!r} ends after the activity ({clock(total_seconds)}); {_SEGMENT_FORMAT}"
        windows.append((start, end))
    if not windows or len(windows) > SEGMENTS_MAX:
        return f"Give 1 to {SEGMENTS_MAX} segments: {_SEGMENT_FORMAT}"
    return windows


def _auto_note(stream: Stream, count: int) -> str:
    if not stream.has_power:
        return (
            "This activity has no power data, so blocks split only at pauses. For exact "
            f"windows pass {_SEGMENT_FORMAT}."
        )
    note = (
        f"Blocks are where power steps by {BLOCK_MIN_STEP_W:.0f} W or more for at least "
        f"{BLOCK_MIN_SECONDS} s, and pauses. To compare with the planned steps instead, call "
        f"again with segments: {_SEGMENT_FORMAT}."
    )
    if count > BLOCKS_MAX:
        note = f"Showing the first {BLOCKS_MAX} of {count} blocks (a variable ride). " + note
    return note


def blocks_payload(details: GarminJson, segments: str | None) -> BlocksResult | str:
    """The blocks result for a details payload, or a message when it can't be built."""
    stream = parse_stream(details)
    if stream is None:
        return "Garmin has no second-by-second data for this activity"
    total = len(stream.moving)
    if segments and segments.strip():
        windows = parse_segments(segments, total)
        if isinstance(windows, str):
            return windows
        source = "your segments"
    else:
        windows = find_blocks(stream)
        source = "detected from power steps and pauses" if stream.has_power else "split at pauses"
    # cut: _auto_note (more segments than SEGMENTS_MAX are refused)
    blocks = [s for a, b in windows[:BLOCKS_MAX] if (s := block_stats(stream, a, b))]
    payload: BlocksResult = {
        "clock": "h:mm:ss from the start, pauses included; durations count riding time only",
        "elapsed": clock(total),
        "moving": clock(sum(stream.moving)),
        "source": source,
        "pauses": [
            {"at": clock(a), "duration": _duration(n)}
            # cut: pauses_note
            for a, n in stream.pauses[:PAUSES_MAX]
        ],
        "blocks": [{"n": i, **block} for i, block in enumerate(blocks, start=1)],
        "profile": _profile(stream),
    }
    if len(stream.pauses) > PAUSES_MAX:
        payload["pauses_note"] = f"Showing the first {PAUSES_MAX} of {len(stream.pauses)} pauses"
    if source != "your segments":
        payload["note"] = _auto_note(stream, len(windows))
    return payload
