# UI/UX Patterns

Standard interaction and visual patterns used across the app. Follow these when building new features to maintain consistency.

## Page/Section Layout

### Feature Landing Page (Programs List, Command Center)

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

**Reference**: `CommandCenter.ts` (agents), `SportsDashboard.ts` (sports)

### Empty Conversation (Welcome)

`WelcomeMessage.ts`: the day, a greeting by first name and time of day, and "Continue ·
{last chat}". With a calendar or task list connected the day line opens the Planner and says
what is on now or next (`utils/planner-summary.ts`, from the cached dashboard; it loads once
per 5 minutes). `initWelcome` redraws it as the user, chats or calendar arrive.
On desktop the message box is lifted with a transform to stand near the middle
(`.main:has(.welcome-message) .input-area`, `--welcome-composer-lift-px`), the welcome sits on
top of it using the same sum plus `--composer-height`, and the bar above is hidden. The box
slides down when the first message replaces the welcome: transform only, so
`composer-height.ts` and scroll anchoring are unaffected. Phones keep the box at the bottom
(keyboard geometry) and the greeting in the upper part. No suggestion chips. Screenshots:
`pageSettled` (`tests/e2e/waits.ts`) writes a fixed day and "afternoon".

### Detail View Header (Program Chat, Agent Conversation)

When drilling into a specific item's conversation/detail view, add a sticky header:

```
┌────────────────────────────────────────────┐
│  [←] [Icon] Item Name         [Actions]    │  ← sticky, stays visible on scroll
└────────────────────────────────────────────┘
```

- **Back button**: Chevron-left SVG, bordered, returns to parent list view
- **Item identity**: Emoji/icon + name (truncated with ellipsis)
- **Actions**: Right-aligned action buttons (Reset, Edit, etc.) using `btn-icon` class
- **Sticky**: `position: sticky; top: 0; z-index: 10;` — always visible when scrolling through messages
- **Background**: `var(--bg-secondary)` with bottom border to separate from content
- **Prepend**: Header element is prepended to the messages container (before messages)

**Reference**: `renderSportsProgramHeader()` (sports), `renderLanguageProgramHeader()` (language), `renderAgentConversationHeader()` (agents) - all delegate to `renderChatHeader()` in `ChatHeader.ts`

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

**Reference**: `agents.css` (`.agent-card`, `.btn-icon`), `sports.css` (`.sports-program-card`)

### Button Styles on Cards

| Type | Class | Style | Use |
|------|-------|-------|-----|
| Primary action | `btn-icon` + specific class | Grey bg, border | Continue, Run, Edit |
| Destructive | `btn-icon` + delete class | Grey bg, red on hover | Delete |
| Header action | Feature-specific | Accent bg, white text | New Program, Refresh |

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

### Creation Modal (New Program, New Agent)

For creating new items, use an overlay modal (not a separate page):

```
┌─ Overlay (rgba(0,0,0,0.5)) ──────────────┐
│                                            │
│  ┌─ Modal ──────────────────────────────┐  │
│  │  [Icon] Title              [×]       │  │
│  │──────────────────────────────────────│  │
│  │                                      │  │
│  │  [Form fields]                       │  │
│  │                                      │  │
│  │──────────────────────────────────────│  │
│  │               [Cancel] [Create]      │  │
│  └──────────────────────────────────────┘  │
│                                            │
└────────────────────────────────────────────┘
```

- **Overlay**: Fixed inset, z-index 1000, click outside closes
- **Modal**: Max-width ~440px, bg-secondary, border, box-shadow
- **Header**: Icon + title + close button
- **Footer**: Cancel (grey, border) + Submit (accent bg, white)
- **Keyboard**: Escape closes, auto-focus first input
- **Animation**: Scale 0.95→1 + opacity fade in, reverse on close

**Reference**: `JobEditor.ts`, `SportsDashboard.ts` (`showNewProgramModal`)

## Navigation

### Sidebar

On desktop an inset glass panel, level with the floating top bar; on phones a drawer.
Top to bottom: brand with search and New chat, the list (places, projects, chats), the
user menu. The chats get the height: full-width rows for the places left room for five
chats on a phone (Dec 2026).

- **Places** (`#sidebar-nav`, `.nav-entry`): planner, agents, sports and language, an icon
  over its name in one row. They are the list's first row and scroll away with the chats;
  search results, the archive, the trash and selection mode don't draw them. Badges sit on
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
- **Monthly total**: `#monthly-cost` in sidebar, updated via `updateMonthlyCost()`
- **Persistence**: Costs survive conversation resets (stored in `message_costs` table by `user_id`)
- **Display**: Call `updateConversationCost(convId)` when loading a conversation

## Emoji Picker

For user-selectable icons (program emoji, etc.), use the popover pattern:

- **Trigger**: Large button (44px) showing current emoji
- **Popover**: Absolute-positioned grid (6 columns), opens on click
- **Close**: Click outside or select an emoji
- **Z-index**: 50+ to float above form content

## Loading States

- **Page loading**: Centered spinner + text (`.sports-loading`, `.planner-loading`)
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
