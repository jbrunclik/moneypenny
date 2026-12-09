# Answer feedback - design

Dec 9 2026. Status: approved, shipped Dec 9 2026.

## Why

Answer quality is measured today only by evals and grounding flags; nothing
records what the family thinks of a reply. The OpenAI trial (provider flipped
Dec 8 2026) is a blind test, and its re-measures (Dec 13 and Dec 22) can only
"ask the family how it felt". A thumbs-down with a reason, stored per reply,
gives a number per provider and per kind of turn: downs per answered turn,
next to Regenerate, the silent signal already counted.

Success: the Dec 22 re-measure and the regular review read thumbs-downs by
provider and reason from the database, and the family uses it without being
asked twice.

## Goals

- A thumbs-down on any assistant reply, with one reason; "Other" takes a short
  note. Tapping it again clears it.
- It shows as given on every device and after a reload.
- Stored per reply and per person, so shared chats (planned) need no change.
- It outlives its reply: a down followed by Regenerate is the most telling
  case, and Regenerate deletes the reply row.
- The review can split it by answering model (provider) and reason.

## Non-goals

- No thumbs-up (the rate is downs per answered turn).
- The agent never sees feedback: no apology, no retry, no memory, no
  self-tuning. Recording only (Jiri, Dec 9 2026) - acting on it would also
  muddy the blind trial. Reviews read it periodically.
- No admin UI; the review queries the database.
- No feedback on user messages, action rows or cards.
- Which replies (builder check, my call): every assistant reply a model
  answered - it has a `message_costs` row - in chats, project chats, program
  coach chats and agent/standing chats (a job run's reply is rated by its
  reader, and `job_run` keeps it apart in the review). Not the What's new
  posts (no model wrote them). The route answers 404 for a reply with no cost
  row. Coach and planner resets delete messages without the conversation:
  their feedback rows stay, as for a regenerated reply (measurement outlives
  the reply).

## Anti-goals

- Nagging: no prompt asking for feedback, no badge, no follow-up message.
- Losing the measurement: feedback must not vanish when its reply is
  regenerated, edited away or deleted.

## Approaches considered

1. **Columns on `messages`** (like `memory_note`) - free sync and API, the
   smallest build; one rater per reply, and it dies with the reply row.
2. **A `message_feedback` table keyed by (message, user)** - chosen (Jiri,
   Dec 9 2026: shared chats are planned, where each member rates for
   themselves). Follows the `proposals` pattern: its own table, a sync
   trigger bumping `conversation_changes`, folded into message payloads.
3. **A log line only** - no migration, but the thumb cannot show as given and
   the review depends on journal retention. Rejected.

## Design

### Storage (migration 0110, `message_feedback`)

| column | |
|---|---|
| `message_id` TEXT | the reply; no FK - the row outlives it |
| `user_id` TEXT | the rater; PRIMARY KEY (`message_id`, `user_id`) |
| `conversation_id` TEXT | for sync and the delete cascade |
| `reason` TEXT | `wrong`, `not_asked`, `too_long`, `other` (CHECK) |
| `note` TEXT NULL | "Other" only, at most 300 characters |
| `model` TEXT NULL | the reply's answering model, copied from `message_costs` when rated |
| `job_run` INTEGER | 1 when an unattended job run wrote the reply (`message_costs.job_id` set), so the review splits interactive turns from runs |
| `created_at`, `updated_at` TEXT | |

One row per person per reply, holding their latest word (an update replaces
reason and note; clearing deletes the row). Triggers: insert/update/delete
bump `conversation_changes` (the 0086 `_BUMP`); deleting the conversation
deletes its rows (the user removed the chat, so their notes go too). Deleting
the reply (regenerate, truncate, delete) keeps the row.

### API

- `PUT /api/messages/<id>/feedback` `{reason, note?}` -> the stored feedback;
  404 for a message the user cannot see, a non-assistant message, a reply
  with no cost row, or a reply in an anonymous chat; 400 for an
  unknown reason, a note on a reason other than `other`, or a note too long.
- `DELETE /api/messages/<id>/feedback` -> 204 (idempotent).
- Message payloads (conversation load, pagination, sync) carry `feedback:
  {reason, note} | null` - the viewer's own row only.
- Pydantic schemas in `src/api/schemas/`, OpenAPI and generated TS types
  (`make openapi`, `make types`); SQL only in `src/db/models/`.

### UI

- A thumbs-down icon button on assistant replies next to Copy - always
  visible on touch like Copy, on hover with the rest on desktop. Not while
  streaming; not in anonymous chats (Jiri, Dec 9 2026 - anonymous chats are
  stored, but they stay out of review: the button is not rendered and the
  route refuses them with 404).
- Tap -> the existing action sheet titled "What was wrong?": "Wrong or made
  up", "Didn't do what I asked", "Too long", "Other...". "Other..." opens the
  existing input modal for a note (optional).
- Given: the icon shows filled with the reason as its tooltip / accessible
  label; tapping it again offers "Change reason" and "Remove feedback".
- A quiet "Thanks" toast; failures show the usual error toast and leave the
  icon as it was.
- Cross-device: the sync bump re-renders the reply's actions (the
  `patchProposals` path in `remote-merge.ts` is the model).
- Desktop and mobile (768 px), light and dark; visual baselines for the
  given and not-given states.

### Measuring (A8)

- Log line `Answer feedback` (`user_id`, `message_id`, `reason`, `model`,
  `has_note`, `action`: set / changed / removed) - never the note's text.
- `docs/regular-review.md`, section 4: downs per answered chat turn by model
  (provider) and reason over the window, against Regenerate per turn; notes
  are read in the database for causes and quoted at most a line in a report.
- TODO: count at the Dec 22 OpenAI re-measure (OpenAI vs the Gemini days),
  then a re-measure ~Jan 9 2027 of use itself (how many people, how often).
- Announcement `announcements/YYYY-MM-DD-answer-feedback.md` (Czech and
  English): tap the thumb under a reply that missed and say why. Honest about
  who reads it (Jiri, Dec 9 2026): the admin sees the feedback and its notes
  and uses them to improve Moneypenny; other family members do not. No name.

### Tests

- Backend: the routes (set, change, clear, 404/400), payload carries only the
  viewer's row, the row outlives a regenerated reply, a conversation delete
  removes it, the sync bump, the model copy.
- Frontend: component tests for the button states and the sheet; an E2E for
  give / change / remove and for another device seeing it after sync, desktop
  and mobile.

## Left to the builder

- Icon (add a thumbs-down to `utils/icons.ts`), exact copy of the toast and
  the sheet, where the button sits in the desktop hover row.
- Whether the sync merge reuses the proposal patch path or a sibling.
- The batch-mode path renders the same button (batch mirrors streaming).
