# UI Components

How frontend components are structured, wired and styled. Tokens and the CSS file layout live in [Design System](design-system.md); the planner dashboard in [Planner Dashboard UI](planner-dashboard.md).

## Component Patterns

### Component Structure

Components are implemented as TypeScript modules with initialization functions:

```typescript
// Illustrative shape (real modules, e.g. MessageInput.ts, take callbacks)
export function initMessageInput() {
  const textarea = document.getElementById('message-input');
  // Initialize component
  return {
    focus: () => textarea?.focus(),
    clear: () => { if (textarea) textarea.value = ''; },
  };
}
```

### Event Delegation

Use event delegation for dynamic content instead of inline handlers:

```typescript
// Bad - inline handler
element.innerHTML = `<button onclick="handleClick()">Click</button>`;

// Good - event delegation
element.innerHTML = `<button data-action="click">Click</button>`;
element.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (target.dataset.action === 'click') {
    handleClick();
  }
});
```

### DOM Helpers

Use helpers from [web/src/utils/dom.ts](../../web/src/utils/dom.ts):

```typescript
import { createElement, clearElement } from './utils/dom';

// Create elements programmatically
const button = createElement('button', {
  class: 'btn-primary',
  'data-id': '123',
}, ['Click me']);

// Clear element content
clearElement(container);

// Plain text: textContent needs no escaping (createElement's string children are text)
element.textContent = userInput;
```

### No HTML strings (F3)

Build markup with `createElement` (children may be `null`/`false` for conditional parts;
`createSvgElement` for SVG shapes), icons with `setIcon`, `createIconElement`,
`createIconButton` or `iconNodes` (an icon among other children). Text never becomes markup.
Where text flows inline (not inside a flex/grid box), keep the spaces a template had between
elements as `' '` text children.

The one HTML write is `setSanitizedHtml(el, html)` in `utils/dom.ts`: its `SanitizedHtml`
type is minted only by the sanitizers - `renderMarkdown` (marked + DOMPurify; external images
become links, S6), `highlightCode`/`highlightLanguage` (highlight.js escapes the code) and
mermaid's DOMPurify'd SVG - so a plain string or template is a type error, and ESLint's
`no-unsanitized` trusts nothing else.

### Icon Management

Centralize SVG icons in [web/src/utils/icons.ts](../../web/src/utils/icons.ts):

```typescript
// icons.ts
export const SEND_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
  <path d="M22 2L11 13" />
  <path d="M22 2L15 22L11 13L2 9L22 2Z" />
</svg>`);

// Usage in component
import { SEND_ICON, setIcon } from './utils/icons';

