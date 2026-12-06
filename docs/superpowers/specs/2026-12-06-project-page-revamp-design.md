# Project page revamp and project new-chat home - design

## Intent

Two gaps in Projects (Nov 2026), fixed together so they share one look:

1. **A new chat inside a project is indistinguishable** from any other new chat:
   the same "What's on your mind, Jiri?" greeting; only a small header link names
   the project. Jiri can't tell he is in one.
2. **The project page reads as a settings form**, not a $200/mo product: three
   equal pill buttons (Delete as loud as Share), a large always-open instructions
   textarea with a 4000-character counter, a stack of identical memory cards with
   "Fact" chips and lock icons, `6/60`-style limits everywhere, every section the
   same weight. The page should feel premium and set the bar for the rest of the
   app.

## Goals

- The empty project chat says which project it is in and what it starts out
  knowing (memories, documents, instructions).
- The project page has a clear hierarchy: who/what the project is → its chats →
  what Moneypenny knows. Starting a chat is the obvious action.
- One design that works on desktop and mobile (768px breakpoint), built from the
  app's own pieces and tokens, light and dark themes.

## Non-goals

- Recent project chats on the new-chat screen (the project page has them).
- Backend or API changes (everything shown is already in `ProjectResponse` /
  `ProjectDetailResponse`).
- Redesigning the Data page's memory/document rows. They may adopt the compact
  rows later; this change must not alter how the Data page looks.
- Project icons or colours chosen by the user (no such field exists).

## Anti-goals

- Suggested-prompt chips or example prompts anywhere.
- Losing any existing capability of the page (see "Keep" below).
- A second composer textarea on mobile (the iOS keyboard handling is tuned for
  the one composer; a second one would reopen that).
- Uneven vertical rhythm: one spacing token per stack, equal gaps around every
  divider.
- Dropping the liquid-glass surfaces for solid ones.

## Approaches

**New-chat screen data** (decided by Jiri): fetch `projects.get(id)` when the
screen renders, rather than adding counts to the projects list - the list only
refreshes when `projects_version` moves, which memory/document writes don't
bump, so counts there would go stale.

**Page layout** - three directions were mocked with real content:
A. *Workspace*: hero, then chats on the left and a "What Moneypenny knows"
   panel on the right; start a chat from the page.
B. *Tabs*: hero with a summary strip, then Chats | Knowledge tabs.
C. *Refined single column*: hero, chats, then one "What Moneypenny knows" card.

Jiri liked A and C and left the final call to Claude. **Decision: A on wide
screens, collapsing to C on narrow ones** - the same blocks in the same order,
only the arrangement changes, so desktop and mobile stay consistent. B hides
what the chat knows behind a tab, the opposite of the goal.

