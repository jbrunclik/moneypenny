# App Shell

Deep linking, the chat list kept on the device, the version update banner and
the color scheme. Part of
[UI Features](ui-features.md).

## Deep Linking

The app supports hash-based routing (`#/conversations/{conversationId}`) for deep linking to specific conversations.

### Features

- **Bookmarkable URLs**: Each conversation has a unique URL that can be bookmarked or shared
- **Browser history**: Back/forward navigation works between conversations
- **Page refresh**: Reloading the page returns to the same conversation
- **Initial route handling**: Deep links are processed before sync manager starts to prevent false "new messages" banners

### How It Works

1. **Hash format**: `#/conversations/{conversationId}` (e.g., `#/conversations/abc-123-def`)
2. **Route parsing**: `parseHash()` extracts conversation ID from URL hash
3. **Initial load**: `initDeepLinking()` returns the initial conversation ID for `loadInitialData()` to handle
4. **Hash updates**: `setConversationHash()` updates URL when switching conversations
5. **Browser navigation**: `hashchange` event listener handles back/forward navigation

### URL Update Behavior

| Action | Hash behavior | History |
|--------|---------------|---------|
| Click conversation in sidebar | `pushState(#/conversations/{id})` | Added to history |
| Click "New Chat" | `pushState("")` - clears hash | Added to history |
| Temp conversation persisted | `replaceState(#/conversations/{id})` | Replaces empty hash |
| Conversation deleted | `replaceState("")` - clears hash | No new entry |
| Open Trash (user menu) | `#/trash` | Added to history |

### Edge Cases Handled

1. **Temp conversation IDs in URL**: IDs starting with `temp-` are ignored and hash is cleared
2. **Deleted conversations**: If deep-linked conversation doesn't exist, shows error toast and clears hash
3. **Conversations not in paginated list**: Fetches conversation from API if not found in local store
4. **Malformed hashes**: Invalid routes are ignored (app shows home view)

### Key Files

**Router module:**
- [deeplink.ts](../../web/src/router/deeplink.ts) - Router functions

**Integration:**
- [init.ts](../../web/src/core/init.ts) - Deep linking initialization; [startup/initial-route.ts](../../web/src/core/startup/initial-route.ts) - opening the initial route after sign-in
- [conversation-deeplink.ts](../../web/src/core/conversation-deeplink.ts) - Deep linking handlers and navigation
- [store.ts](../../web/src/state/store.ts) - `currentConversationId` persisted to localStorage

### Testing

- Unit tests: [deeplink.test.ts](../../web/tests/unit/deeplink.test.ts) - Router function tests
- E2E tests: [deeplink.spec.ts](../../web/tests/e2e/deeplink.spec.ts) - Full deep linking scenarios including browser navigation, edge cases, and pagination

---

## Chat list kept on the device (Nov 30 2026)

A repeat open draws the last chat list at once instead of waiting for the
network (the list used to wait ~340 ms at p50 after sign-in). On a phone the
list sits in the closed drawer, so the gain is a full drawer when it opens.

- **Kept**: [state/list-cache.ts](../../web/src/state/list-cache.ts) stores
  the first page (`LIST_CACHE_MAX_ENTRIES` = 30, no `temp-` chats) under
  `ai-chatbot-conversation-list-v1` (`STORAGE_KEY_CONVERSATION_LIST`) with the
  user id and the nav row's planner flag only - no name, email or picture.
  `startListCacheWriter` (started once per page in
  `core/startup/initial-data.ts`) saves it after the server's list arrives
  and on every change, at most once per `LIST_CACHE_WRITE_DEBOUNCE_MS` (2 s),
  only while signed in.
- **Drawn**: `drawCachedList()`
  ([core/startup/cached-list.ts](../../web/src/core/startup/cached-list.ts))
  runs in `init()` after the sidebar's handlers are wired and before the
  sign-in check. `readListCache` returns the copy only for the stored token's
  own user while the token is unexpired (claims decoded, not verified); any
  other copy is removed. The nav row follows the copy's planner flag until
  the user is known, so it does not jump in above the chats. The server's
  list then replaces the copy.
