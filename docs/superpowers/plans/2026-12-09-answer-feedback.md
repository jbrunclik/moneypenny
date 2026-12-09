# Answer Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A thumbs-down with a reason on assistant replies, stored per reply and person, outliving the reply, read by the regular review by provider and reason.

**Architecture:** A `message_feedback` table (migration 0110) keyed by (message, user), following the `proposals` pattern: SQL in a `src/db/models/` mixin, a sync trigger bumping `conversation_changes`, the viewer's own row folded into message payloads by `serialize_messages_for_response`. Two routes set and clear it. The client adds a button next to Copy, reasons in the existing action sheet, a note in the existing input modal, and patches it on sync like `patchProposals`.

**Tech Stack:** Flask + APIFlask/Pydantic, SQLite + yoyo, vanilla TypeScript + Zustand, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-09-answer-feedback-design.md`

## Global Constraints

- Reasons, exactly: `wrong` ("Wrong or made up"), `not_asked` ("Didn't do what I asked"), `too_long` ("Too long"), `other` ("Other..."); sheet title "What was wrong?".
- A note only with `other`, optional, at most 300 characters (`FEEDBACK_NOTE_MAX_CHARS` in `src/constants.py`, mirrored in `web/src/constants.ts`).
- Ratable: an assistant reply with a `message_costs` row, in a conversation the user owns, that is not anonymous (`anonymous_mode`). Anything else: 404. Never the What's new chat (no cost rows).
- The row outlives its reply (no FK, no trigger on `messages` delete); deleting the conversation deletes its rows.
- The agent never reads feedback; the log never carries the note's text.
- Migration number: re-check the highest on `origin/main` right before committing (0109 on Dec 9).
- One commit at the end, after the full gate (A3); never `git add -A`.

## Review Focus

1. **A down, then Regenerate** - the reply row is deleted; the feedback row and its `model` stay and the review still counts it. Test in Task 1.
2. **A second device has the chat open** - the thumb fills there after sync, and clearing it empties it there. E2E in Task 3.
3. **Changing the reason** - one row, the newer reason and note (a note dropped when the new reason is not `other`), `updated_at` moves, `created_at` does not. Test in Task 1.
4. **An anonymous chat, or a stale page sending feedback for one** - no button; the route 404s. Tests in Tasks 2 and 3.
5. **A failed save** (offline, 500) - error toast, the icon as it was, nothing in the store. Component test in Task 3.

---

### Task 1: Storage

**Files:**
- Create: `migrations/0110_message_feedback.py`, `src/db/models/message_feedback.py`
- Modify: `src/db/models/__init__.py` (mix it into `Database` like `ProposalsMixin`), `src/db/models/dataclasses.py` (`MessageFeedback`), `src/constants.py`
- Test: `tests/integration/test_message_feedback_db.py`

**Interfaces:**
- Produces:
  - `FeedbackReason = Literal["wrong", "not_asked", "too_long", "other"]` and `@dataclass(frozen=True) MessageFeedback(message_id, user_id, conversation_id, reason: FeedbackReason, note: str | None, model: str | None, job_run: bool, created_at: datetime, updated_at: datetime)` in `dataclasses.py`
  - `db.set_message_feedback(message_id: str, user_id: str, conversation_id: str, reason: FeedbackReason, note: str | None) -> MessageFeedback` - upsert; on insert copies `model` and `job_run` (`job_id IS NOT NULL`) from `message_costs`
  - `db.clear_message_feedback(message_id: str, user_id: str) -> bool` (deleted a row)
  - `db.feedback_for_messages(message_ids: list[str], user_id: str) -> dict[str, MessageFeedback]`

- [ ] **Step 1: Write the failing tests** (`test_database`, `test_user`, a conversation with a user message and a reply that has a cost row via `save_message_cost(..., model="gpt-5.2")`):
  - `test_set_stores_reason_model_and_kind`: set `wrong` -> row with `model == "gpt-5.2"`, `job_run is False`, note None.
  - `test_change_keeps_one_row_and_created_at`: set `other` with a note, then `too_long` -> one row, reason `too_long`, note None, `created_at` unchanged, `updated_at` later.
  - `test_clear_removes_it`: clear -> True, then `feedback_for_messages` is `{}`; clear again -> False.
  - `test_feedback_outlives_its_reply`: set, then `db.delete_message(reply.id, user.id)` -> the row still there (query by id).
  - `test_a_deleted_conversation_takes_it`: set, then delete the conversation -> gone.
  - `test_only_the_viewers_rows`: a second user's row on the same reply is not in the first user's `feedback_for_messages`.
  - `test_feedback_bumps_the_sync_cursor`: set, change and clear each bump `conversation_changes` for the conversation (compare its version before and after, as `test_proposals` sync tests do).
- [ ] **Step 2: Run** `.venv/bin/python -m pytest -q -p no:xdist tests/integration/test_message_feedback_db.py` - Expected: collection error / AttributeError (no table, no methods).
- [ ] **Step 3: Implement** the migration (table per the spec, `PRIMARY KEY (message_id, user_id)`, `CHECK (reason IN (...))`, index on `conversation_id`; insert/update/delete triggers with 0086's `_BUMP`; `AFTER DELETE ON conversations` deleting its rows) and the mixin (an `INSERT ... ON CONFLICT(message_id, user_id) DO UPDATE SET reason, note, updated_at`).
- [ ] **Step 4: Run** the tests - Expected: PASS. Then `tests/unit/test_migration_chain.py` - Expected: PASS.
- [ ] **Step 5:** No commit yet (Task 4).

### Task 2: API

**Files:**
- Create: `src/api/routes/message_feedback.py` (registered like the other route modules), `src/api/schemas/message_feedback.py`
- Modify: `src/api/utils.py` (`serialize_messages_for_response(messages, user_id)` and its 4 callers in `conversation_messages.py`, `conversations.py`, `programs.py`, `planner.py`), `src/api/schemas/chat.py` (`feedback` on the message response), `static/openapi.json` and `web/src/types/generated-api.ts` via `make openapi` + `make types`
- Test: `tests/integration/test_routes_message_feedback.py`

**Interfaces:**
- Consumes: Task 1's `set_message_feedback`, `clear_message_feedback`, `feedback_for_messages`.
- Produces: `PUT /api/messages/<id>/feedback` body `{reason, note?}` -> 200 `{reason, note}`; `DELETE /api/messages/<id>/feedback` -> 204; message payloads carry `feedback: {reason, note} | null`. Log line `Answer feedback` with `user_id`, `message_id`, `reason`, `model`, `has_note`, `action` (`set` / `changed` / `removed`).

- [ ] **Step 1: Write the failing tests** (`client`, `auth_token`):
  - `test_put_then_get_conversation_shows_it`: PUT `wrong` -> 200 `{"reason": "wrong", "note": None}`; GET the conversation -> the reply's `feedback == {"reason": "wrong", "note": None}`, the user message's is None.
  - `test_put_other_with_a_note` and `test_a_note_needs_other` (note with `wrong` -> 400), `test_a_note_too_long` (301 characters -> 400), `test_unknown_reason` -> 400.
  - `test_delete_clears_it`: DELETE -> 204; again -> 204; the payload's `feedback` None.
  - `test_not_ratable_is_404`, parametrized: a user message; a reply without a cost row; another user's reply; an unknown id; a reply in a conversation with `anonymous_mode` on.
  - `test_the_log_line_never_carries_the_note`: caplog INFO; the `Answer feedback` record has `has_note is True`, `action == "set"`, and the note text appears in no record.
  - `test_change_logs_changed_and_delete_logs_removed`.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest -q -p no:xdist tests/integration/test_routes_message_feedback.py` - Expected: FAIL (404 / KeyError `feedback`).
