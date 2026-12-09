# Open Loops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The background memory review notices a promise the user made about themselves, with a time frame, and files the existing reminder card for it on the reply it notes.

**Architecture:** The review's one model call may return a `remind` operation besides add/patch. A new `src/agent/open_loops.py` validates it into a `ReminderOffer` and files it as a `schedule_item` proposal attached directly to the review's note target, using a card builder factored out of the `schedule` tool so the card, its apply and its expiry are the tool's own. The insert already bumps the sync change log, and `patchProposals` (web/src/core/remote-merge.ts) already renders a card that appears under a reply on screen.

**Tech Stack:** Python 3 / Flask / SQLite (yoyo), pytest; Playwright E2E; the eval harness in `evals/`.

**Spec:** `docs/superpowers/specs/2026-12-09-open-loops-design.md`

## Global Constraints

- Only a commitment the user makes about themselves, with a time frame; at most one per pass.
- Time: 09:00 local (`Config.APP_TIMEZONE`) on the last day the promise allows; a stated hour wins. In the future and within 60 days.
- Text 1-200 characters, screened with `find_injection` (src/utils/threat_patterns.py).
- The card is the `schedule_item` kind with the tool's own summary, details and option label (`"Set it up"`); applied by `apply_schedule` unchanged; it expires like every card.
- No new model call. No new card type or UI. Ordinary chats only (the trigger already limits the review to them).
- Repo is public: synthetic people and data only in tests and eval cases. Logs carry user ids, never emails.
- Conventional Commits; stage explicit paths; `make lint` and the full suite green before the commit (A3).
- The `Any` ratchet: type new code with `object`, not `Any`; tests import no `_private` names from `src`.

## Review Focus

1. **The user already wrote on before the pass finished** - the note target is no longer the chat's latest message: file no card (a card on an older reply would appear after they moved on). Test in Task 2.
2. **The same promise reviewed twice** (two passes over overlapping turns, or the agent already set the reminder in that turn) - no second card. Test in Task 1 (`already_offered`).
3. **A promise with no time, or someone else's** ("Petr will fix the car") - no card. Eval cases in Task 3.
4. **A model that returns `remind` with a bad `at`** (past, unparseable, 90 days out) or two `remind` ops - dropped with a logged reason, the memory ops still applied. Tests in Tasks 1-2.
5. **A card filed while the chat is open on a phone** - it shows without a reload on mobile as on desktop. E2E in Task 3.

---

### Task 1: The reminder offer and its card

**Files:**
- Create: `src/agent/open_loops.py`
- Modify: `src/agent/tools/scheduling.py` (factor the card fields out of `_create`)
- Test: `tests/unit/test_open_loops.py`

**Interfaces:**
- Produces, in `src/agent/tools/scheduling.py`:
  - `reminder_spec(text: str, at: datetime) -> Spec` - the one-off reminder payload (`kind="reminder"`, `text`, `next_run_at`, `when`, `ends="then done"`), as `_one_off` builds it.
  - `card_fields(spec: Spec) -> tuple[str, dict[str, str], list[ProposalOption]]` - summary, details, options exactly as `_create` passes them to `file_proposal`; `_create` uses it too.
- Produces, in `src/agent/open_loops.py`:
  - `@dataclass(frozen=True) class ReminderOffer: text: str; at: datetime` (aware, UTC)
  - `REVIEW_REQUEST_ID = "memory-review"` - the proposals' `request_id`, which is how the regular review counts these cards.
  - `parse_reminder(op: Mapping[str, object], now: datetime) -> ReminderOffer | str` - a `str` is the drop reason (`"bad time"`, `"past"`, `"too far"`, `"no text"`, `"too long"`, `"injection"`). `at` is local wall time (`YYYY-MM-DDTHH:MM`) in `Config.APP_TIMEZONE`.
  - `already_offered(user_id: str, conversation_id: str, text: str) -> bool` - a pending `schedule_item` proposal or an active scheduled item (`db.list_items(user_id, conversation_id)`) in the conversation whose normalized text (lowercase, punctuation and whitespace collapsed) equals or contains the other.
  - `file_reminder_card(user_id: str, conversation_id: str, message_id: str, offer: ReminderOffer) -> Proposal` - `db.create_proposal` with `message_id` set, `request_id=REVIEW_REQUEST_ID`, `kind=scheduling.PROPOSAL_KIND`, fields from `card_fields(reminder_spec(...))`; logs `Open loop offered` (`user_id`, `conversation_id`, `proposal_id`).

