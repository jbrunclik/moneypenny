# Project Page Revamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A premium project page (hero, chats, "What Moneypenny knows" card, the
real composer) and a project-aware new-chat home.

**Architecture:** Frontend only. `WelcomeMessage.ts` gains a project variant that
fetches `projects.get(id)`. The project page is rebuilt from today's pieces:
`ProjectPage.ts` keeps assembly and the hero, a new `project-knowledge.ts` holds
the knowledge card, reusing `renderMemoriesSection` (new `compact` option),
`renderDocumentsSections` and `renderDeletedMemoriesSection`. The project page
shows the composer; unsent text lives in a `project:<id>` draft slot.

**Tech Stack:** TypeScript (strict), Vite, Zustand, Vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-project-page-revamp-design.md`

## Global Constraints

- No backend, schema or OpenAPI change.
- The Data page (`KVStorePage`) must look and behave exactly as today; its tests stay green unchanged.
- No suggested-prompt chips anywhere.
- Reuse app pieces: `btn btn-secondary btn-sm`, `btn btn-primary btn-sm`, `createEmptyState({ compact: true })`, `showActionSheet`, `createIconElement`/`setIcon`, CSS tokens only (no raw colours except via existing variables); glass surfaces stay.
- Copy (verbatim): placeholder `Start a chat in <name>…`; eyebrow `What Moneypenny knows`; stats `N memories` / `1 memory`, `N documents` / `1 document`, joined by ` · `; members `Only you` / `Shared with <names>`; meta `N chats` / `1 chat`, `last chat <relative>`; limit `<n> of <limit>`; disclosure `Recently deleted (<n>)`; instructions empty `No instructions yet`; chats empty title `No chats yet`, hint `Start one below.`
- Limits hidden until count > 0.8 × limit (`PROJECT_LIMIT_SHOW_RATIO = 0.8` in `web/src/constants.ts`).
- Memory list shows the first `PROJECT_MEMORY_PREVIEW_COUNT = 5` (constants.ts), then `Show all N`.
- Every UI change checked desktop and 390px, light and dark; equal spacing above/below every hairline.
- Heavy commands under `nice -n 10`; E2E on its own port (`E2E_PORT=8011`); `make build` before Playwright.
- Conventional Commits; stage explicit paths only.

## Review Focus

1. **Fast switch away while the welcome's fetch is in flight** → the late response must not paint into another view (Task 1 test `ignores a late response after the welcome left the page`).
2. **Send from the project page with attached files and an existing unsaved project chat** → text and files land in one new project chat; no second empty chat left behind (Task 3 test `sending keeps the files and replaces the unsaved project chat`).
3. **Sidebar New Chat while text is typed on the project page** → the text moves into the new project chat and the project slot empties (Task 2 test `New Chat carries the project draft into the chat`).
4. **Member (non-owner) of a shared project** → no Share, ⋯ offers Leave only; avatars list every member (Task 4 test `a member gets Leave in the menu and no Share`).
5. **Empty project** (no chats, no memory, no documents, no instructions) → welcome shows name + greeting only; page shows the chats empty state and one-line empties, no stray hairlines (Task 1 `omits the stats line for an empty project`, Task 5 `an empty project shows one-line empties`).

---

### Task 1: Project glyph and the project new-chat home

**Files:**
- Create: `web/src/components/project-glyph.ts`
- Modify: `web/src/components/WelcomeMessage.ts`
- Modify: `web/src/styles/components/messages.css` (welcome variant), `web/src/styles/components/projects.css` (glyph)
- Modify: `web/src/constants.ts` (no new values here; see Task 5)
- Test: `web/tests/component/welcome-message.test.ts`

**Interfaces:**
- Produces: `createProjectGlyph(size: 'sm' | 'lg'): HTMLSpanElement` (class `project-glyph project-glyph--<size>`, folder icon on the brand gradient `--color-brand-500 → --color-purple-400`); `formatProjectStats(memories: number, documents: number): string` (exported from `WelcomeMessage.ts`, `''` when both zero); `membersText(project: Project, selfId: string | undefined): string` exported from `project-glyph.ts` (`Only you` / `Shared with <other names>`), used by Task 4 too.
- `createWelcomeMessage(): HTMLDivElement` keeps its signature.

- [ ] **Step 1: Write the failing tests** in `welcome-message.test.ts` (mock `@/api/projects` `projects.get`):
  - `shows the project name, link and members in a project chat`: store has `currentConversation = { id: 'temp-1', project_id: 'p1' }`, project `p1` `GT Grade Indoor`, shared with `Jana` → `.welcome-project-name` text `GT Grade Indoor`, `href` `#/projects/p1`, `.welcome-project-members` text `Shared with Jana`, `h2` still the greeting.
  - `fills the stats and instructions once the project loads`: detail with 14 memories, 3 documents, instructions `First line\nSecond` → after `await flushPromises()` `.welcome-project-stats` = `14 memories · 3 documents`, `.welcome-project-instructions` = `First line`.
  - `formatProjectStats`: `(1,0)` → `1 memory`; `(0,1)` → `1 document`; `(0,0)` → `''`.
  - `omits the stats line for an empty project`: 0/0/'' → neither `.welcome-project-stats` nor `.welcome-project-instructions` exists.
  - `ignores a late response after the welcome left the page`: element never attached / removed before the promise resolves → no stats added, no error.
  - `keeps the plain greeting outside projects` and `keeps the plain greeting when the project is not in the store`.
  - `shows name and greeting when the fetch fails` (rejects) → no stats, `log.warn` called.
