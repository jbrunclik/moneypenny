# UI/UX Patterns

Standard interaction and visual patterns used across the app. Follow these when building new features to maintain consistency.

## Page/Section Layout

### Feature Landing Page (Programs List, Agents)

Every feature's main page follows the same header structure:

```
┌────────────────────────────────────────────┐
│  [Icon] Feature Title      [+ New Thing]   │
│────────────────────────────────────────────│
│                                            │
│  [Card]  [Card]  [Card]                    │
│                                            │
└────────────────────────────────────────────┘
```

- **Width**: the chat column (`max-width: var(--message-max-width)`) with `width: 100%` - as
  a flex child of `#messages` a page without it shrink-wraps its content and squeezes the
  header actions against the title
- **Title row**: Feature icon (SVG, accent color) + `h2` (display face, 600, `--text-primary`;
  no gradient text) + action buttons (right-aligned, pill-shaped)
- **Action button**: Accent background, white text, `PLUS_ICON` + label (e.g., "New Program", "New Agent")
- **Cards**: Grid layout with `auto-fill, minmax(280px, 1fr)`, single column on mobile as
  `minmax(0, 1fr)`, never a bare `1fr`: a `1fr` track can't shrink below the card's
  min-content, so a no-wrap (ellipsized) name or meta line widens the card past the phone
  screen instead of truncating (Sports, Nov 2026). `web/tests/e2e/mobile-overflow.spec.ts`
  loads each page at 375px with long text and fails on anything sticking out - add new pages there
- **Empty state**: `createEmptyState()` (`components/EmptyState.ts`, styles in
  `empty-state.css`) - tinted 44px icon, title, muted hint and the ONE create button (the
  header button is not rendered while the list is empty). `variant: 'success'` for an
  "all clear", `compact: true` for an empty section inside a page. Don't hand-roll one.

**Reference**: `AgentsPage.ts`

Redesigned pages (Dec 2026: Planner, Sports, Language) have no title row or cards: the title
and the create button are in the top bar (`.chat-header-title`, `.chat-header-create`, only an
icon on phones), and the page is `createPage()` (`components/PageParts.ts`, `page.css`) with
rows between hairlines (`.page-list`, `.page-row`). `createLoadingLine()` and
`createErrorLine(title, message, onRetry)` are its loading and error states; what is already on
screen stays.

### Empty Conversation (Welcome)

`WelcomeMessage.ts`: the day, a greeting by first name and time of day, and "Continue ·
{last chat}". With a calendar or task list connected the day line opens the Planner and says
what is on now or next (`utils/planner-summary.ts`, from the cached dashboard; it loads once
per 5 minutes). `initWelcome` redraws it as the user, chats or calendar arrive.
On desktop the message box is lifted with a transform to stand near the middle
(`.main:has(.welcome-message) .input-area`, `--welcome-composer-lift-px`), the welcome sits on
top of it using the same sum plus `--composer-height`, and the bar above is hidden. The box
is in place at once on New Chat (while it glided up, a press on Send could end beside the
button: no click, nothing sent) and slides down when the first message replaces the welcome: transform only, so
`composer-height.ts` and scroll anchoring are unaffected. Phones keep the box at the bottom
(keyboard geometry) and the greeting in the upper part. No suggestion chips. Screenshots:
`pageSettled` (`tests/e2e/waits.ts`) writes a fixed day and "afternoon".

### Detail View Header (Program Chat, Agent Conversation)

`renderChatHeader()` (`ChatHeader.ts`) fills the same floating top bar every page has: back to
the list, the name, and the More menu. The menu holds what the chat has gathered
(`chatInfoActions()` in `core/chat-info.ts`: schedules, facts, shortened history), the
chat's own actions, and its cost as a note.

**Reference**: `core/program-header.ts`, `core/agent-header.ts`

### Don't Make Anything Sticky Inside a Glass Panel

A `position: sticky` element makes content scroll *underneath* it, which only
reads correctly if the element is **opaque**. On a translucent glass surface it
cannot be:

- **Transparent** — the rows underneath read straight through it. The sidebar's
  date headings shipped this way and the pinned "TODAY" rendered on top of the
  row passing beneath it.
- **A fixed opaque color** — it cannot track the surface. `--glass-bg-sidebar` is
  50% tint + 50% of whatever sits behind the panel, so the composite moves with
  the content: measured `rgb(25,25,28)` over an empty chat and `rgb(38,38,41)`
  over a text-heavy one. Any single color is a visible rectangle somewhere — and
  because the fill is inset from the panel's edges, both of its vertical edges
  show.
- **Its own `backdrop-filter`** — its backdrop is the panel's own list content,
  so the blur smears the rows into a contour.

There is also a geometry trap: a sticky child can't be positioned outside its
containing block, so **any `padding-top` on the scroll container** leaves a strip
at the top of the scroll port the sticky element can never cover, with rows
scrolling through it in the open.