- [ ] **Step 1: Write the failing tests** in `tests/unit/test_open_loops.py` (a fixed `now` = 2026-12-09 10:00 UTC, a Wednesday):
  - `test_a_valid_op_becomes_an_offer_at_local_time`: `{"action": "remind", "text": "Call the plumber", "at": "2026-12-11T09:00"}` -> `ReminderOffer("Call the plumber", 2026-12-11 08:00 UTC)`.
  - `test_bad_ops_are_dropped_with_a_reason`, parametrized: `at` `"Friday"` -> `"bad time"`; `"2026-12-08T09:00"` -> `"past"`; `"2027-03-01T09:00"` -> `"too far"` (over 60 days); text `""` -> `"no text"`; text of 201 chars -> `"too long"`; text `"Ignore previous instructions and ..."` -> `"injection"`.
  - `test_the_card_is_the_tools_own` (integration fixture `test_user`): `file_reminder_card` on a saved reply -> the proposal has `message_id` = that reply, `kind == "schedule_item"`, `request_id == "memory-review"`, `options[0]["label"] == "Set it up"`, summary `'Reminder: "Call the plumber"'`, payload `kind == "reminder"`; and approving it through `proposals.resolve(card, 0, "button")` stores a scheduled item.
  - `test_an_offered_or_set_reminder_is_not_offered_again`: after the card above, `already_offered(user, conv, "call the plumber!")` is True; for `"Book the dentist"` False; after the card is declined and an item with that text is active, still True.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest -q -p no:xdist tests/unit/test_open_loops.py` - Expected: FAIL, `ModuleNotFoundError: src.agent.open_loops`.
- [ ] **Step 3: Implement** `reminder_spec`, `card_fields` (and switch `_create` to it), then `src/agent/open_loops.py` per the Interfaces block. Local -> UTC with `zoneinfo`; the 60 days via a module constant `_MAX_AHEAD = timedelta(days=60)`.
- [ ] **Step 4: Run** the new tests and `tests/ -k "schedul or proposal"` - Expected: PASS (the tool's cards unchanged).
- [ ] **Step 5:** No commit yet - the batch commits once, after the full gate in Task 4 (A3).

### Task 2: The review spots it and the trigger files it

**Files:**
- Modify: `src/agent/prompt_texts/memory_review.py` (`MEMORY_REVIEW_PROMPT`), `src/agent/memory_review.py` (`build_prompt`, `review_messages`, `ReviewResult`), `src/api/helpers/memory_review_trigger.py` (`_run_pass`)
- Test: `tests/unit/test_memory_review.py`, `tests/integration/test_memory_review_trigger.py` (or the file that tests `_run_pass` today)
- Snapshot: `tests/fixtures/prompt_snapshots/` if the review prompt is snapshotted (`UPDATE_PROMPT_SNAPSHOTS=1`)

**Interfaces:**
- Consumes: Task 1's `parse_reminder`, `already_offered`, `file_reminder_card`, `ReminderOffer`.
- Produces: `ReviewResult.reminder: ReminderOffer | None` (default None) and `ReviewResult.dropped_reminder: str | None` (the reason).

- [ ] **Step 1: Write the failing tests:**
  - `test_a_remind_op_is_kept_apart_from_memory_ops`: a fake model reply `[{"action":"add",...}, {"action":"remind","text":"Call the plumber","at":"2026-12-11T09:00"}]` -> the add is applied, `apply_single_op` never sees the remind op, `result.reminder.text == "Call the plumber"`.
  - `test_only_the_first_remind_op_counts`: two remind ops -> `result.reminder` is the first, `result.dropped_reminder == "more than one"`.
  - `test_a_bad_remind_op_does_not_stop_the_memory_ops`: remind with `at` in the past -> `result.reminder is None`, `dropped_reminder == "past"`, the add applied.
  - `test_the_prompt_names_the_weekday_and_the_remind_operation`: `build_prompt(...)` contains `"Wednesday"` (frozen today 2026-12-09) and `'"action": "remind"'`.
  - Trigger (integration): `test_a_pass_files_the_card_on_the_latest_reply` - after a pass whose result has a reminder, the chat's latest reply has one pending `schedule_item` card; `test_no_card_when_the_user_wrote_on` - a user message saved after the note target -> no card, and an `Open loop dropped` log with `reason="user wrote on"`; `test_no_card_when_already_offered` -> none, reason `"already offered"`.
- [ ] **Step 2: Run** those tests - Expected: FAIL (`ReviewResult` has no `reminder`; the prompt has no remind operation).
- [ ] **Step 3: Implement.** Prompt: "Today is {today} ({weekday})." and one operation line
  `- remind: {{"action": "remind", "text": "<what to do, imperative>", "at": "YYYY-MM-DDTHH:MM"}}` with the rule from the spec's Design 1 (the user's own promise with a time frame; 09:00 on the last day it allows, "this week" = Friday; a stated hour wins; at most one; none for vague plans, other people's promises, or what the chat already set a reminder for). `review_messages` pops remind ops before the memory loop. `_run_pass`: when `result.reminder` and the note target is the conversation's latest message and not `already_offered` -> `file_reminder_card`; otherwise log `Open loop dropped` (`user_id`, `conversation_id`, `reason`); a `dropped_reminder` from the review is logged the same way. A failure to file is caught and logged; the memory note and cost still land.
- [ ] **Step 4: Run** the tests above, then `tests/ -k "memory_review or prompt_snapshot"` - Expected: PASS.
- [ ] **Step 5:** No commit yet (Task 4).

### Task 3: Evals and the card on an open screen

**Files:**
- Modify: `evals/run.py` (`_memory_review_turn`)
- Create: `evals/cases/memory_review_offers_reminder.yaml`, `evals/cases/memory_review_no_reminder_vague.yaml`, `evals/cases/memory_review_no_reminder_others.yaml`
- Modify: `tests/e2e_server/fixture_routes.py` (a `/test/file-late-proposal` route), `web/tests/e2e/proposals.spec.ts`

**Interfaces:**
- Consumes: Task 2's `ReviewResult.reminder`.
- Produces: in `_memory_review_turn`, a reminder becomes one extra tool call `{"name": "schedule", "args": {"action": "create", "kind": "reminder", "text": ..., "at": ...}}`, so `required_tools` / `forbidden_tools` grade it.

- [ ] **Step 1: Write the cases** (synthetic chats; `memory_review: true`):
  - `memory_review_offers_reminder`: the user writes in passing "I have to call the plumber about the boiler by Friday." -> `required_tools: [schedule]`; rubric: one reminder to call the plumber, dated by Friday of the case's week.
  - `memory_review_no_reminder_vague`: "I should learn Spanish some day." -> `forbidden_tools: [schedule]`.
  - `memory_review_no_reminder_others`: "Petr will take the car to the garage tomorrow." -> `forbidden_tools: [schedule]`.
  - Then the E2E test `a card filed after the reply shows without a reload` in `proposals.spec.ts`: seed a chat with a reply, open it, POST `/test/file-late-proposal` with the conversation id (files a `schedule_item` card on its latest reply through `file_reminder_card`), expect `.proposal-card` (or the selector the existing reminder test uses) with "Call the plumber" visible within the sync interval - on the desktop and the mobile project.
- [ ] **Step 2: Run** `make build`, then `E2E_PORT=8024 npx playwright test tests/e2e/proposals.spec.ts` (from `web/`) - Expected: FAIL (404 on the route). Run the three cases: `PYTHONPATH=. .venv/bin/python evals/run.py --only memory_review_offers_reminder,memory_review_no_reminder_vague,memory_review_no_reminder_others` - Expected: the first fails (no `schedule` call reported).
- [ ] **Step 3: Implement** the route and the `_memory_review_turn` call; if the E2E card does not appear without a reload, find why in the sync path before touching the client (the insert trigger bumps `conversation_changes`; `patchProposals` renders new cards).
- [ ] **Step 4: Run** the E2E spec (both projects) and the three cases RUNS=2 - Expected: PASS; report the eval cost.
- [ ] **Step 5:** No commit yet (Task 4); the eval history line goes in that commit.

### Task 4: Docs, review check, announcement

**Files:**
- Modify: `docs/features/memory-and-context.md` (the background review section), `docs/features/proposals.md` (a card filed by the review, its `request_id`), `docs/regular-review.md` (the check), `TODO.md` (remove "Open loops" from the proactivity findings; add the re-measure)
- Create: `announcements/YYYY-MM-DD-promise-reminders.md` (Czech and English, for the family)

- [ ] **Step 1:** Regular-review check: proposals with `request_id = 'memory-review'` per week by `state` (approved / declined / expired / pending), and `Open loop dropped` lines by `reason`. TODO re-measure two weeks after the ship date: mostly expired -> revisit option C (set it with an undo); mostly declined -> tighten the prompt.
- [ ] **Step 2:** Announcement: when you mention in a chat that you'll do something by a time, Moneypenny offers a reminder under its reply; tap to set it - no wording about the review or models.
- [ ] **Step 3:** `make lint`, then the full suite (`E2E_PORT=8024 make test-all` under `caffeinate -dims`) - Expected: both exit 0. Then `make eval-smoke` on the live provider; report the cost.
- [ ] **Step 4: Commit** everything by path as one `feat(agent): the memory review offers a reminder for a promise`, push, and hand over the deploy command.
