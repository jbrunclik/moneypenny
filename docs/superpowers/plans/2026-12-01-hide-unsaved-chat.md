# Hide the Unsaved New Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New Chat lands on a neutral home state: the unsaved `temp-…` chat gets no sidebar row until its first send saves it.

**Architecture:** Render-time filter only. `renderConversationsList` in `web/src/components/Sidebar.ts` drops temp chats before building groups and before the empty-list check; the store keeps the temp chat (drafts, anonymous mode, header, archive, trash and sync rely on it).

**Tech Stack:** TypeScript, Zustand, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-hide-unsaved-chat-design.md`

## Global Constraints

- Use `isTempConversation` from `web/src/utils/conversation-id.ts`; no new id checks.
- Do not change the store slice or `createConversation`.
- Conventional Commits; stage explicit paths only.
- Test on desktop and mobile (768px breakpoint).

## Review Focus

- Only chat is the unsaved one: sidebar shows "No conversations yet", not an empty list.
- A project's unsaved chat: the project row stays (it counts saved chats only) and no chat row appears.
- Send: row appears and is active right after `persistTempConversation`, before the reply.
- Existing E2E specs that count `.conversation-item-wrapper` after New Chat now see one fewer row.
- Mobile: closing the sidebar after New Chat, reopening it shows no active row.

---

### Task 1: Filter temp chats from the sidebar list

**Files:**
- Modify: `web/src/components/Sidebar.ts` (`renderConversationsList`, ~line 308)
- Test: `web/tests/unit/sidebar-unsaved-chat.test.ts` (new, same shape as `sidebar-jobs.test.ts`)

**Interfaces:**
- Consumes: `isTempConversation(convId: string | undefined): boolean`
- Produces: none (behaviour only)

- [ ] **Step 1: Write the failing tests**

`describe('sidebar unsaved chat')`, using a `conv(id)` helper like `sidebar-jobs.test.ts`:
- `it('does not list the unsaved new chat')`: `conversations: [conv('temp-1'), conv('saved')]`, `currentConversation: conv('temp-1')` → `[data-conv-id="temp-1"]` is null, `[data-conv-id="saved"]` exists, no `.conversation-item.active`.
- `it('shows the empty state when the unsaved chat is the only one')`: `conversations: [conv('temp-1')]` → `.conversations-empty` exists.
- `it('lists the chat once it is saved')`: `conversations: [conv('real-1')]`, `currentConversation: conv('real-1')` → `[data-conv-id="real-1"]` has class `active` (or its wrapper does — match how the active class is applied in `conversationGroups`).

- [ ] **Step 2: Run, expect FAIL**

Run: `cd web && npx vitest run tests/unit/sidebar-unsaved-chat.test.ts`
Expected: first two tests fail (temp row present, no empty state).

- [ ] **Step 3: Implement**

In `renderConversationsList`, after reading `conversations` from the store, derive `const saved = conversations.filter((c) => !isTempConversation(c.id));` and use `saved` for the `length === 0` empty check, `projectGroup`, and `conversationGroups`. Keep the loading check on the raw list. Comment one line on why (the unsaved chat is the home state, it gets a row once saved).

- [ ] **Step 4: Run, expect PASS**

Run: `cd web && npx vitest run tests/unit/sidebar-unsaved-chat.test.ts tests/unit/sidebar-jobs.test.ts`
Expected: PASS.

### Task 2: E2E, existing specs, announcement, docs

**Files:**
- Test: `web/tests/e2e/chat/new-chat-home.spec.ts` (new)
- Modify: existing E2E specs whose row counts change (find with `grep -rn "conversation-item" web/tests/e2e`)
- Create: `announcements/2026-12-01-new-chat-home.md`
- Modify: the relevant `docs/features/` page (chat/sidebar) via docs-updater

- [ ] **Step 1: Write the E2E test**

`test('New Chat shows no active row until the first send')`: `goto('/')`, `appReady`, click `#new-chat-btn` → `.conversation-item.active` count 0 and no row with the default title; fill `#message-input`, click `#send-btn`, `serverReplySaved` → exactly one `.conversation-item.active`.

- [ ] **Step 2: Build and run**

Run: `make build > /tmp/build.log 2>&1; echo $?` then `E2E_PORT=8011 npx playwright test tests/e2e/chat/new-chat-home.spec.ts` (from `web/`). Expected: PASS.

- [ ] **Step 3: Fix row-count assumptions in existing specs**

Run the full E2E suite; for each failure caused by the missing temp row (e.g. `conversation-switch.spec.ts` expects 2 rows after a second New Chat), lower the count/index to match. Don't touch failures with other causes — debug those separately.

- [ ] **Step 4: Announcement**

Czech + English, same format as `announcements/2026-11-26-backup-model-note.md`: New Chat now opens a clean page; the chat appears in the list once you send the first message.

- [ ] **Step 5: Docs** — run the `docs-updater` agent for the sidebar/new-chat behaviour.

- [ ] **Step 6: Gate and commit**

`make lint` and `make test-all` (under `nice -n 10 caffeinate -i`), each logged and checked by exit code. Commit spec, plan, code, tests, announcement and docs by path: `feat(sidebar): hide the unsaved new chat until its first message`.