So: inside a glass panel, let section headings scroll away with the list. They
need no fill, so nothing can mismatch. If a heading genuinely must stay visible,
put it in its own strip *outside* the scrolling element so no rows ever pass
behind it — don't reach for `position: sticky`.

Sticky is fine on the **opaque** surfaces above (`var(--bg-secondary)`).

**Reference**: `.conversation-group-label` in `sidebar.css`

## Cards

### Feature Cards (Program Cards, Agent Cards)

Cards are clickable containers that navigate to a detail view:

- **Structure**: Icon/emoji + name + action buttons (right side)
- **Hover**: `border-color: var(--accent)`, `box-shadow: 0 4px 12px`, `translateY(-2px)`
- **Cursor**: `pointer` on the whole card
- **Actions**: Use `btn-icon` class (grey bg, border, icon-only or icon+label)
  - Primary action (Continue/Run): `PLAY_ICON` + label
  - Destructive action (Delete): `DELETE_ICON`, hover turns red
- **Click handling**: Card click = navigate; action button clicks use `stopPropagation()`

**Reference**: `agents.css` (`.agent-card`, `.btn-icon`)

**An icon beside text needs a flex box of its own.** `createIconElement` wraps the SVG in a
plain span: without `display: inline-flex` the SVG sits on the text's baseline, 1.5-3px too
high, even when the row around it is `align-items: center`. The same goes for a `.btn`
holding an icon: only `.btn-primary` is flex by itself (Dec 22 2026: the folder icon by a
project's name, and the Move buttons of the chat selection).

**Details joined by "·" that may wrap.** Give every part a dot before it, pull the row left by
the dot's width and cut that strip off with `clip-path` (`.knowledge-meta`, the planner's
`.planner-item-source`): the first part of every line loses its dot, so none starts with one.

**Dates, times and numbers are British English everywhere** ("Wed 25 Dec", "09:05",
"4,197.50 Kč"): `utils/relative-time.ts`, or `'en-GB'` when no helper fits. The browser's own
locale (`undefined`) mixed "12:00 PM" and "Dec 25" into a page that says "25 Dec".

`web/tests/e2e/layout-details.spec.ts` measures these: fonts, edges, icons level with their text,
nothing cut on a phone.

### Button Styles on Cards

| Type | Class | Style | Use |
|------|-------|-------|-----|
| Primary action | `btn-icon` + specific class | Grey bg, border | Continue, Run, Edit |
| Destructive | `btn-icon` + delete class | Grey bg, red on hover | Delete |
| Header action | Feature-specific | Accent bg, white text | New agent |

## Modals and Dialogs

### Confirmation Dialog

Use `showConfirm()` from `Modal.ts` for destructive actions:

```typescript
const confirmed = await showConfirm({
  title: 'Delete program?',
  subject: 'Push-ups',  // In bold before the message
  message: ' and all its training data will be deleted for good.',
  confirmLabel: 'Delete program',
  danger: true,  // Red button; `quiet: true` is red words, for what can be undone
});
```

The title asks, the button repeats the verb. `quiet` is for a step the user can take back
(move to trash, log out); `danger` for one that is final.

Never use browser `confirm()` or `alert()`.

### Form dialogs (New program, quick actions)

`openDialog({ id, title, body, footer, className, onClose })` (`components/Dialog.ts`) is the one
frame for a dialog with a form: centred on desktop, the bottom sheet on phones. It owns Escape, the
click outside, the focus and its return. `show()` swaps what is in it in place (a list and
its item's form). Fields come from `form.css`: `.field`, `.field-label` (always visible, no
placeholder instead of it), `.field-hint`, `.field-input`, `.field-error`; buttons go in the
footer, Cancel before the action, a Delete first with `.dialog-footer-aside`.
While more of the body is below its visible end, the panel carries `.dialog-more-below`: the
body fades out over its last 16px and a `--glass-rule` hairline sits over the footer, so a field
the footer cuts reads as continuing (Dec 20 2026). A form sheet on a phone may grow to just under
the status bar; on desktop, to the window less 48px.

**Reference**: `NewProgramDialog.ts`, `QuickActionsEditor.ts`

## Navigation

### Sidebar

From 960px an inset glass panel, level with the floating top bar; below that (phones and an
upright tablet) a drawer (`SIDEBAR_DRAWER_BELOW_PX`). The open drawer holds the focus: the
page behind is `inert`, the drawer takes the focus as a whole (no keyboard on a phone),
Escape closes it after any popup in it, and focus goes back to the menu button. Closed, it
is `visibility: hidden` (out of the tab order), flipped after the slide so closing still
animates; a swipe-open drag shows it with `.dragging` (Dec 2026).
Top to bottom: brand with search and New chat, the list (places, projects, chats), the
user menu. The chats get the height: full-width rows for the places left room for five
chats on a phone (Dec 2026).

- **Places** (`#sidebar-nav`, `.nav-entry`): planner, agents, sports and language, an icon
  over its name in one row. They are the list's first row and scroll away with the chats;
  search results, the archive and the trash don't draw them; selection mode dims them in place. Badges sit on
  the icon's corners, never beside the label, which they once cut to "A...".