- [ ] **Step 3: Implement** the schemas (`FeedbackRequest` with `reason: FeedbackReason`, `note: str | None` max 300; a model validator for the note-needs-other rule), the routes (`@require_auth`, ownership via `db.get_conversation(message.conversation_id, user.id)`, ratability as in Global Constraints), the payload field, then `make openapi` and `make types`.
- [ ] **Step 4: Run** the tests, then `tests/integration/test_routes_conversation_messages.py`, the `test_openapi*.py` tests - Expected: PASS.
- [ ] **Step 5:** No commit yet (Task 4).

### Task 3: UI

**Files:**
- Create: `web/src/components/messages/feedback.ts`, `web/src/api/feedback.ts`
- Modify: `web/src/components/messages/actions.ts` (the button after Copy, assistant replies only), `web/src/core/remote-merge.ts` (`patchFeedback`, called beside `patchProposals`), `web/src/utils/icons.ts` (a thumbs-down, outline and filled), `web/src/types/api.ts`, `web/src/constants.ts`, the message actions CSS, `tests/e2e_server/fixture_routes.py` if the E2E needs a reply with a cost row
- Test: `web/tests/component/message-feedback.test.ts`, `web/tests/e2e/message-feedback.spec.ts`, `web/tests/visual/chat.visual.ts` (two states)