setIcon(button, SEND_ICON); // icon + label: then button.append(createElement('span', {}, ['Send']))
```

Every constant is wrapped in the module-private `icon()`, which brands it `IconHtml`, so
`setIcon` accepts only icons from this module, never an arbitrary string. It parses each
icon once (DOMParser) and clones the nodes, so it produces the same DOM as an `innerHTML`
write without one (F3).

Benefits:
- Prevents duplication across components
- Makes icons easy to find and update
- Single source of truth

### State Management

Use Zustand store in [../../web/src/state/store.ts](../../web/src/state/store.ts).
The store is composed from per-domain slices in
[../../web/src/state/slices/](../../web/src/state/slices/) (one `StateCreator` +
state/action types per domain); `store.ts` only composes them and owns the
`persist` config. Add new state to the matching slice; `logout` resets every
slice via its `initial*Data()` function. Views read their data from the store,
not from module-level copies: the settings popup's sections (`components/settings/*`)
render from the `settings` slice (fetched settings, integration statuses,
calendar choice, push state), so a logout wipes them with the rest (F2).

```typescript
import { useStore } from './state/store';

// Subscribe to state changes
const unsubscribe = useStore.subscribe(
  (state) => state.currentConversation,
  (conversation) => {
    // Handle conversation change
  },
);

// Update state
useStore.getState().setCurrentConversation(conv);

// Cleanup
unsubscribe();
```

## Popup Escape Key Handler

All popups use a centralized Escape key handler instead of individual document-level listeners. This consolidates 5+ listeners into a single one.

### How It Works

1. `initPopupEscapeListener()` is called once in `init()` (core/init.ts) during app initialization
2. Each popup registers via `registerPopupEscapeHandler(popupId, closeCallback)`
3. On Escape key, the handler finds the topmost visible popup and closes it
4. Handlers are called in reverse registration order (most recent first)

### Usage

```typescript
import { registerPopupEscapeHandler } from '../utils/popupEscapeHandler';

// In popup init function
export function initMyPopup() {
  const popup = document.getElementById('my-popup');

  function close() {
    popup?.classList.add('hidden');
  }

  // Register escape handler
  registerPopupEscapeHandler('my-popup', close);

  return { close };
}
```

### Why Centralized

**Before** (multiple listeners):
```typescript
// Each popup had its own listener
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSourcesPopup();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeCostPopup();
});
// ... 5+ more listeners
```

**After** (single listener):
```typescript
// One listener for all popups
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // Find topmost visible popup and close it
  }
});
```

Benefits:
- Reduces memory usage
- Prevents event listener leaks
- Easier to debug
- Centralized logic for popup priority

### Modal Exception

[web/src/components/Modal.ts](../../web/src/components/Modal.ts) retains its own keydown handler because it also needs Enter (confirm) and Tab (focus trapping) handling, not just Escape.

## Adding New Components

### Step 1: Create Component File

Create a TypeScript file in `web/src/components/`:

```typescript
// web/src/components/MyComponent.ts
import { createElement } from '../utils/dom';
import { MY_ICON } from '../utils/icons';

export function initMyComponent() {
  const container = document.getElementById('my-component');
  if (!container) return;

  function render() {
    container.replaceChildren(createElement('div', { class: 'my-component' }, [createElement('h2', {}, ['Title'])]));
  }

  render();

  return {
    update: (data: any) => {
      // Update component
      render();
    },
  };
}
```

### Step 2: Create Component Styles

Create a CSS file in `web/src/styles/components/`:

```css
/* web/src/styles/components/my-component.css */
.my-component {
  padding: var(--space-4);
  background: var(--bg-secondary);
  border-radius: var(--radius-md);
}

.my-component h2 {
  font-size: var(--font-size-xl);
  color: var(--text-primary);
  margin-bottom: var(--space-2);
}
```

### Step 3: Import in main.css

Add import to [web/src/styles/main.css](../../web/src/styles/main.css):

```css
@import './components/my-component.css';
```

### Step 4: Hook it into startup

Startup is a list of one-line hook-ups in `init()` ([web/src/core/init.ts](../../web/src/core/init.ts)); each feature's startup lives in its own module. Call your init from the [core/startup/](../../web/src/core/startup/) module of its feature (`composer.ts`, `message-ui.ts`, `message-scrolling.ts`, `search.ts`, `app-status.ts`, ...), or add one line to `init()` - or a new `core/startup/<feature>.ts` - when it needs several steps. Keep it after `mountAppShell()` (the shell holds its elements) and mind the order comments there:

```typescript
// core/startup/message-ui.ts
import { initMyComponent } from '../../components/MyComponent';

export function initMessageUi(): void {
  // ...
  initMyComponent();
}
```

### Step 5: Add to HTML

Add container to [src/templates/index.html](../../src/templates/index.html):

```html
<div id="my-component"></div>
```

## Chat Header

`web/src/components/ChatHeader.ts` renders the shared conversation header
into the `#chat-header` mount in the app shell (above `#messages`):

