# Faster Startup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The chat list appears without waiting on integration checks, is drawn from the device on a repeat open, and KaTeX loads only on first math - measured.

**Architecture:** `/auth/me` carries the two integration flags so startup drops the Todoist/Calendar status calls; a small localStorage cache of the first chat-list page (plus the planner nav flag) is drawn right after the app shell mounts and replaced by the server's list; KaTeX becomes a dynamic import with a pending placeholder and a one-shot re-render. Boot timing gains a `list` mark and `list_cached` flag.

**Tech Stack:** Flask/APIFlask + Pydantic, SQLite (yoyo migrations), TypeScript + Vite + Zustand, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-faster-startup-design.md`

## Global Constraints

- Imports point down the layers: core -> components -> state -> api -> utils (the cache module lives in `state/`, so the auth slice's `logout` can wipe it).
- New tunables in `web/src/config.ts`, `SCREAMING_SNAKE_CASE` with units; storage key `ai-chatbot-conversation-list-v1`.
- No name, email or picture in the device copy; never drawn for another user, after logout, or with an expired token.
- `make openapi && make types` after schema changes; never hand-edit `generated-api.ts` / `static/openapi.json`.
- New migration: check the highest number on `main` right before committing (currently `0106_message_model_fallback`).
- Bug-free gate per commit: `make lint` and the affected suites green (exit codes checked directly, never through a pipe); `make test-all` before the last commit. UI checked at desktop and mobile (768 px).
- Public repo: no host names in code, docs or commits.

## Review Focus

1. **Corrupt or old-format device copy** (bad JSON, `version: 0`, missing fields) -> ignored and removed, startup unaffected. Test in Task 3.
2. **Token for user A, copy saved by user B** (shared browser, re-login) -> nothing drawn, copy removed. Test in Task 3.
3. **Expired JWT or malformed token** (no `exp`, not three parts) -> nothing drawn. Test in Task 3.
4. **A reply with math streaming while KaTeX is still loading** -> TeX shown, then the finished message renders math; nothing cached as pending. Test in Task 4.
5. **KaTeX chunk 404 after a deploy** -> TeX stays, no page reload, next math retries. Test in Task 4.

---

### Task 1: Integration flags in `/auth/me`, out of startup

**Files:**
- Modify: `src/api/schemas/auth.py` (`UserResponse`), `src/api/routes/auth.py` (`me`, ~line 104)
- Modify: `web/src/types/api.ts:52` (`User`: drop the two optional hand-written fields - they now come from the schema), `web/src/core/startup/initial-data.ts` (`fetchInitialData`, `storeInitialData`)
- Modify: `tests/e2e_server/intercepts.py` (the E2E `/auth/me` must report `MOCK_CONFIG["planner_todoist_connected"]` / `planner_calendar_connected`)
- Test: `tests/integration/test_routes_auth.py`, `web/tests/unit/app-startup.test.ts`

**Interfaces:**
- Produces: `UserResponse.todoist_connected: bool`, `UserResponse.calendar_connected: bool` (default False); TS `User` has both as required booleans.

- [ ] **Step 1: Failing integration tests** - `test_me_reports_integration_flags`: user with `todoist_access_token` set and `google_calendar_access_token` set -> both True; `test_me_flags_false_without_tokens`; `test_me_calendar_false_when_not_configured` (patch `_is_google_calendar_configured` -> False, token set -> `calendar_connected` False); `test_me_makes_no_outside_calls` (patch `get_todoist_user_info` and `get_valid_access_token`, assert not called).
- [ ] **Step 2: Run** `pytest tests/integration/test_routes_auth.py -k me -v` -> FAIL (missing keys).
- [ ] **Step 3: Implement** the two fields on `UserResponse` and in `me()` (`bool(user.todoist_access_token)`; calendar: configured and `bool(user.google_calendar_access_token)`, reusing the calendar module's configured check). Then `make openapi && make types`.
- [ ] **Step 4: Failing unit test** in `app-startup.test.ts`: `loadInitialData` calls neither `todoist.getStatus` nor `calendar.getStatus`, and the planner flag comes from the user set by `checkAuth`.
- [ ] **Step 5: Implement** - `fetchInitialData` keeps `conversations.list()`, `models.list()`, `config.getUploadConfig()`; `storeInitialData` no longer rewrites the user. Update the E2E `/auth/me` intercept.
- [ ] **Step 6: Run** `pytest tests/integration/test_routes_auth.py -v`, `npx vitest run tests/unit/app-startup.test.ts`, `make build && E2E_PORT=8011 npx playwright test tests/e2e/planner.spec.ts tests/e2e/settings.spec.ts` -> PASS (exit codes).
- [ ] **Step 7: Commit** `perf(startup): integration flags in /auth/me, no status calls at startup`

### Task 2: Boot timing `list` mark and `list_cached` flag

**Files:**
- Create: `migrations/0107_client_boot_timings_list.py` (`list_ms INTEGER`, `list_cached INTEGER NOT NULL DEFAULT 0`; depends on the newest migration)
- Modify: `src/api/schemas/client_timing.py` (`BootMarks.list_ms`; `ClientTimingReport.list_cached: bool = False`), `src/api/routes/client_timing.py`, `src/db/models/client_boot_timings.py` (`BOOT_MARKS` + `list_ms`; `BootTiming.list_cached`; insert)
- Modify: `web/src/core/startup/boot-timing.ts` (`Stage` += `'list'`; `markListReady(cached: boolean): void`; report `list_ms`, `list_cached`)
- Modify: `docs/regular-review.md` (Startup speed check: median and p90 `list_ms` by `list_cached` x device; baseline `data` 567 / 946 on the mobile home-screen app, Nov 30 2026)
- Test: `tests/integration/test_routes_client_timing.py`, `web/tests/unit/boot-timing.test.ts`

**Interfaces:**
- Produces: `markListReady(cached: boolean): void` - records the `list` stage once (first call wins; a later fresh render does not overwrite a cached mark) and the flag.

- [ ] **Step 1: Failing tests** - integration: a report with `marks.list_ms: 150, list_cached: true` stores both columns; an old-shape report without them still stores (`list_cached` 0). Unit: `markListReady(true)` then `markListReady(false)` -> report has the first time and `list_cached: true`.
- [ ] **Step 2: Run** both -> FAIL.
- [ ] **Step 3: Implement** migration, schema, model, route, `markListReady`; `make openapi && make types`.
- [ ] **Step 4: Run** `pytest tests/integration/test_routes_client_timing.py -v` and `npx vitest run tests/unit/boot-timing.test.ts` -> PASS.
- [ ] **Step 5: Commit** `feat(startup): measure when the chat list is ready and whether it came from the device`

### Task 3: Chat list drawn from the device

**Files:**
- Create: `web/src/state/list-cache.ts`
- Modify: `web/src/config.ts` (`STORAGE_KEY_CONVERSATION_LIST = 'ai-chatbot-conversation-list-v1'`, `LIST_CACHE_WRITE_DEBOUNCE_MS = 2000`, `LIST_CACHE_MAX_ENTRIES` = the first-page size the list endpoint returns)
- Modify: `web/src/state/slices/auth.ts` (`logout` calls `clearListCache()`), `web/src/components/Sidebar.ts` (`shouldShowPlanner` also true from the cached nav flag while `user` is null; `renderConversationsList` calls `markListReady` when it draws chats), `web/src/core/init.ts` (after `mountAppShell`: `drawCachedList()`), `web/src/core/startup/initial-data.ts` (start the debounced writer after `storeInitialData`; skip `openInitialRoute` if the user navigated meanwhile)
- Test: `web/tests/unit/list-cache.test.ts`, `web/tests/unit/app-startup.test.ts`, `web/tests/e2e/startup-cache.spec.ts` (new)

**Interfaces:**
- Consumes: `markListReady(cached)` (Task 2); `User.todoist_connected` / `calendar_connected` (Task 1).
- Produces (in `state/list-cache.ts`):
  - `interface CachedList { version: 1; userId: string; savedAt: string; conversations: Conversation[]; nav: { planner: boolean } }`
  - `readListCache(token: string | null, now?: number): CachedList | null` - null and removes the key on: no token, token not a 3-part JWT, no/past `exp`, `sub` != `userId`, wrong version, unreadable JSON, missing fields; storage errors swallowed.
  - `writeListCache(userId: string, conversations: Conversation[], nav: { planner: boolean }): void` - drops temp conversations (`isTempConversation`), caps at `LIST_CACHE_MAX_ENTRIES`.
  - `clearListCache(): void`
  - `startListCacheWriter(): () => void` - subscribes to `conversations` + `user`, debounced `LIST_CACHE_WRITE_DEBOUNCE_MS`, returns unsubscribe; writes only when `user` is set.
- Produces (in `core/startup/`): `drawCachedList(): boolean` - reads with the stored token, `setConversations(cached.conversations, <empty pagination>)`, stores the nav flag for the sidebar, renders, `markListReady(true)`; returns whether it drew.

- [ ] **Step 1: Failing unit tests** (`list-cache.test.ts`): round trip for the token's user; Review Focus 1-3 (corrupt JSON, `version: 0`, other user's copy, expired `exp`, malformed token -> null and key removed); temp conversations dropped; cap applied; `clearListCache` removes; `localStorage.setItem` throwing does not throw; the auth slice's `logout` clears it.
- [ ] **Step 2: Run** `npx vitest run tests/unit/list-cache.test.ts` -> FAIL.
- [ ] **Step 3: Implement** `list-cache.ts` (JWT payload: base64url-decode the middle part, `JSON.parse`, read `sub` and `exp`), the logout wipe, config constants.
- [ ] **Step 4: Run** -> PASS.
- [ ] **Step 5: Failing startup tests** (`app-startup.test.ts`): with a valid copy, the sidebar holds its chats before `conversations.list` resolves and the planner nav item shows; when the list resolves, the server's list replaces it; when `checkAuth` fails, the copy is gone and the list is empty; a chat opened before the route step -> `openInitialRoute` not called.
- [ ] **Step 6: Implement** `drawCachedList` in `core/init.ts` after `mountAppShell`, the Sidebar nav flag, the writer start, the tap-wins guard (a module flag set by navigation before `openInitialRoute`; use the existing navigation entry points, not a new event).
- [ ] **Step 7: Run** the unit suite -> PASS.
- [ ] **Step 8: E2E** `startup-cache.spec.ts` (chromium + webkit, desktop and mobile viewport): load, reload with `/api/conversations` delayed 2 s by route interception -> chat titles visible in the sidebar (mobile: open the drawer) before the delay ends; logout then reload -> no titles; sign in as another user -> none of the first user's titles. `make build && E2E_PORT=8011 npx playwright test tests/e2e/startup-cache.spec.ts tests/e2e/mobile.spec.ts tests/e2e/deeplink.spec.ts` -> PASS.
- [ ] **Step 9: Commit** `perf(startup): draw the last chat list from the device`

### Task 4: KaTeX on first math

**Files:**
- Modify: `web/src/utils/markdown.ts` (drop the static `katex` import; `ensureKatex(): Promise<void>`; pending markup), `web/src/main.ts` (drop `katex/dist/katex.min.css`; import it inside the lazy loader), `web/src/core/stale-chunks.ts` (ignore preload errors while an optional chunk load is in flight), `web/src/components/messages/render.ts` (`rerenderPendingMath(): void`), `web/src/core/tts.ts:85` and `web/src/components/messages/annotations.ts:14` (skip `.math-pending` too)
- Test: `web/tests/unit/markdown*.test.ts` (existing math tests), `web/tests/unit/stale-chunks.test.ts`, `web/tests/e2e/math.spec.ts`

**Interfaces:**
- Produces: `ensureKatex(): Promise<void>` (idempotent; a failed load resets so the next math retries); `onKatexReady(cb: () => void): void`; `markOptionalChunkLoad<T>(load: () => Promise<T>): Promise<T>` in `stale-chunks.ts` (the listener skips the reload while a load wrapped by it is pending); `rerenderPendingMath()` re-renders `.message-content` of each `.message[data-message-id]` containing `.math-pending` from the store's message.
- Pending markup: `<span class="math-pending">` + escaped original TeX with its delimiters (`$...$`, `$$...$$`); never stored in `katexCache`.

- [ ] **Step 1: Failing tests** - before load, `renderMarkdown('$x^2$')` contains `math-pending` and the escaped `$x^2$` and starts a load; after `await ensureKatex()`, the same input renders `.katex`; a pending result is not cached (render after load is real KaTeX); a rejected import leaves pending output and the next math call retries (Review Focus 5); `stale-chunks`: a `vite:preloadError` during `markOptionalChunkLoad` does not reload, one outside it still does.
- [ ] **Step 2: Run** -> FAIL.
- [ ] **Step 3: Implement** the loader (`Promise.all([import('katex'), import('katex/dist/katex.min.css')])` wrapped in `markOptionalChunkLoad`), pending output, `onKatexReady` -> `rerenderPendingMath` (registered in `components/messages`' init), the skip selectors.
- [ ] **Step 4: Run** unit tests -> PASS. Streaming (Review Focus 4): unit test that a streaming render before load shows pending and the final render after load shows `.katex`.
- [ ] **Step 5: Verify the bundle** - `make build`; the entry's static import graph (manifest walk from `src/main.ts`) no longer contains `vendor-katex`, and the katex CSS is attached to the lazy chunk (load a math reply in the built app: formula styled). Record the new static JS total in the commit message.
- [ ] **Step 6: Run** `E2E_PORT=8011 npx playwright test tests/e2e/math.spec.ts` (desktop + mobile) -> PASS.
- [ ] **Step 7: Commit** `perf(startup): load KaTeX on first math`

### Task 5: Docs, TODO, announcement, full gate

**Files:**
- Create: `announcements/2026-11-30-faster-startup.md` (Czech + English, for the family: the app opens faster and your chat list is there right away; follow an existing announcement's front matter)
- Modify: `TODO.md` (replace the "Faster startup" line with "Re-measure startup (~Dec 14 2026)": `list_ms` p50/p90 by `list_cached` x device vs `data` 567 / 946, the cached share, `data - auth` vs 338 / 500 ms, and cached lists drawn for loads that then failed auth - expected 0), the relevant `docs/` pages via the `docs-updater` agent (startup / frontend architecture), and the spec + this plan
- [ ] **Step 1:** Write the announcement and TODO entry; run `docs-updater`.
- [ ] **Step 2:** `nice -n 10 make lint > /tmp/lint.log 2>&1; echo $?` and `caffeinate -i nice -n 10 make test-all > /tmp/test-all.log 2>&1; echo $?` -> both 0 (no pipes).
- [ ] **Step 3:** Desktop and mobile screenshots of a reload (sidebar filled; mobile drawer opened) in the built app.
- [ ] **Step 4: Commit** `docs(startup): announcement, re-measure, docs` (spec, plan, announcement, TODO, docs), push, deploy, curl health; after deploy confirm a fresh `client_boot_timings` row carries `list_ms`.
