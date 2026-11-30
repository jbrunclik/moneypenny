# Faster startup - design (Nov 30 2026)

## Why

Opening the app feels slow: Jiri stares at a blank screen, then waits for the
chat list. The Nov 30 2026 measurement (`client_boot_timings` Nov 16-30,
`hidden = 0`; per-endpoint server time from the journal's Incoming/Outgoing
request pairs, Nov 23-30) says where the time goes. Home-screen app on mobile,
171 loads, ms since navigation start, p50 / p90:

| stage | p50 | p90 |
|---|---|---|
| HTML received (`response_end`) | 0 | 70 |
| our script runs (`script`) | 115 | 366 |
| signed in (`auth`) | 203 | 507 |
| chat list data in (`data`) | 567 | 946 |
| initial route open (`route`) | 651 | 1075 |

The data stage (`data - auth`) is 338 / 500 ms, and it is not the chat list:
`/api/conversations` takes 20 / 51 ms on the server, but the list waits on a
`Promise.all` of five calls, and the slowest are the integration checks that
only decide whether the planner is shown:

| endpoint | p50 | p90 | max |
|---|---|---|---|
| `/auth/todoist/status` (calls the Todoist API) | 284 | 405 | 3778 |
| `/auth/calendar/status` (may refresh a Google token) | 121 | 176 | 2133 |
| `/api/conversations` | 20 | 51 | 133 |
| `/api/models`, `/api/config/upload`, `/auth/me` | 2-6 | <= 10 | 30 |

The blank screen is mostly before navigation starts (iOS launching the
home-screen app), which the page cannot measure or shorten; what it can do is
draw something useful the moment our script runs. The entry loads 1.25 MB of
JavaScript, 519 KB of it KaTeX, which most chats never use.

## Goals

1. The chat list appears without waiting for the integration checks.
2. On a repeat open, the chat list is drawn from the device right away
   (once the app shell is mounted), then replaced by the server's list. On a
   phone the list lives in the closed drawer at launch: the win Jiri wants is
   that the drawer is already full when he opens it (Nov 30 2026) - the first
   screen itself does not change.
3. KaTeX (JS and CSS) leaves the entry bundle and loads on first use.
4. Measured: a mark for when the chat list is first drawn, and whether it came
   from the device, so the gain is visible in `client_boot_timings`.

## Non-goals

- Caching a conversation's messages (Jiri: the wait is the list, not a chat).
- An offline mode or a service-worker asset cache.
- Shortening iOS's own app launch.
- Caching projects, archive, trash, models or the user menu (name, email,
  picture). Only the nav row's yes/no flags are stored (below).
- Showing chats on the mobile first screen (Jiri, Nov 30 2026: the drawer
  being full is the win).

## Anti-goals

- Another user's chats on the screen: the device copy belongs to one user and
  is never drawn for anyone else, nor after logout.
- A chat that cannot be opened or a stale list that sticks: the device copy is
  only a placeholder until the server's list arrives, and every chat in it
  behaves like a real one (a chat deleted elsewhere fails the way a deleted
  deep link does today).
- Startup breaking on a bad device copy: an unreadable or wrong-version copy is
  ignored and removed, never thrown.

## Approaches considered

1. **Take the integration checks off the chat list's path** - small, removes
   the measured 300 ms (p50) and the multi-second worst cases.
2. **Draw the last chat list from the device** - medium, the biggest visible
   gain; costs a brief stale list and chat titles stored on the device.
3. **Load KaTeX on first use** - small; the script stage is already fast, so
   the gain is tens of ms on a cold parse.

Jiri picked all three (Nov 30 2026).

## Design

### 1. Integration flags in `/auth/me`

- `UserResponse` gains `todoist_connected: bool` and `calendar_connected: bool`,
  read from the stored tokens (the same fields the status endpoints test first;
  calendar also false when Calendar is not configured). No outside calls.
- Startup stops calling `/auth/todoist/status` and `/auth/calendar/status`;
  `fetchInitialData` keeps conversations, models and upload config, and the
  planner's visibility comes from the user `checkAuth` already stored.
- The status endpoints keep validating tokens; they are called only by the
  Settings popup, which is where an invalid token (`needs_reconnect`) is shown.
  A revoked token is therefore noticed when the planner or a tool fails or
  Settings opens, not at startup - acceptable (the agent tools already report
  "disconnected").
- `make openapi && make types`; the TS `User` gets the two fields.