**Interfaces:**
- Consumes: Task 2's routes and the `feedback` payload field.
- Produces: `giveFeedback(messageId: string, reason: FeedbackReason, note?: string): Promise<MessageFeedback>` and `clearFeedback(messageId: string): Promise<void>` in `web/src/api/feedback.ts`; `renderFeedbackButton(el: HTMLElement, message: Message): void` in `feedback.ts`.

- [ ] **Step 1: Write the failing tests**:
  - Component: the button renders on an assistant reply and not on a user message, a streaming reply or in an anonymous conversation; tapping opens the sheet titled "What was wrong?" with the four labels; choosing one calls `giveFeedback` and fills the icon with the reason as its `aria-label`; "Other..." opens the input modal and sends its note; a given thumb offers "Change reason" and "Remove feedback"; a rejected `giveFeedback` shows the error toast and leaves the icon and store unchanged.
  - E2E (desktop 1280x800 and mobile 375x667): give, reload -> still given; change; remove; a second page on the same chat sees it after a visibility change (as `proposals.spec.ts` does).
  - Visual: a reply with and without feedback, desktop and mobile.
- [ ] **Step 2: Run** `cd web && npx vitest run tests/component/message-feedback.test.ts` - Expected: FAIL (module missing). Then `make build` and `E2E_PORT=8024 npx playwright test tests/e2e/message-feedback.spec.ts` - Expected: FAIL (no button).
- [ ] **Step 3: Implement**; batch-mode replies render through the same `createMessageActions`, so check one batch reply in the E2E.
- [ ] **Step 4: Run** the component test, `make build`, the E2E (both browsers) - Expected: PASS. Visual baselines: `make test-fe-visual-update` for darwin; Linux baselines via `/regen-baselines` after the push.
- [ ] **Step 5:** No commit yet (Task 4).

### Task 4: Docs, review check, announcement, ship

**Files:**
- Modify: `docs/features/chat-and-streaming.md` (or the page that documents the message actions - a "Feedback" section), `docs/regular-review.md` section 4, `TODO.md` (remove "Answer feedback signal"; add the re-measures), `docs/README.md` if a page is added
- Create: `announcements/YYYY-MM-DD-answer-feedback.md`

- [ ] **Step 1:** Review check (section 4): downs per answered chat turn over the window, by `model` (provider) and `reason`, interactive and `job_run` apart, next to Regenerate per turn (`Conversation truncated` lines); read notes in the database for causes, quote at most a line. TODO: count at the Dec 22 OpenAI re-measure; a ~Jan 9 2027 re-measure of use (people, downs per week; near zero: ask the family why before changing the UI).
- [ ] **Step 2:** Announcement (Czech and English, for the family): tap the thumb under a reply that missed and say why; the admin sees feedback and notes and uses them to make Moneypenny better; other family members do not; no name.
- [ ] **Step 3:** `make lint`, then `E2E_PORT=8024 make test-all` under `caffeinate -dims` - Expected: both exit 0. No eval (no agent change).
- [ ] **Step 4: Commit** by path as one `feat(chat): a thumbs-down with a reason on replies`, push, run `/regen-baselines` for the Linux visual baselines and commit them, then hand over the deploy command.