- [ ] **Step 2:** `cd web && npx vitest run tests/component/welcome-message.test.ts` → FAIL (classes missing).
- [ ] **Step 3: Implement.** `createWelcomeMessage` reads `currentConversation?.project_id` and the store project; plain path unchanged. Project path builds glyph (`sm`) + name link + members + `h2` + an empty slot; `void projects.get(id).then(fill)` where `fill` returns early unless `welcome.isConnected`. Instructions line = first non-blank line, CSS `-webkit-line-clamp: 2`. Centered column; name `--font-size-lg`, members/stats `--text-muted`, instructions `--text-secondary` italic-free, faded.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5: Commit** `feat(projects): the new-chat screen in a project shows the project`.

### Task 2: The project draft slot

**Files:**
- Modify: `web/src/utils/conversation-id.ts`, `web/src/components/MessageInput.ts:333-384`, `web/src/core/projects.ts` (`enterProjectView`), `web/src/core/conversation.ts` (`createConversation`, `reuseEmptyConversation`)
- Test: `web/tests/unit/project-draft.test.ts` (create)

**Interfaces:**
- Produces: `projectDraftKey(projectId: string): string` → `` `project:${projectId}` ``; `carryProjectDraft(projectId: string, toConvId: string): void` in `core/conversation.ts` (moves a non-empty slot onto the target's draft, overwriting it, and clears the slot; no-op when empty).
- `saveDraftNow` owner = `loadingDraftOwnerId ?? currentConversation?.id ?? (isProjectView && activeProjectId ? projectDraftKey(activeProjectId) : undefined)`.

- [ ] **Step 1: Failing tests:**
  - `typing on the project page saves to the project slot`: project view `p1`, no current conversation, type `hello` and fire the debounce → `getConversationDraft('project:p1') === 'hello'`.
  - `the project page shows its draft again on return`: slot preset → after `navigateToProject('p1')` the composer value is the slot.
  - `New Chat carries the project draft into the chat`: slot `plan the fit`, project view, `createConversation('p1')` → composer shows `plan the fit`, the new temp chat's draft is it, slot is `''`.
  - `a carried draft wins over a reused chat's stale draft`: reusable empty project chat with draft `old`, slot `new` → after reuse, that chat's draft is `new`.
  - `no slot, no change`: empty slot → reused chat keeps `old`.
- [ ] **Step 2:** `cd web && npx vitest run tests/unit/project-draft.test.ts` → FAIL.
- [ ] **Step 3: Implement** as in Interfaces; `enterProjectView` calls `restoreDraftForConversation(projectDraftKey(id))`; `createConversation` calls `carryProjectDraft` (when `isProjectView && projectId`) before reuse/creation so the switch-in restore shows it.
- [ ] **Step 4:** rerun; also `npx vitest run tests/unit/new-chat-dedupe.test.ts tests/unit/projects.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(projects): text typed on a project page is kept for the project`.

### Task 3: The composer on the project page

**Files:**
- Modify: `web/src/core/projects.ts` (`enterProjectView`, `leaveProjectView`), `web/src/core/messaging.ts:397-400`, `web/src/core/conversation.ts` (`createConversation` options), `web/src/components/MessageInput.ts` (placeholder setter)
- Test: `web/tests/unit/project-composer.test.ts` (create); `web/tests/e2e/projects.spec.ts`

**Interfaces:**
- Consumes: `projectDraftKey`, `carryProjectDraft` (Task 2).
- Produces: `setComposerPlaceholder(text: string | null): void` in `MessageInput.ts` (`null` restores the shell's default, read once from the attribute at init); `createConversation(projectId?: string | null, options?: { reuseEmpty?: boolean }): void` (default `reuseEmpty: true`; `false` removes any unsaved `temp-` chat of that project from the store, then creates a new one).

- [ ] **Step 1: Failing tests (unit):**
  - `the project page shows the composer with the project placeholder`: after `navigateToProject` `.input-area` lacks `hidden`, placeholder `Start a chat in Home…`; after `leaveProjectView()` placeholder back to the default.
  - `sending from the project page starts a chat in the project`: type, `sendMessage()` → current conversation is a temp chat with `project_id: 'p1'`, the API send got the text.
  - `sending keeps the files and replaces the unsaved project chat`: an unsaved `temp-old` project chat exists and one pending file → after send exactly one temp project chat, not `temp-old`; the request carried the file.
  - `the anonymous toggle stays off on the project page`.
- [ ] **Step 2:** `cd web && npx vitest run tests/unit/project-composer.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `enterProjectView` stops hiding the input area (keep hiding the scroll button and resetting anonymous), sets the placeholder; `leaveProjectView` resets it. In `sendMessage`, when no current conversation and `isProjectView`, call `createConversation(activeProjectId, { reuseEmpty: false })` (synchronous: the reuse path switches in asynchronously).
- [ ] **Step 4: E2E.** In `projects.spec.ts` replace the three `.project-new-chat` clicks: test `a chat started on a project page lives in the project` types into `#message-input` on the page and sends; the New Chat-returns test uses the sidebar's New Chat. Add `text typed on the project page comes back after a reload`.
- [ ] **Step 5:** unit rerun PASS; `nice -n 10 make build > /tmp/build.log 2>&1; echo $?` → 0; `E2E_PORT=8011 npx playwright test tests/e2e/projects.spec.ts` (from `web/`) → PASS desktop + mobile.
- [ ] **Step 6: Commit** `feat(projects): start a chat from the project page's composer`.

### Task 4: The hero

**Files:**
- Modify: `web/src/components/ProjectPage.ts` (`renderHeader`, `renderName`, `renderMembers`, `ProjectPageCallbacks`), `web/src/core/projects.ts` (`pageCallbacks`), `web/src/styles/components/projects.css`
- Test: `web/tests/unit/projects.test.ts` (update), `web/tests/component/project-page.test.ts` (create)

**Interfaces:**
- Consumes: `createProjectGlyph('lg')`, `membersText` (Task 1); `showActionSheet(title, actions)`.
- Produces: hero DOM classes `project-hero`, `project-hero-meta`, `project-avatars` (`project-avatar` initials, max 4 + `+N`), `project-share` (owner), `project-more` (⋯, `aria-label="More actions"`). Sheet actions: owner `Rename` (EDIT_ICON) and `Delete` (DELETE_ICON, `danger`); member `Leave` (LOGOUT_ICON, `danger`). `onNewChat` removed from `ProjectPageCallbacks` and its button deleted.

- [ ] **Step 1: Failing tests:**
  - component `the hero shows glyph, name, avatars and meta`: owner, 2 chats, newest `updated_at` 2h ago → `.project-hero-meta` contains `Only you`, `2 chats`, `last chat 2h ago` (use the sidebar's relative-time helper's output format), one `.project-avatar` `JB`.
  - `meta omits last chat with no chats` and says `1 chat` for one.
  - unit (update existing): `deletes the project…` and `the Rename button…` now click `.project-more` then the sheet's `Delete` / `Rename`; `offers Leave…` → `a member gets Leave in the menu and no Share` (sheet labels `['Leave']`, no `.project-share`).
  - `there is no New chat button`: `.project-new-chat` absent.
- [ ] **Step 2:** `cd web && npx vitest run tests/unit/projects.test.ts tests/component/project-page.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Title `--font-size-2xl`-ish (largest existing heading token), weight 650; owner's avatars + members text stays the share button (`project-members-btn`). Actions row wraps under the title below 768px.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5: Commit** `feat(projects): a project page hero with a quieter action menu`.

### Task 5: What Moneypenny knows

**Files:**
- Create: `web/src/components/project-knowledge.ts`
- Modify: `web/src/components/ProjectPage.ts` (move `renderInstructionsSection` out; assemble), `web/src/components/KVStorePage.ts` (`MemoriesSectionOptions.compact`, `renderMemoryMeta`), `web/src/constants.ts`, `web/src/styles/components/projects.css`
- Test: `web/tests/component/project-knowledge.test.ts` (create), `web/tests/unit/projects.test.ts` (instructions + recently deleted cases), `web/tests/component/kv-store-page.test.ts` (unchanged, must pass)

**Interfaces:**
- Consumes: `renderMemoriesSection(memories, callbacks, { limit, emptyHint, authors, compact: true })`, `renderDocumentsSections`, `renderDeletedMemoriesSection`, `sectionTitle`.
- Produces: `renderProjectKnowledge(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLElement` (class `project-knowledge`); `limitLabel(count: number, limit: number): string` (`''` until `count > PROJECT_LIMIT_SHOW_RATIO * limit`, else `` `${count} of ${limit}` ``); constants `PROJECT_LIMIT_SHOW_RATIO = 0.8`, `PROJECT_MEMORY_PREVIEW_COUNT = 5`. `compact: true` drops the category chip and the age from `renderMemoryMeta`; Protected and Until badges, author, history, protect and delete stay.

- [ ] **Step 1: Failing tests:**
  - `limitLabel`: `(48,60)` → `''`; `(49,60)` → `49 of 60`.
  - `instructions read-only, Edit opens the editor`: `.project-instructions-text` shows the text; click `Edit` → `.project-instructions-input` with the text, `Save`/`Cancel`; Cancel restores read view unchanged; Save calls `onSaveInstructions(newText)` and returns to read view with it.
  - `the counter shows only near the limit while editing`: limit 100, 50 chars → no `.project-instructions-count` text; 81 chars → `81 of 100`.
  - `no instructions shows Add`: `No instructions yet` + `Add` opens the editor empty.
  - `memory shows five, then Show all`: 7 memories → 5 `.memory-item` visible, button `Show all 7` reveals 7.
  - `compact memory rows drop the type chip and age but keep Protected and Until`: no `.memory-category`, no `.memory-time`; protected memory has `.memory-protected-badge`; `valid_until` has `.memory-until-badge`.
  - `recently deleted is one collapsed disclosure`: 2 deleted memories + 1 deleted document → `<details class="project-deleted">` closed, summary `Recently deleted (3)`, restore still calls the callback; absent when none.
  - `an empty project shows one-line empties`: no instructions/memory/documents → three one-line empties, eyebrow `What Moneypenny knows`.
  - Update `saves the instructions on blur` in `projects.test.ts` → `saves the instructions with Save`; update E2E `the project instructions save on blur` the same way.
- [ ] **Step 2:** `cd web && npx vitest run tests/component/project-knowledge.test.ts tests/unit/projects.test.ts tests/component/kv-store-page.test.ts` → FAIL (new), kv-store-page PASS.
- [ ] **Step 3: Implement.** One raised card (`--bg-secondary`, `--border-light`, `--radius-lg`), eyebrow, three sub-sections with hairlines and one spacing token; sub-section headers are `sectionTitle` with `limitLabel`. Read view clamps 4 lines with `Show more`. Editor auto-grows; Save → `btn btn-primary btn-sm`, Cancel → `btn btn-secondary btn-sm`. Memory row actions visible on hover (desktop), muted-visible under `(hover: none)`.
- [ ] **Step 4:** rerun → PASS.
- [ ] **Step 5: Commit** `feat(projects): one card shows what Moneypenny knows in a project`.

### Task 6: Layout, chats section and visuals

**Files:**
- Modify: `web/src/components/ProjectPage.ts` (`renderProjectPage`, `renderProjectChats` empty state), `web/src/styles/components/projects.css`, `web/tests/visual/projects.visual.ts` (+ snapshots)
- Test: `web/tests/component/project-page.test.ts`, visual

**Interfaces:**
- Consumes: hero (Task 4), `renderProjectKnowledge` (Task 5).
- Produces: `.project-page` = hero + `.project-layout` (`.project-chats`, `.project-knowledge`). Page max-width ~1040px (overrides `.kv-store`'s chat-column width only for `.project-page`); container query on `.project-page`: two columns (`minmax(0,1fr) 340px`, gap `--space-8`) at ≥ 880px, one column below. `watchProjectChats` keeps replacing `.project-page .project-chats`.

- [ ] **Step 1: Failing tests:** `chats come before knowledge in the DOM`; `no chats shows the compact empty state` (`No chats yet` / `Start one below.`).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; recency group labels lighter (`--text-muted`, no long rule).
- [ ] **Step 4: Visual.** Add cases to `projects.visual.ts`: the page with knowledge filled (desktop + mobile) and the in-project new-chat home (desktop + mobile). `nice -n 10 make build`, then `npx playwright test tests/visual/projects.visual.ts --update-snapshots` (darwin). Open every PNG: check hierarchy, hairline spacing, wrapping at 390px; then light theme (toggle `data-theme="light"`) and dark by hand in `make dev` on a real project.
- [ ] **Step 5: Commit** `feat(projects): a two-column project page that stacks on mobile` (with darwin baselines).

### Task 7: Ship

**Files:**
- Create: `announcements/2026-12-06-project-page.md` (Czech + English, family voice: the new page, starting a chat from it, the new-chat screen naming the project)
- Modify: `docs/features/projects.md` UI section (via `docs-updater` agent)

- [ ] **Step 1:** write the announcement following an existing one in `announcements/`.
- [ ] **Step 2:** run the `docs-updater` agent with the spec and the commits.
- [ ] **Step 3:** `superpowers:requesting-code-review` on the branch; fix findings.
- [ ] **Step 4:** `caffeinate -i nice -n 10 make pre-commit > /tmp/precommit.log 2>&1; echo $?` → 0.
- [ ] **Step 5:** Commit announcement + docs; Linux baselines via `/regen-baselines` after push.