- **Removed** on logout and a failed sign-in (`logout()` calls
  `clearListCache()`); `startSession` also redraws the then-empty list behind
  the sign-in overlay.
- **A chat opened during startup wins**: `loadInitialData` opens the initial
  route only if the hash is unchanged since it started, so a tap on a drawn
  chat is not navigated away from.
- **Measured**: `list_ms` and `list_cached` in `client_boot_timings` (first
  draw wins; see [Admin](admin.md#browser-errors)).
- **Re-measured Dec 13 2026** (`hidden = 0`, p50 / p90 ms, Nov 16-29 against
  Dec 1-13): the home-screen app on mobile became ready in 565 / 1,198
  (was 1,071 / 1,563), drew the chat list at 190 / 315 (it used to arrive
  with the data at 567 / 946), `data - auth` fell to 63 / 117 (354 / 519)
  and `script_ms` to 93 / 231 (116 / 378). 99-100% of loads drew the list
  from the device copy. Desktop tabs: ready 807 / 1,498 (1,000 / 1,427).
  Jiri noticed no slowness. These are the baselines for the review's
  startup check.

---

## Version update notice

The app detects when a new version is deployed and offers a reload: a toast
("New version available · Reload ×") that stays until acted on, pinned
nearest the composer and outside the three-toast cap, announced as a status
(`showToast({ pinned: true })`). Until Dec 18 2026 it was a full-width brand
strip across the top, which covered the floating header and sidebar (Astra
design QA).

### How It Works

1. **Version source**: The Vite JS bundle hash (e.g., `main-y-VVsbiY.js` → `y-VVsbiY`) serves as the version identifier
2. **Initial load**: Flask extracts the version from the Vite manifest and injects it into the HTML via `data-version` attribute on `#app`
3. **Periodic polling**: Frontend polls `GET /api/version` every 5 minutes (no auth required)
4. **PWA awareness**: Polling pauses when tab is hidden (`document.visibilitychange`), checks immediately on refocus if >5 min since last check
5. **Dismiss persistence**: × stores the dismissed version in localStorage; a newer version shows again

### Key Files

- [app.py](../../src/app.py) - Extracts version hash from manifest, stores in `app.config["APP_VERSION"]`
- [routes/system.py](../../src/api/routes/system.py) - `GET /api/version` endpoint
- [VersionBanner.ts](../../web/src/components/VersionBanner.ts) - Polling and the notice
- [Toast.ts](../../web/src/components/Toast.ts) - The toast it uses (`pinned`, `icon`, `onDismiss`)
- [store.ts](../../web/src/state/store.ts) - Version state management

### Testing Locally

In development mode, the version will be `null` (no manifest). Use the test helper in browser console
(tests route `/api/version` to a newer value instead):
```javascript
window.__testVersionBanner()
```

---

## Small conveniences (Nov 17 2026)

- **`#/new?text=...`** ([share-link.ts](../../web/src/core/share-link.ts)): opens a
  new chat with the text in the composer, unsent - iOS has no share target for a
  home-screen app, so a Shortcut or bookmark can open it with selected text. The
  router knows the route (`parseHash` type `new`) and leaves it to this module; the
  hash is cleared so a reload does not repeat it. Works at startup and while open.
- **Window title**: the open conversation's title, then the app's name
  (`titleFor` in [attention.ts](../../web/src/core/attention.ts), which also keeps
  the hidden-tab counter in front: "(1) Trip to Vienna · Moneypenny").
- **Print** ([print.css](../../web/src/styles/print.css)): only the messages, in
  the light palette and full width, flowing onto further pages.
- **Hide chat titles** (Settings > Appearance, per device, off at first): `chatName()` in
  [conversation-title.ts](../../web/src/utils/conversation-title.ts) says "Chat" in the sidebar,
  header, window title, menus and notices, and message previews are off with it. Agents and What's
  new keep their names. Search results and the confirmation before deleting for good show the
  real title. Anywhere else that shows a chat's title to the reader uses `chatName`, not `.title`
- **App data values** (Library) are named rows and lists, not JSON
  ([data-value.ts](../../web/src/components/data-value.ts))
- **Text size** (Settings > Appearance; `TEXT_SIZES` in
  [preferences.ts](../../web/src/utils/preferences.ts)): Default, Large (112.5%),
  Larger (125%) on `html[data-text-size]`, per device. Every size is a rem, so the
  whole interface scales. No smaller step: iOS zooms into a focused input under 16px.
- **App-icon badge from a push**: see [push-notifications.md](push-notifications.md#app-icon-badge).

## Keyboard shortcuts (Nov 25 2026)

`web/src/core/shortcuts.ts`, one document `keydown` listener (⌘ or Ctrl):

- **⌘⇧O** - New chat: it clicks `#new-chat-btn`, so it does what the button does
  (on a project page, a chat in that project).
- **⌘K** - focus and select the chat search; there **↓ / ↑** pick a result (`keyboard-selected`,
  `SearchInput.ts`; the focus stays in the input) and **Enter** opens it, or the first one.
- **Shift+Esc** - focus the composer.

The New Chat button and the search input name them in their `title` (⌘ on Apple
platforms, Ctrl elsewhere); the visible chrome is unchanged. No sidebar toggle: the
desktop sidebar does not collapse. Usage is not measured - there is no client event
channel, and one keydown counter would not justify an endpoint.

## Color Scheme

The app supports three color scheme options: Light, Dark, and System (default).

### How It Works

1. **Storage**: Theme preference is stored in localStorage under `ai-chatbot-color-scheme`
2. **UI**: Color scheme selector in the settings popup with three options (Light, Dark, System)
3. **Application**: Theme is applied via `data-theme="light"` attribute on the `<html>` element
4. **Immediate effect**: Theme changes are applied instantly without requiring a save
5. **System preference**: When "System" is selected, the app follows the OS preference and updates automatically when it changes

### Theme Implementation

**CSS variables approach:**
- Base theme (dark) is defined in `:root` in [variables.css](../../web/src/styles/variables.css)
- Glass has three materials ([glass.css](../../web/src/styles/components/glass.css)): navigation (headers, sidebar), writing (the composer and floating controls) and dialogs. Blur and saturation are tokens per material. The light theme's sidebar is opaque on purpose: a translucent light frost over the phone drawer's scrim reads as grey
- Light theme overrides are defined in `[data-theme="light"]` selector
- Uses semantic color aliases (`--bg-primary`, `--text-primary`, `--accent`, etc.) that map to the current theme

**Key color variables:**
- `--bg-primary`, `--bg-secondary`, `--bg-tertiary` - Background colors
- `--text-primary`, `--text-secondary`, `--text-muted` - Text colors
- `--border`, `--border-light` - Border colors
- `--accent`, `--accent-hover`, `--accent-muted` - Accent/brand colors
- `--color-user-text` - Text color for user messages (white, for contrast on blue background)

### Key Files

- [theme.ts](../../web/src/utils/theme.ts) - Theme utility functions
- [settings/appearance.ts](../../web/src/components/settings/appearance.ts) - Theme samples, text size, reply language
- [variables.css](../../web/src/styles/variables.css) - CSS custom properties for both themes
- [icons.ts](../../web/src/utils/icons.ts) - `SUN_ICON`, `MOON_ICON`, `MONITOR_ICON` for theme options
- [init.ts](../../web/src/core/init.ts) - Early theme initialization to prevent flash of wrong theme

### Testing

- E2E tests: Color Scheme describe block in [settings.spec.ts](../../web/tests/e2e/settings.spec.ts)
- Visual tests: All visual test snapshots capture the dark theme (default)