- One floating glass bar for every screen size, over the reading column. On phones it
  hides while the user reads down a chat ([scroll-behavior.md](scroll-behavior.md#the-hiding-top-bar-phones)); its height feeds `--thread-top` (variables.css),
  where the first message and every scroll-to-element land.
- Regular conversations: title (click to rename inline), scheduled-items chip
  (`#conversation-schedules`), facts chip (`#conversation-facts`), compaction chip
  (`#conversation-compaction`) - each hidden until it has something - and one More
  button. More opens the same action sheet as the chat's sidebar row, with what the
  chat has gathered and what it has cost on top (`openChatHeaderMenu`, core/events.ts).
  The chip elements are reused when the header re-renders, so they keep their content.
- Program variants: sports/language/agent conversation headers delegate to
  the same component via `renderSportsProgramHeader` /
  `renderLanguageProgramHeader` / `renderAgentConversationHeader`, passing
  a back button, emoji/icon and their action button (Reset / New Lesson /
  Edit). The variant's legacy class (e.g. `.sports-program-header`) is kept
  on the mount as a styling/test hook.
- Below 960px (the sidebar is a drawer there) it also shows the menu button and New chat
  (`#header-new-chat-btn`) and drop the chips, which the More menu lists. A standing or
  program chat has no More menu: its chips and own actions stay, New chat goes.
- `renderChatHeader(null)` (dashboards, new chat): hidden on desktop, the plain page
  title on phones (`.chat-header--page`).

`updateChatTitle()` (messages/utils.ts) sets the title in the bar.

### Compaction indicator

`web/src/components/CompactionIndicator.ts` shows when the model no longer
sees older messages verbatim (see [Conversation Compaction](../architecture/conversation-context.md#conversation-compaction)):
the header chips (`48/72 · ×4`), a `.compaction-divider` in `#messages` after
the last summarized message with the summarized messages dimmed
(`.message--compacted`, opacity only), and a popup with the stats and the
summary text. Chip and divider turn warning-tinted at
`COMPACTION_DEEP_GENERATION` summary passes (`config.ts`).

- Refreshed by `updateConversationCost()` (toolbar.ts), i.e. on conversation
  load and at the end of every turn. The cached status is dropped as soon as
  another conversation is open.
- `applyCompactionMarkers()` is idempotent and re-run by `renderMessages()`
  and the pagination prepend (the boundary message may only arrive with an
  older page). Only the fetch-driven call passes `preserveScroll: true`:
  `#messages` has `overflow-anchor: none`, so a late insertion re-pins to the
  bottom (if following) or keeps the first visible message in place. The
  render/prepend paths manage scroll themselves - preserving there too would
  double-adjust.

## Wide Tables

On viewports >= 1200px, assistant messages containing a table widen the
whole bubble (`.message.assistant:has(.table-wrapper)`) beyond the 800px
column, up to the available chat width - the table stays inside the card
instead of overflowing it. Truly huge tables still scroll inside their
own wrapper, and the page never scrolls horizontally. Covered by the
`desktop-wide-table` visual baseline.

A table of steps with instructions (a training session, an itinerary: 4-10
columns, at least one of sentences, mostly not numbers) also renders as a
list from its first row (`.table-steps`, rule in
[table-plan.ts](../../web/src/utils/table-plan.ts)): each row titled by the
column that names the rows (none when no column does), short values under
their labels, sentences full width. A container
query on the table's own width shows the list instead of the table below
800 / 944 / 1120 / 1280px, by how many columns it has and how many hold
sentences (`steps-compact/regular/large/xlarge`), so a small window with the sidebar open
counts like a phone. Copy table, message Copy and read-aloud use the table
only. Covered by `desktop-table-steps` and `mobile-table-steps`.

## UI Capture Utility

`node web/scripts/ui-capture.cjs` (dev server running) screenshots the app
across light/dark x desktop/mobile x main pages into `web/ui-captures/`
(gitignored). Use `CAPTURE_CONV='/#/conversations/<id>'` to include a rich
conversation. Use it to eyeball all four variants after UI changes -
project rule: every UI change is verified on desktop and mobile in both
themes.

## Routing Race Condition Prevention

When users rapidly navigate between different views (conversations, planner, agents), async operations
from the first view might complete after the user has already switched to another view. Without
protection, this would render stale content in the wrong view.

### The Navigation Token Pattern

The solution uses a navigation token that increments on each navigation:

```typescript
// In store.ts
navigationToken: number;
startNavigation: () => number;       // Increments and returns new token
isNavigationValid: (token) => boolean; // Checks if token matches current
```

### Usage in Navigation Functions

Each async navigation function follows this pattern:

```typescript
async function navigateToAgents(): Promise<void> {
  // 1. Get token BEFORE async operations
  const navToken = store.startNavigation();

  // 2. Start async load
  const data = await jobs.overview();

  // 3. Check token AFTER async completes - cancel if invalid
  if (!store.isNavigationValid(navToken)) {
    log.info('User navigated away, aborting render');
    return;
  }

  // 4. Safe to render
  renderCommandCenter(data);
}
```

### Why This Works

- Each navigation increments the token
- If user clicks Agents → Planner → Agents rapidly:
  - First Agents click: token = 1
  - Planner click: token = 2
  - Second Agents click: token = 3
- When first Agents load completes (token was 1, current is 3) → cancelled
- Only the final navigation renders

A navigation with nothing to load must still take a token: `createConversation()`
(New Chat) calls `startNavigation()` first. Without it a New Chat clicked while
the planner was loading (its loading placeholder already carries
`#planner-dashboard`) let the planner render its dashboard over the new chat -
the intermittent `UI state is properly reset when leaving planner` E2E failure
(Oct 2026, 2 of 10 runs).

### Adding New Screens

When adding a new screen:
1. Import `useStore` and call `startNavigation()` before async operations
2. After async completes, check `isNavigationValid(token)` before rendering
3. If invalid, return early without rendering

This pattern automatically handles race conditions with all other screens
without needing screen-specific flag checks.

### Input Area Visibility During Navigation

The agents view hides the input area (since it's not a chat). When navigating away from agents to
other views, the input area must be restored. This is handled by `ensureInputAreaVisible()` in
[MessageInput.ts](../../web/src/components/MessageInput.ts).

**The bug scenario:**
1. User is in agents view (input area hidden)
2. User navigates to planner while it's loading
3. Planner sets `isAgentsView = false` but the async fetch hasn't completed
4. User navigates to a conversation before planner finishes
5. Neither navigation restores the input area → input box invisible

**The fix:**
- `ensureInputAreaVisible()` is a defensive helper that removes `hidden` class from input area
- Called in multiple places to ensure coverage regardless of navigation path:
  - `navigateToPlanner()` - when coming from agents view
  - `switchToConversation()` - defensive call for all conversation switches
  - `createConversation()` - defensive call for new conversations
  - `leaveAgentsView()` - primary restore point when leaving agents
  - `leavePlannerView()` - ensures input visible after leaving planner

**Regression tests:** [navigation-input-focus.test.ts](../../web/tests/unit/navigation-input-focus.test.ts)

## Key Files

**Components:**
- [web/src/components/messages/](../../web/src/components/messages/) - Message display
- [web/src/components/Sidebar.ts](../../web/src/components/Sidebar.ts) - Conversation list
- [web/src/components/MessageInput.ts](../../web/src/components/MessageInput.ts) - Input area
- [web/src/components/Modal.ts](../../web/src/components/Modal.ts) - Modal dialogs
- [web/src/components/Toast.ts](../../web/src/components/Toast.ts) - Toast notifications
- [web/src/components/ChatHeader.ts](../../web/src/components/ChatHeader.ts) - Conversation header
- [web/src/components/CompactionIndicator.ts](../../web/src/components/CompactionIndicator.ts) - Compaction chips, divider, popup

**Utilities:**
- [web/src/utils/dom.ts](../../web/src/utils/dom.ts) - DOM helpers
- [web/src/utils/icons.ts](../../web/src/utils/icons.ts) - SVG icon constants
- [web/src/utils/popupEscapeHandler.ts](../../web/src/utils/popupEscapeHandler.ts) - Centralized Escape handler

**State:**
- [web/src/state/store.ts](../../web/src/state/store.ts) - Zustand store

**Main:**
- [web/src/main.ts](../../web/src/main.ts) - Entry point
- [web/src/core/init.ts](../../web/src/core/init.ts) - App startup order (one-line hook-ups)
- [web/src/core/startup/](../../web/src/core/startup/) - Per-feature startup: app shell markup, the chat list kept on the device (`cached-list.ts`), sign-in, initial data and route, sync start, composer, message UI and scrolling, search, app status

**Template:**
- [src/templates/index.html](../../src/templates/index.html) - HTML shell

## See Also

- [Design System](design-system.md) - CSS architecture, tokens, themes
- [UI Patterns](patterns.md) - reusable interaction and visual patterns
- [Mobile and PWA](mobile-and-pwa.md) - Mobile-specific UI patterns
- [Scroll Behavior](scroll-behavior.md) - Scroll handling and pagination
- [Frontend Testing](../testing/frontend.md) - component and E2E tests