### 2. Chat list from the device

- New module `web/src/core/startup/list-cache.ts`; key
  `ai-chatbot-conversation-list-v1` in `config.ts`, localStorage.
- Stored: `{ version: 1, userId, savedAt, conversations, nav }`, the first
  page exactly as the sidebar holds it after a fresh load (no messages, no
  pagination cursor: the server's list brings its own). `nav` holds the
  booleans the sidebar's nav row is gated on (admin, the integration flags,
  whatever `Sidebar.ts` reads from `user`), so the row is drawn in place with
  the cached list and the list does not jump down when auth lands. No name,
  email or picture. *(Builder-check call: the store persists no user today.)*
- Written: when the server's list has been stored at startup, and afterwards
  whenever the store's conversation list changes (sync, rename, delete), at
  most once every few seconds (debounce, constant in `config.ts`). Only
  non-temporary conversations, capped at the first page size.
- Read: right after the app shell is mounted (`core/init.ts`; the sidebar DOM
  does not exist earlier), before `checkAuth`, when a token is stored and its
  JWT `exp` has not passed. The token's user is the JWT `sub` claim (decode
  only, no trust needed: the copy is replaced or wiped right after).
  Different user, wrong version or unreadable: remove it and draw nothing.
  Otherwise `setConversations` with it, render the sidebar with the cached
  nav row, and mark the list stage `cached`.
- Server unreachable at startup (`checkAuth` retrying with "Can't reach
  Moneypenny - retrying..."): the cached list stays up; opening a chat fails
  as it does offline today. *(My call.)*
- A tap wins: if the user opens a chat (or any view) before startup has
  opened the initial route, `openInitialRoute` is skipped, so the app does
  not jump away from what was just opened. *(My call.)*
- Replaced: `storeInitialData` overwrites it as today (the temp-conversation
  guard stays). The existing in-place render keeps rows that did not change.
- Wiped: on logout (`store.logout` path and the `auth:logout` event) and when
  `checkAuth` fails.
- While the device copy is shown, the app stays `isLoading` (composer disabled
  as today); clicking a chat in it opens it normally.

### 3. KaTeX on first use

- `utils/markdown.ts` imports KaTeX dynamically (`import('katex')` plus its
  CSS, moved out of `main.ts`) the first time a parse finds math.
- Until it has loaded, math renders as escaped TeX inside a marker element
  (e.g. `<span class="math-pending">`), not stored in `katexCache`.
- When it loads, messages on screen that contain a marker re-render (one
  event, e.g. `katex:loaded`, handled where messages are rendered). Streaming
  re-renders every frame anyway.
- A failed load leaves the TeX visible and logs once; the next math retries.
  It must not trigger the stale-chunk reload (`core/stale-chunks.ts` reloads
  on any `vite:preloadError`): the KaTeX import handles its own failure.
  *(My call.)*
- Check in a real build that KaTeX's CSS arrives with the dynamic chunk (see
  the chunk-CSS comment in `main.ts`).
- Selectors that skip `.katex` (read aloud, annotations) also skip the marker.

### 4. Measuring it (A8)

- `boot-timing.ts` gets a `list` stage - "list ready": the first sidebar
  render with chats, cached or fresh, whether or not the drawer is open (on a
  phone it usually is not; the mark says the drawer is full, not that it was
  seen) - and a `list_cached` flag; `client_boot_timings` gets
  `list_ms INTEGER` and `list_cached INTEGER` (migration; check the highest
  number on `main` before committing) and the timing endpoint accepts both.
- `docs/regular-review.md` startup check: median and p90 `list_ms` by
  `list_cached` and device, against this document's baseline (`data` 567 /
  946 on the mobile home-screen app).
- TODO.md: "Re-measure startup (~Dec 14 2026)" - `list_ms`, the cached share,
  `data - auth`; and whether a cached list was ever drawn for a load that then
  failed auth (expected 0).

### 5. Announcement (A7)

`announcements/2026-11-30-faster-startup.md`, Czech and English: the app opens
faster and shows your chats right away.

## Left to the builder

- Exact debounce value, the marker element's markup and style, the event name.
- Tests: unit (cache read/write/wipe rules, KaTeX pending and re-render, the
  tap-wins rule), integration (`/auth/me` flags), E2E (a reload shows the
  cached list before the list request resolves - on mobile with the drawer
  opened; logout leaves nothing drawn; math renders after lazy load), desktop
  and mobile.