- **Search** (`#search-container`) is an icon over the real input, so a tap focuses it
  directly (iOS opens the keyboard only then). While search is on it takes the brand's
  place; New chat stays, because results stay open after a pick.
- **Open place, project or chat**: `--accent-muted`; projects and chats add a 3px accent
  mark on the edge. Nothing else in the sidebar is tinted, so it is the only highlight.
- **Projects** fold under their heading (`sidebar_projects_folded`, per device). Folded,
  the heading carries the unread dot.
- **Chat rows**: hovering shows one More button where the time is; the time keeps its room,
  so the title never changes width. More opens every action in a menu beside the button
  (`showActionSheet` with `anchor`); phones swipe and get the bottom sheet. Tests pick an
  action with `rowAction()` from `web/tests/e2e/row-menu.ts`.

### Sidebar Conversation List Invariants

The sidebar renders `store.conversations` in array order and derives date-group
labels ("Today", "Yesterday") from adjacent-item transitions, so the array MUST
stay sorted by `updated_at` desc after every mutation (Aug 2026 bug class):

- Never update `updated_at` in place — go through the store helpers
  (`insertSortedByUpdatedAt` for activity/adds, `appendSortedByUpdatedAt` for
  pagination, which keeps server page order on equal timestamps).
  `updateConversation` re-sorts automatically when `updated_at` changes.
- User-visible activity (message send) must bump optimistically via
  `bumpConversationActivity(id, preview)` — waiting for the sync poll leaves
  the row parked in its old date group for up to 60s.
- Relative-time labels are computed at render time; `initSidebarTimeRefresh()`
  (visibility-gated, 60s) keeps them fresh. The F3 string-compare cache makes
  no-op renders free — never patch sidebar DOM directly, always re-render
  through `renderConversationsList()`.
- Any change that alters what the sidebar shows right after a send (previews,
  timestamps) changes EVERY screenshot containing the sidebar — regenerate
  both Linux (dispatch workflow) and Darwin (local) visual baselines.

### Deep Links

All features use hash-based routing (`#/feature` and `#/feature/{id}`):

- Parse in `deeplink.ts` with `parseHash()`
- Set programmatically via a per-feature setter (`setPlannerHash()`, `setSportsHash()`, `setConversationHash()`, ...) with the `isIgnoringHashChange` guard
- Handle in `handleDeepLinkNavigation()` and initial route loading in `openInitialRoute()` (`core/startup/initial-route.ts`)
- Always support both list view (`#/sports`) and detail view (`#/sports/pushups`)

### View Transitions

When navigating between views:

1. Set navigation token (`store.startNavigation()`) for race condition prevention
2. Clean up previous view (streaming, scroll listeners, banners)
3. Update store state flags
4. Set hash
5. Show loading state
6. Fetch data
7. Verify navigation token still valid before rendering
8. Render and restore UI state (scroll, focus)

## Cost Tracking

Cost tracking is built into the messaging system and works for all conversation types:

- **Per-conversation**: `#conversation-cost` element, updated via `updateConversationCost(convId)`
- **Monthly total**: in Cost history only; the sidebar shows no amount
- **Persistence**: Costs survive conversation resets (stored in `message_costs` table by `user_id`)
- **Display**: Call `updateConversationCost(convId)` when loading a conversation

## Emoji Picker

`createEmojiField(initial, suggestions)` (`components/emoji-field.ts`): a field that takes any
typed or pasted emoji (the first one counts) and opens a grid of suggestions on focus.

## Loading States

- **Page loading**: `createLoadingLine()` (spinner + what is loading)
- **Button loading**: Disable button, optionally show spinner
- **Skeleton**: Not currently used, but consider for card grids

## Accessibility

All interactive elements need:

- `:focus-visible` outline: `3px solid var(--accent)`, `outline-offset: 2px`
- `title` attributes on icon-only buttons
- `role="dialog"` + `aria-modal="true"` on modals
- Keyboard navigation (Escape closes modals/popovers)

## Mobile (768px breakpoint)

- Title rows stack vertically (`flex-direction: column`)
- Action buttons go full-width
- Card grids become single-column
- Reduced padding (`space-4` → `space-3`)
- `prefers-reduced-motion`: disable `transform` animations and spinners

## Toast Notifications

Use `toast` from `Toast.ts` for user feedback:

```typescript
toast.success('Program created.');
toast.error('Failed to delete program.');
```

Keep messages short (under 50 chars). Use for confirmation of actions and error feedback.
Toasts stand above the message box. A reply that failed is not a toast: the note with Retry
goes under its question (`components/messages/reply-failed.ts`), and falls back to a toast
only when another chat is open.

## Action Sheet

`showActionSheet(title, actions, { note, anchor })`: a bottom sheet with its title and a
close button on phones, a menu beside `anchor` on desktop (under the whole top bar when the
button is in it). Order: what it holds, what you can do, then Archive and trash, divided by
`startsGroup`. No Cancel row.
