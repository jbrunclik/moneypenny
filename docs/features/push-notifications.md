# Web Push Notifications

Native push notifications to the user's devices (iPhone PWA, desktop
Chrome, ...) via the Web Push protocol with VAPID. Primary notification
rail for autonomous agents; WhatsApp remains as a fallback.

## Setup

1. Generate a VAPID key pair:

   ```bash
   make push-keys
   ```

2. Add the printed values to `.env` (`VAPID_PRIVATE_KEY`,
   `VAPID_PUBLIC_KEY`, optionally `VAPID_CLAIMS_EMAIL` — falls back to
   `CONTACT_EMAIL`). Push is enabled only when both keys are set
   (`Config.push_enabled()`).

3. Each user enables notifications per device from **Settings →
   Notifications** ("Enable notifications" must run from a user gesture —
   browser requirement). "Send test" verifies the pipeline end to end.

### iOS

Push requires iOS 16.4+ **and** the app installed to the Home Screen.
The Settings section shows an "Add to Home Screen" hint when running in
Safari outside standalone mode. The PWA manifest and apple-touch icons
are already in place.

## Architecture

### Backend

- `migrations/0036_add_push_subscriptions.py` — `push_subscriptions`
  table, one row per device/browser, `endpoint` unique (re-subscribe
  upserts).
- `src/db/models/push.py` — `PushSubscriptionMixin`
  (`save_push_subscription`, `get_push_subscriptions`,
  `delete_push_subscription`, `touch_push_subscription`).
- `src/services/push.py` — send pipeline. `send_push_to_user(user_id,
  title, body, url, tag)` is fire-and-forget: no-op without keys, runs
  on a daemon thread, sends to every subscription, deletes
  subscriptions the push service reports gone (404/410). `tag` coalesces
  notifications (same tag replaces instead of stacking). Stateless
  across gunicorn workers.
- `src/api/routes/push.py` — `GET /api/push/vapid-public-key`,
  `POST/DELETE /api/push/subscriptions`, `POST /api/push/test`
  (synchronous so the user sees the outcome).
- `/sw.js` route in `src/app.py` serves the worker from the site root —
  a service worker's scope is capped at its URL's directory, so it
  cannot live under `/static/assets/`.

### Frontend

- `web/public/sw.js` — `push` (show notification) and `notificationclick`
  (focus existing window + navigate, else open), plus the offline copy of
  the app: its page (`/` only) and its build files. A new version drops the
  last one's files (until Dec 24 2026 every build's files stayed on the
  device). E2E blocks service workers, so
  `web/tests/unit/service-worker.test.ts` is its test.
- `web/src/core/push.ts` — registration (`registerServiceWorker()` on
  app init keeps existing subscriptions alive), `enablePush()` /
  `disablePush()` / `getPushState()` / `sendTestNotification()`.
  States: `subscribed`, `not-subscribed`, `denied`, `ios-needs-install`,
  `server-disabled`, `unsupported`.
- `web/src/components/settings/notifications.ts` — Notifications section
  rendering per state, with enable/disable toggle and test send. It reaches
  `core/push` only through the `PushControls` that
  `core/startup/app-status.ts` passes to `setPushControls()` (F1); the
  `PushState` type lives in `types/api.ts`.

### Payload

```json
{ "title": "...", "body": "...", "url": "/#/conversations/<id>", "tag": "agent-<id>" }
```

`url` is an in-app hash route; the worker navigates an existing app
window to it (or opens one).

## Current senders

- **Standing job run finished** — `src/agent/item_runner.py` delivery
  path; `tag: job-<id>` so re-runs replace the previous notification;
  deep-links to the standing chat.
- **Item set from chat** — `src/agent/item_scheduler.py` /
  `src/agent/item_runner.py`: a reminder (title "Reminder"), a check-in's
  question, a watcher's or recurring check's report (title by kind);
  `tag: item-<id>`; deep-links to the chat that set it. Silent runs,
  "missed" and "stopped" notes post no push
  ([scheduled-items.md](scheduled-items.md)).
- **Job waiting for approval** — `ApprovalRequestedException` path
  (`record_approval_request` in `src/agent/run_context.py`);
  `tag: approval-<id>`; deep-links to `/#/agents`.
- **Chat turn finished while backgrounded** — when an interactive turn
  completes but no client is connected (mobile screen lock / app
  backgrounded triggers the client's proactive abort), the
  saved-but-undelivered paths send "Your answer is ready" ("Your research is
  ready" for a deep-research run; `src/api/helpers/stream_producer.py`;
  `tag: turn-<conv-id>`, or `agent-<job-id>` in an agent's chat). Covered
  paths: cleanup-thread save and done-event write failure. Pairs with
  stream resume: tapping the notification opens the conversation, which
  replays from the journal or loads the saved message.

### Focused-client suppression

The service worker skips `showNotification` when a focused window's URL
hash already matches the payload's target route — if you're staring at
the conversation when the push arrives, no banner. This also absorbs the
race where the user foregrounds (triggering resume) just as the
turn-finished push lands.

## Daily Briefing

Opt-in morning summary, configured from **Settings → Daily Briefing**
(toggle + delivery time; timezone is taken from the browser). It is
implemented as an ordinary autonomous agent (`src/agent/daily_briefing.py`
owns the Settings-facing lifecycle):

- Enabling creates a "Daily Briefing" agent (default prompt covers
  calendar, tasks, Garmin readiness, today's planned training read from
  the sports programs' KV data, and a recommendation; all tools
  allowed) and stores its id on `users.daily_briefing_job_id`.
- The delivery time maps to a daily cron (`M H * * *`) in the user's
  timezone; the existing agent scheduler runs it and the agent-finished
  push delivers it, deep-linking to the briefing conversation.
- The agent is visible on the Agents page (manual runs, prompt tweaks,
  history all work). Deleting it there just disables the Settings
  toggle; re-enabling creates a fresh agent.

## Planned (see TODO.md)

- Planner reminders, program nudges, budget alerts

## App-icon badge

Every push carries `badge`: the user's live conversations (not archived or
deleted) with unread messages (`unread_conversation_count`, the sidebar's
message-count versus read-count rule; Nov 17 2026). The service worker sets it
on the installed app's icon (`setAppBadge`, cleared at 0); opening or focusing
the app clears it (`clearAttention` in attention.ts). A failed count drops only
the badge, never the notification.