**Starting a chat from the page** (Claude's call): the mockups showed a
composer box at the top of the page. Instead the page shows **the app's real
composer at the bottom**, as on every chat screen, with the placeholder
"Start a chat in <name>…". Sending creates a chat in the project and opens it.
Reason: attachments, voice, model picker and the tuned mobile keyboard
behaviour come for free, and the composer sits where it always is.

## Design

### 1. Project new-chat home (`WelcomeMessage.ts`)

- `createWelcomeMessage()` checks the current conversation: when it has a
  `project_id` whose project is in the store, it renders the project variant;
  otherwise the plain greeting, unchanged (all current callers keep working).
- Project variant, centred, top to bottom:
  1. The project glyph (below) + project name, the name a link to
     `#/projects/<id>`.
  2. "Shared with <other members' names>" when shared (omitted otherwise).
  3. The greeting as today.
  4. After `projects.get(id)` returns: a stats line
     "14 memories · 3 documents" (zero parts omitted; singulars "1 memory",
     "1 document"), and the first line of the instructions, faded, clamped to
     two lines. With no memories, documents or instructions the stats line and
     instructions line are omitted.
- The fetch result is applied only while that element is still in the page
  (a fast switch away never paints over another view). A failed fetch leaves
  name + greeting and logs at warn.

### 2. Project page (`ProjectPage.ts`, `projects.css`)

**Width and grid.** The page may grow wider than the chat column on wide
screens (about 1040px max). A container query switches between:
- *wide* (two columns, roughly ≥ 880px of page width): chats on the left
  (flexible), the knowledge panel on the right (about 340px), both starting
  under the hero;
- *narrow*: one column - hero, chats, knowledge panel.

**Hero.**
- Glyph: the folder icon in a rounded tile with the brand gradient
  (`--color-brand-500` → `--color-purple-400`), the same glyph used on the
  new-chat home.
- Name as a large title (owner renames in place by clicking it, as today).
- Meta line: member avatars (initials circles, overlapping when several) +
  "Only you" / "Shared with Jana" · "N chats" · "last chat <relative>" (the
  newest of the user's loaded project chats; omitted with none -
  `project.updated_at` moves only on rename, instructions or membership, so it
  would mislead). For the
  owner the avatars + members text is a button that opens the share sheet (as
  the members line does today).
- Actions on the right (below the title on narrow): **Share** (owner only,
  `btn btn-secondary btn-sm`) and a **⋯** icon button opening the app's
  action sheet (`showActionSheet`) with Rename and Delete (owner) or Leave
  (member). Delete keeps its confirmation.
- No "New chat in this project" button: the composer is the action. The
  sidebar's New Chat still starts a project chat while the page is open.

**Composer on the project page.**
- The input area is visible on the project page (today it is hidden), with the
  placeholder "Start a chat in <name>…"; the normal placeholder returns on
  leaving the page.
- Sending from it creates a temp chat in this project (`createConversation(id)`)
  and continues the normal send. The typed text and any attached files must
  survive that switch (today `createConversation` restores an empty draft).
- Anonymous mode is unavailable here, as in any project chat.
- Unsent text is a draft of its own, keyed by the project (a `project:<id>`
  slot in the existing draft storage): it survives leaving the page and
  reloads and comes back on return. On send, or on the sidebar's New Chat while
  the page is open, it moves into the new project chat - winning over a reused
  empty chat's stale draft - and the project slot is cleared.

**Chats** (left / first).
- Section header: icon + "Chats" + a quiet count. The sidebar's own rows
  (`projectConversationRows`) with their hover and swipe actions, recency
  groups, and "Show more" as today.
- Empty: the shared `EmptyState` (compact) - "No chats yet. Start one below."

**What Moneypenny knows** (right / after chats). One raised card with a small
uppercase eyebrow "What Moneypenny knows" and three sub-sections separated by
hairlines (equal spacing above and below each):
- *Instructions*: the text shown read-only, clamped to ~4 lines with "Show
  more". **Edit** turns it into an auto-growing textarea with Save and Cancel
  (`btn-sm`); the character counter appears only while editing and only once
  past 80% of the limit. Empty: one line "No instructions yet" + **Add**.
- *Memory*: a quiet list - one line of text per memory (wrapping), a small
  bullet, the author's name muted when shared. Today's row actions keep
  working - protect (lock), history (the version before the last change, with
  restore-previous) and delete - shown on hover on desktop, muted-but-visible
  on touch. The Protected state and the "Until <date>" badge stay visible; the
  type chip and the age label are dropped from this list. Show the first 5,
  then "Show all N". Empty: one line explaining memory fills in from
  the project's chats.
- *Documents*: rows with a small icon tile, the name, and muted size/date; the
  existing open/delete actions. Empty: one line ("Ask Moneypenny to keep a
  document you share in a chat.").
- Limits are hidden until a section passes 80% of its limit, then shown as
  "54 of 60".
- *Recently deleted*: one disclosure at the bottom of the card
  ("Recently deleted (3)") holding the deleted memories and documents with
  Restore, collapsed by default; absent when empty.

**Keep.** Everything the page can do today stays reachable: rename in place,
share sheet, delete/leave, chat row actions, more chats, instructions save,
memory protect/history/restore-previous/delete, document open/delete,
restore deleted.

### Instrumentation

No new log line (Claude's call): it displays existing data, has no tunable and
no model cost; the extra GET per project new chat is in the request logs.

## Testing

- TDD component/unit tests: the welcome's project variant (name, members,
  stats wording and zero parts, plain greeting outside projects, late response
  after removal ignored); the page's hero, ⋯ actions, instructions view/edit,
  memory "Show all", hidden-until-80% limits, recently-deleted disclosure.
- Sending from the project page's composer creates a project chat and keeps the
  text and files (unit + E2E in `projects.spec.ts`).
- Update existing project tests that click "New chat in this project".
- Visual: `projects.visual.ts` desktop + mobile, plus the new-chat home in a
  project; screenshot light and dark, desktop and 390px, and check vertical
  rhythm; regenerate darwin and Linux baselines.

## Ships with

- A What's new announcement (Czech + English) for the family.
- `docs/features/projects.md` UI section updated.

## Left to the builder

- Exact breakpoints, widths and spacing tokens; whether the wide grid is a
  container or media query.
- How the compact memory/document rows are produced (a variant option on the
  shared renderers, or project-only renderers calling the same callbacks) - as
  long as the Data page is unchanged.
- Avatar colours, the relative-time helper (reuse the sidebar's).
