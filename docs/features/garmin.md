# Garmin Connect Integration

The assistant can query the user's health, fitness, and training data from Garmin Connect, and edit the user's saved strength workouts. Two LangGraph tools back this: `garmin_connect` (read-only health/activity data) and `garmin_workout` (read/write access to saved workouts).

## Overview

1. **Auth Method**: Email/password login via `garminconnect`/`garth` library (not OAuth)
2. **Password Never Stored**: Only the library's serialized session tokens are persisted (encrypted): a DI access token that lives ~20-26 h and its refresh token. The library refreshes the access token in memory 15 min before it expires (or on a 401) and gets a new refresh token back, so **every refresh must be saved** - `safe_api_call` does it through `persist_tokens_if_changed` for the user in the tool's context (logged as `Garmin refreshed tokens saved`). Until Dec 9 2026 the readiness snapshot and morning summary (all the scheduled jobs run) fetched their sections in pool threads without the user's context, so their refreshes were never saved and sessions died every 2-3 days; `_gather` now copies the caller's context per task The status route (`/auth/garmin/status`) and the planner dashboard's health summary restored sessions without saving a refresh either; since Dec 11 2026 they take the session from `get_client` and call `persist_tokens_if_changed` too. Anything new that restores a Garmin session must do the same - never call `create_client_from_tokens` directly. A refresh is saved with a compare-and-swap (`refresh_user_garmin_token`): it lands only while the stored token is still the one the session was built from, so a refresh in flight cannot undo a disconnect, overwrite a newer login, or overwrite another worker's saved refresh (since Dec 11 2026; a skipped save logs `Garmin refresh not saved: token changed`). Never save a refresh with `update_user_garmin_token`: that is for connect and disconnect only. **Re-measured Dec 16 2026**: no login and no dead session since Dec 10 (`Failed to create Garmin client from tokens` 18 -> 0, `Garmin token invalid` 7 -> 0 against Nov 16 - Dec 9), with Garmin read every day and refreshes saved for both users. `User Garmin connected` is not a login count before Dec 10: it also logged every saved refresh (41 lines, but 6 `POST /auth/garmin/connect` requests) - count the requests. Several `Garmin refreshed tokens saved` in one second are the snapshot's parallel reads refreshing at once (Dec 16: 3 saved, 1 refused by the compare-and-swap); harmless.
3. **MFA Support**: If the account has MFA enabled, a two-step flow is used (connect → mfa)
4. **Tool Availability**: Both `garmin_connect` and `garmin_workout` are bound whenever the `garminconnect` package is installed (`is_garmin_available()`); for a user without a working connection they return the shared not-connected / disconnected result (see [Integrations](integrations.md#not-connected-results))
5. **Session Cache**: Building a client costs two extra Garmin round trips, so [garmin_session.py](../../src/services/garmin_session.py) caches it per user for `GARMIN_SESSION_TTL_SECONDS` (default 900), keyed by a fingerprint of the stored token so a reconnect invalidates every worker's copy
6. **Token Refresh**: Tokens are automatically re-serialized after API calls in case garth refreshed them
7. **Request Timeout (S5)**: `garminconnect` takes no timeout argument, so every client is built through `_new_garmin` in [garmin_auth.py](../../src/auth/garmin_auth.py), which wraps the adapters of the client's two requests sessions (`cs` for SSO / token refresh, `_api_session` for API calls) so each request is sent with `GARMIN_API_TIMEOUT_SECONDS`. The timeout *replaces* the library's own fixed 10-30 s per call (otherwise the setting would do nothing); pools and retries stay the library's. A curl_cffi session gets it as its default. If an upgrade renames a session, a warning is logged and that session keeps the library's timeouts

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/auth/garmin/connect` | POST | Authenticate with email/password; returns `mfa_required=True` if MFA is needed |
| `/auth/garmin/mfa` | POST | Complete MFA login with verification code (OTP from email or authenticator) |
| `/auth/garmin/disconnect` | POST | Remove stored tokens |
| `/auth/garmin/status` | GET | Report connection status (connected, connected_at, needs_reconnect) |

## Garmin Connect Tool Actions

The `garmin_connect` tool is read-only and exposes the following actions:

| Action | Parameters | Description |
|--------|------------|-------------|
| `get_readiness_snapshot` | `date_str`, `limit` (optional) | **Preferred** composite: training readiness, sleep, HRV, daily stats, training status and recent activities in one call (sections a device lacks come back as `{"error": ...}`) |
| `get_morning_summary` | `date_str` (optional) | The same fetch cut to the morning numbers ([garmin_morning.py](../../src/agent/tools/garmin_morning.py)): Body Battery at wake, resting HR (+7-day average), sleep duration/score/quality/stages, HRV, training readiness and status, the last 3 activities; failed sections listed under `errors`. ~1k characters instead of the snapshot's tens of thousands (39k on Nov 11 2026, which pushed the Daily Briefing past its cost limit). Used by the Daily Briefing; sports coaching keeps `get_readiness_snapshot`, which is unchanged |
| `get_stats` | `date_str` (optional) | Daily summary: steps, distance, calories, floors, active minutes |
| `get_heart_rates` | `date_str` (optional) | Resting HR, HR zones, min/max for a day |
| `get_sleep_data` | `date_str` (optional) | Sleep quality, stages (deep/light/REM/awake), duration |
| `get_stress_data` | `date_str` (optional) | Stress levels throughout the day |
| `get_hrv_data` | `date_str` (optional) | Heart rate variability data |
| `get_spo2_data` | `date_str` (optional) | Blood oxygen (SpO2) readings |
| `get_body_composition` | `date_str` (optional) | Weight, body fat %, BMI, muscle mass |
| `get_activities` | `limit`, `activity_type`, `start_date`/`end_date` (all optional) | Activities in a range (default the last 90 days), newest `limit` (default 10); a cut list carries `total_in_range` and an `incomplete` note (Dec 9 2026: the newest 10 were read as every activity); more than 10 come as headline numbers (`id`, name, type, start, duration, distance, HR, load), all of them - past 50 the list had become "[N items omitted]". Garmin filters parent types (`running`) itself; a subtype it refuses (`trail_running`, HTTP 400 "cannot be an activity sub type") is filtered by `typeKey` here |
| `get_trend` | `metric`, optional `start_date`/`end_date` (default the last 7 days, at most 31) | One metric per day over a range in one call (Nov 19 2026, [garmin_trends.py](../../src/agent/tools/garmin_trends.py)): `sleep`, `hrv`, `resting_hr`, `training_readiness`, `body_battery`, `stress`, `steps`, `weight`. One library range call (`get_sleep_daily`, `get_hrv_data_range`, ...) cut to a few numbers per day; an empty range carries a `note` |
| `get_activity_details` | `activity_id` (required) | Detailed data for one activity, incl. `exercise_sets` (per-set reps/`weight_kg`), `hr_zones`, `laps`; a one-lap activity with power carries a `next_step` pointing at `get_activity_blocks` |
| `get_activity_blocks` | `activity_id` (required), `segments` (optional) | The workout blocks of an activity from its 1 s stream ([below](#ride-blocks-dec-21-2026)): per block start/end on the elapsed clock, riding time, average and normalized power, average/max HR, cadence and Pw:HR decoupling (blocks of 15 min or more), plus pauses and a power/HR profile (one point a minute, wider past 150 min). `segments` (`"10:00-30:00, 0:35:00-0:55:00"`) measures exact windows instead |
| `get_training_readiness` | `date_str` (optional) | Training readiness score and contributing factors |
| `get_training_status` | `date_str` (optional) | Training status and load metrics |
| `get_steps` | `date_str` (optional) | Step count and daily goal |
| `get_courses` | `activity_type` (optional) | List saved courses/routes: `{course_id, name, activity_type, distance_km, elevation_gain_m, elevation_loss_m}`. `activity_type` is a substring filter (e.g. `"cycling"`). |
| `get_course_details` | `course_id` (required) | One course's profile: distance, exact elevation gain/loss, min/max elevation, a compact altitude `profile` (~32 samples), and derived `climbs` (start_km / length_km / gain_m / avg & max grade). |

All date parameters default to today. `date_str` format: `YYYY-MM-DD`.

> **Courses (routes).** Saved courses live in Garmin's `course-service`, which
> the `garminconnect` library does not wrap, so the tool calls the raw endpoints
> via `connectapi` (`/course-service/course` and `/course-service/course/{id}`).
> A course's raw `geoPoints` run to thousands of points — `get_course_details`
> downsamples the altitude profile to ~32 samples and never returns the raw
> track. Garmin exposes no climb API (its own "N Climbs" list is computed
> client-side), so `climbs` are **derived** from the profile (sustained-ascent
> detection); the distance and elevation gain/loss totals are Garmin's exact
> values.

> **Weight units:** `get_activity_details` → `exercise_sets` reports weight in **kilograms** (`weight_kg`). The raw Garmin activity endpoint stores weight in grams (e.g. `24000` for 24 kg); [garmin_payloads.py](../../src/agent/tools/garmin_payloads.py) divides by 1000 so the whole agent surface is consistent with `garmin_workout` (see the gotchas below).

### Ride blocks (Dec 21 2026)

Garmin has no blocks for a ride the watch recorded as one lap - every indoor
ride since Oct 25 2026, once Rouvy's own uploads (one lap per block) were turned
off as duplicates. The cycling coach could only see whole-ride averages.
`get_activity_blocks` ([garmin_blocks.py](../../src/agent/tools/garmin_blocks.py))
reads the activity-details endpoint, which returns the whole ride at one row a
second (`maxChartSize` 25,000, ~7 h; probed Dec 21 2026: 6,314 rows for 105 min
with power, HR, cadence, respiration). It finds the blocks and sums them up on
the server, so the model never handles hundreds of rows (it gets NP and
decoupling wrong, and pays for the rows again every round). A 105 min ride comes
back as ~3k characters in ~20 ms of computing.

1. **Resample** to one slot per elapsed second; a gap over 5 s between rows is a pause.
2. **Detect** within each pause-free part: a 31 s median smooths route wobble and
   spikes, then binary segmentation cuts where power steps by 12 W or more for at
   least 60 s, and neighbours closer than 12 W are joined. Without power, blocks
   split only at pauses.
3. **Sum up** each block: NP is the 30 s rolling average to the 4th power over
   riding seconds; decoupling is Pw:HR in the first half against the second.

Bounds, so a long or odd activity cannot blow up the result or the worker: the
splitter stops at 160 ranges (longest first; an 8 h ride changing power every
61 s takes ~0.7 s), at most 40 blocks and 20 pauses are listed (with a note),
the profile widens to at most 150 points (`minutes_per_point`), and rows more
than 24 h after the start are dropped.

Checked on three Oct 2026 rides that both the watch and Rouvy uploaded: the main
blocks matched Rouvy's laps to the second (e.g. 1201 s and 1199 s against 1200 s),
with the watch's power ~2% below Rouvy's. Warm-up ramps come out as several
short steps, which is accurate. The pauses on long rides are the rider getting
off the trainer mid-recovery, so a plan's timeline and the elapsed clock drift
apart by the pause lengths. Eval: `garmin_ride_blocks`.

### Trends (Nov 19 2026)

`get_trend` replaced one single-day call per night: "how did I sleep this week" was
seven `get_sleep_data` calls, each a model round re-sending the conversation. The
row fields and units come from the range endpoints as they answered on Nov 19 2026
(a read-only probe of a real account; durations in seconds, distance in metres,
weight in grams): a week of sleep compacts 4.9k -> 1.1k characters, training
readiness 17.9k -> 0.8k. Training readiness returns several entries per day (the
after-wake-up reset, then post-exercise and daytime updates); the row is the
`AFTER_WAKEUP_RESET` one, else the day's earliest. Weight rows assume the
`dailyWeightSummaries[].latestWeight` shape - the probed account had no weigh-ins
in the week - so check it once someone logs weight. Eval: `garmin_sleep_week_trend`.

Re-measured Dec 5 2026 (Nov 19 - Dec 5, 22 Garmin turns, journal lines grouped
by time): `get_trend` ran in 2 turns (6 calls: hrv, resting_hr, stress, sleep),
with one readiness snapshot beside it. 16 turns made one single-day read; of
the 3 with 3-5, two read different things for one day (readiness, stats,
training status) and one repeated the readiness snapshot 3 times - none read
one metric day by day, the pattern `get_trend` replaced. No `weight` trend yet.

## Garmin Workout Editing (`garmin_workout` tool)

Unlike `garmin_connect`, this tool **writes** back to Garmin. It lets the agent keep the targets shown on the watch accurate before a session and evolve the program over time. Edits are applied in place via `update_workout` (HTTP PUT), so a workout keeps its id and any calendar schedule.

The raw Garmin workout JSON is deeply nested (repeat groups of interval/rest steps). The tool never hands that to the LLM: `slim_workout` projects it to a compact view keyed by `step_id`, and `apply_edits` maps step-id-keyed edit ops back onto the raw tree before PUTting it (both in `tools/garmin_workout_edits.py`).

| Action | Parameters | Description |
|--------|------------|-------------|
| `list` | – | List all saved workouts as `{workout_id, name, sport}` |
| `get` | `workout_id` (required) | Compact editable view: `{name, blocks: [{block_id, sets, steps: [...]}]}`. Each step has a `step_id`. |
| `search_exercises` | `query` (required) | Fuzzy lookup over Garmin's bundled exercise catalog (~1500 exercises); returns `{name, category, exercise}` |
| `update` | `workout_id`, `edits` (required) | Apply edit ops, then return `{applied, warnings, check, workout: <as Garmin stored it>}`. No edit fits: an error, nothing is saved |

`edits` is a **JSON-encoded array string** of ops (each has an `op`, default `"set"`):

```jsonc
[
  {"step_id": 12, "reps": 6, "weight_kg": 26},                 // set numbers on a step
  {"step_id": 13, "rest_s": 120},                              // set rest (rest step id)
  {"step_id": 10, "sets": 5},                                  // set sets (set-block id)
  {"op": "swap", "step_id": 12, "exercise": "Goblet Squat"},   // change the movement
  {"op": "add_exercise", "block_id": 10, "exercise": "Bulgarian Split Squat", "reps": 10, "weight_kg": 12, "rest_s": 75},
  {"op": "add_block", "exercise": "Plank", "sets": 3, "reps": 45, "rest_s": 30},
  {"op": "remove", "step_id": 12}                              // step (drops its rest) or a block id
]
```

### Checking what was stored (Dec 17 2026)

A save can go through and still not hold what was sent. `check_stored()`
([garmin_workout_check.py](../../src/agent/tools/garmin_workout_check.py)) compares the workout sent
with the one read back, by position (ids change on save):

- `stored_as_sent`, `differences`: one line per set, number, rest or block Garmin holds differently.
  `null` when the read-back failed: the save itself is never reported as failed for that.
- `no_rest_after`: where the stored workout goes straight on. A superset, or a forgotten pause: the
  coach knows which. A block with Garmin's `skipLastRestStep` flag counts too (shown as
  `last_rest_skipped`; edit op `{"step_id": <block>, "last_rest_skipped": false}`).

The coach fixes a difference once, then says what stayed wrong, and writes the session card from the
stored workout. It never claims to have checked the watch: what the watch does with a stored workout
can't be read. Eval `chat_strength_rest_not_stored` (Garmin keeps the old rest): 0 of 3 before - the
change was confirmed every time - and 3 of 3 after. Log line: "Garmin workout saved".

### Workout JSON structure

`workoutSegments[0].workoutSteps[]` is a list of `RepeatGroupDTO` set-blocks (a block may hold several exercises — a superset). Each block:
- `numberOfIterations` = number of **sets** (mirror it into the block's `endConditionValue`).
- Child `ExecutableStepDTO`s alternate `stepType=interval` (an exercise: `endCondition=reps`→`endConditionValue`, `weightValue`+`weightUnit`) and `stepType=rest` (`endCondition=time`→`endConditionValue` seconds).
- Carries use `endCondition=lap.button`, not `reps` — reps aren't editable there, only weight.

### Implementation gotchas

- **Weight is in kilograms on the workout endpoint** (`weightValue: 24.0` == 24 kg) — *different* from the activity endpoint, which uses grams. `garmin_workout` writes `weightValue` in kg directly. The `garminconnect.workout` typed builders multiply kg×1000 (grams), which is wrong here, so new steps are built with `weight_kg=None` and their `weightValue` is set in kg afterward.
- **Garmin reassigns every `stepId` on save** (PUT/POST). Ids from a `get` are stale after any `update`. The tool re-fetches inside `update` (ids still valid there), but callers must re-`get` before a *second* edit. The `update` response describes changes as `{op, exercise, changes:[{field, old, new}]}` rather than by stale id.
- **New steps use the typed builders** (`garminconnect.workout.create_strength_set` etc.); after structural ops the tool prunes empty blocks and renumbers `stepOrder` as a clean 1..N pre-order.
- **Exercise names are validated against the bundled catalog** (`garminconnect.exercises`: `find()` fuzzy, `resolve()` exact). A workout step needs `category` = catalog category and `exerciseName` = catalog exercise. Unknown names are rejected with a warning.
- **Garmin has no RPE field** — RPE can't be pushed to the watch. The sports agent keeps RPE in its `kv_store` and translates it into a concrete weight/rep target here.
- **Tool-parameter typing:** the `edits` param is typed `str | None` (a JSON string), *not* `Any`. An `Any`-typed tool param produces a schema with no `type`, which some `langchain_google_genai` versions reject when converting to a Gemini function declaration — and because the tool is bound on every request, that breaks *all* chat. `tests/unit/test_garmin_workout_tool.py::TestToolSchema` guards against this.

## Configuration

```bash
# .env
GARMIN_API_TIMEOUT_SECONDS=15            # Per-request timeout for every Garmin HTTP call, in seconds (default: 15)
GARMIN_SESSION_TTL_SECONDS=900   # How long a cached client session lives (default: 900)
```

No client ID or secret is required — the user authenticates with their own Garmin credentials.

## Key Files

**Backend:**
- [config.py](../../src/config.py) - `GARMIN_API_TIMEOUT_SECONDS`, `GARMIN_SESSION_TTL_SECONDS`
- [garmin_auth.py](../../src/auth/garmin_auth.py) - Authentication helpers (login, MFA, token serialization)
- [tools/garmin.py](../../src/agent/tools/garmin.py) - `garmin_connect` read-only LangGraph tool
- [tools/garmin_payloads.py](../../src/agent/tools/garmin_payloads.py) - payload slimming (bulky series, sets, HR zones, laps)
- [tools/garmin_courses.py](../../src/agent/tools/garmin_courses.py) - course altitude profile and climb detection
- [tools/garmin_workout.py](../../src/agent/tools/garmin_workout.py) - `garmin_workout` read/write workout-editing tool
- [tools/garmin_workout_edits.py](../../src/agent/tools/garmin_workout_edits.py) - the slim workout view and the edit engine
- [tools/garmin_workout_check.py](../../src/agent/tools/garmin_workout_check.py) - the stored workout against the one sent
- [services/garmin_session.py](../../src/services/garmin_session.py) - per-user cached client sessions
- [routes/garmin.py](../../src/api/routes/garmin.py) - Auth endpoints
- [migrations/0028_add_garmin_fields.py](../../migrations/0028_add_garmin_fields.py) - Database schema

**Frontend:**
- [settings/garmin.ts](../../web/src/components/settings/garmin.ts) - Connection UI (email/password form, MFA step)
- [api/integrations.ts](../../web/src/api/integrations.ts) - API methods
- [api.ts](../../web/src/types/api.ts) - Type definitions
- [settings.css](../../web/src/styles/components/settings.css) - Styles

## Testing

- Unit tests: [test_garmin_tool.py](../../tests/unit/test_garmin_tool.py), [test_garmin_workout_tool.py](../../tests/unit/test_garmin_workout_tool.py) (incl. `TestToolSchema`), [test_garmin_auth.py](../../tests/unit/test_garmin_auth.py)
- Integration tests: [test_routes_garmin.py](../../tests/integration/test_routes_garmin.py)

## See Also

- [Integrations](integrations.md) - all integrations and the shared not-connected messaging
- [Rouvy](rouvy.md) - the other sports integration (indoor-cycling workouts)
- [Setup](../setup.md) - connecting Garmin
