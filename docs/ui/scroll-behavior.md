# Scroll Behavior

One piece of code owns the position of the message list: the scroll session ([components/scroll-session/](../../web/src/components/scroll-session/)). The rest of the app tells it where to go, or that something changed size; it never corrects the position itself. Live since Dec 17 2026; the per-feature corrections it replaced (image loads, stream following, pagination, keyboard and composer re-pins, rotation) were removed on Dec 22 2026.

Scrolling is the most annoyance-sensitive part of the app: regressions here hurt daily use more than visual bugs.

## Table of Contents

- [What happens when](#what-happens-when)
- [The scroll session](#the-scroll-session)
- [Moving the list from other code](#moving-the-list-from-other-code)
- [Send-to-top](#send-to-top)
- [Outside forces (iOS)](#outside-forces-ios)
- [The hiding top bar (phones)](#the-hiding-top-bar-phones)
- [Cursor-Based Pagination](#cursor-based-pagination)
- [Key Files](#key-files)
- [Testing](#testing)

## What happens when

| Scenario | Behavior |
|----------|----------|
| **Opening a conversation** | At its end from the first frame; stays there as images and diagrams load |
| **Sending a message** (streaming and batch) | Send-to-top: the message glides under the header, the reply grows below it, the view stays |
| **A reply grows** | A reader at the end stays at the end; for anyone else the jump button pulses once the reply runs past the screen |
| **A reply finishes** | Nothing moves |
| **A batch reply with no held turn** | Taller than `RESPONSE_JUMP_MIN_VIEWPORT_RATIO` of the screen: to its top. Shorter: to the end |
| **The user scrolls up** | The list stays where they read, whatever loads or grows around it |
| **The user scrolls back to the end** (within 16px) | The list follows the end again |
| **The jump button** | A glide to the end, which the list then follows |
| **Older messages load above** | The text being read stays in place |
| **Search result, source, quiz** | A glide to it, and the list stays there |
| **Keyboard, composer, notices, rotation** | The mode's place is kept in the new size |

The jump-to-latest button floats centred above the composer. Where the chat
area is at least 944px wide (a `main` container query in `buttons.css`) it
waits in the gutter right of the reading column instead, off the text (Dec 20
2026: centred, it covered a table's middle column on desktop).

`renderMessages()` goes to the end synchronously, before the first paint, and again two frames later for what lays out late. With only the deferred scroll, a switched-to chat painted at its top and then jumped (Dec 2026, seen in Dia as a flash). The E2E test "a chat switched to is at its end from its first frame" guards it. The follow-up scroll stands down when the list has moved up since: otherwise a user who scrolled up within those two frames was pulled back to the end (guarded by "a scroll up right as a chat opens is not undone by the opening").

## The scroll session

`ScrollSession` is always in one of three modes, and only the user or a command changes which:

| Mode | Keeps | Entered by |
|------|-------|-----------|
| FOLLOW | the end of the chat above the composer | opening a chat, the jump button, scrolling back to the end |
| TURN | the sent message under the top bar | sending |
| READ | what the user is looking at, where it is | any scroll by the user, search and other jumps to a message |

- **Anything else only changes the geometry**: a growing reply, a late image, an older page, the keyboard, a collapsing thinking block. A `ResizeObserver` on the list and its messages calls `reconcile()`, after layout and before paint, which puts the list where its mode says. No per-feature corrections.
- **READ marks the innermost block at the top of the readable area** and moves by as much as the block moved. While the user is scrolling only that shift is added. Marks are always in messages, never the older-page loader, which goes away.
- **A shift iOS ignored is made up at rest.** iOS drops a `scrollTop` write while the list coasts, and the content then jumps under the reader by the shift (device checks Dec 20 2026: 3 of 6 artifact resize corrections dropped mid-coast, each the whole 240px; both older-page corrections landed). `writeScrollTop` reports a dropped write on the next frame (`onDropped`), the session adds its shift to `owed` and waits for rest, and `rest()` moves the list by it once (`isRetry`), before deciding the mode. Every correction books its drop, also one made while no scroll is counted: a list iOS moves too slowly to report one ignores writes too (`[kb22]` made up none of 3 drops, Dec 20 2026). Retrying while it still coasts would fight the finger; a command (follow, a turn, a jump) drops what is owed.
- **The room a sent message needs below it** is one CSS variable (`--turn-reserve`), not heights on messages.
- A scroll nobody announced (the scrollbar, the clock tapped, a screen reader) counts as the user's, unless the browser did it: the list is where it was, or at the end of a size it no longer fits (until Dec 17 2026 any change of geometry counted as the browser's, so a scroll up in the frame a reply grew in was undone).
- **The list is at rest only where it was last seen**: a busy page can deliver the scroll event after the rest timer, and settling then put the reader back where the scroll began (4 of 4 runs on Linux WebKit, Dec 17 2026). `rest()` takes an unreported move as the user's and waits again.
- **Every glide aims at a live target and checks that it landed** (`glide.ts`): content or the keyboard changing on the way bends it instead of leaving it short, and it keeps writing for up to `SMOOTH_SCROLL_LAND_MAX_MS` until the position sticks. Under `prefers-reduced-motion: reduce` it jumps.
- **A disclosure opened at the end stays under the finger** for a second (`holdForDisclosure`) instead of being chased.
- **`overflow-anchor: none` on `.messages`**: browser anchoring on top of the session's would correct twice.

## Moving the list from other code

Ask through [utils/scroll-owner.ts](../../web/src/utils/scroll-owner.ts); `scrollOwner(list)` is null before startup and for any other element.

| To | Use |
|----|-----|
| Go to the end and follow it | `programmaticScrollToBottom(list, smooth)` |
| Go to an element or a position | `programmaticScrollToElementTop()`, `programmaticScrollToPosition()` |
| Bring something in a message into view | `revealInList(el, block)` in `utils/dom.ts` |
| Hold a new turn at the top | `anchorTurn(list, turnEl, replyEl)` |
| Say that something around the list changed size | `scrollOwner()?.reconcile()` (the composer, notices) |
| Swap the last element (the batch loader for the reply) | `scrollOwner(list)?.reconcile()` in the same task: between the two the list is shorter, and WebKit reports that clamp as a scroll before any observer runs, which reads as the user's |
| Move with something the user folded from its end | `scrollOwner(list)?.shiftBy(px)` (thinking details) |

- **Never write `list.scrollTop` in a chat** (pages without messages and the planner's redraw set their own start) or add a correction after a layout change: the session already made it, and the two would add up.
- **The programmatic wrappers hold a token** while they scroll and for `SCROLL_PROGRAMMATIC_RESET_DELAY_MS` after (`isProgrammaticScrollActive()`), so listeners (the hiding top bar, the batch reply's jump) never take our scroll for the user's. Overlapping scrolls hold one each, and a token expires after 3 s so a missed end can't mute the user's scrolls.
- **A scroll of ours that waits a frame or a request re-checks for the user** (`userScrolledSince(<when it was decided>)`), or it yanks back someone who scrolled in between. The jump button does this while the rest of the chat loads.
- **"Is the user at the end?" has one threshold**: `SCROLL_BOTTOM_THRESHOLD_PX` (200px), the default of `isScrolledToBottom`. Following resumes at `STREAMING_RESUME_THRESHOLD_PX` (16px).
- **Room for notices that stay up** (`core/notice-insets.ts`): the list's spacers add `--notice-top` (the spend banner's height + 12px) and `--notice-bottom` (from the stack bottom to the highest *lasting* toast - `toast-lasting`: no timeout or pinned, i.e. offline and the update notice - + 12px), so neither covers a chat's first or last lines; short-lived toasts get no room (the thread would jump twice). E2E: `notice-room.spec.ts`.
- **Images** load through an IntersectionObserver (`thumbnail-loader.ts`). `loadImagesInView()` starts the ones a finished reply brought into view.

## Send-to-top

The ChatGPT / Claude.ai pattern ([turn-anchor.ts](../../web/src/components/messages/turn-anchor.ts)). Sending goes to the end, then the reply placeholder (streaming bubble or batch loader) arrives and `anchorTurn()` glides the turn up so the user message sits just under the floating header. Continue holds the new bubble itself. A user message taller than the readable area scrolls only far enough to keep `TURN_REPLY_MIN_VISIBLE_PX` of the reply in view. Only taller: a message that fits stays whole at the top even when less than that much reply fits under it - the iOS keyboard's short band (list 490px) once slid a one-line message under the header (device check, Oct 26 2026).

- **Reserved room**: a short reply can't bring its turn to the top on its own, so the session keeps the missing room below it (`--turn-reserve`). It stays when the turn ends (Dec 2026, user's decision): finishing moves nothing, and the empty area below a short answer is the price. It goes with the next turn, when the reply outgrows it, or when the question is deleted.
- **No chasing**: once the reply runs past the screen the jump button shows with a soft pulse ring (`streaming-paused`): a plain chevron, no label. The labelled "New messages" pill is only for messages merged in from another device (`has-new-messages`); it clears at the end of the chat and on a conversation switch.
- **Pitfalls found shipping it** (each has an E2E in `Chat - Send-to-top` / `program auto-start on a phone`):
  - Measure with `offsetTop`, not `getBoundingClientRect`: entrance animations transform new messages.
  - **Never `display:none` the reply placeholder.** A send with attachments hides the streaming bubble until the server acks the upload (`awaiting-upload`); it is `visibility: hidden`. Batch mode does the same with its loader (`showLoadingIndicator(awaitingUpload)`, revealed when the XHR body is sent - `upload.onload` reports 100%, as progress events alone may never get there).
  - While a turn is held, `.messages.turn-anchored` drops the first message's bottom-aligning `margin-top: auto`; it collapsed/expanded as the batch loader was swapped for the reply and moved every measurement.
  - The turn element is any non-assistant message before the reply (`.message:not(.assistant)`): a program's auto-start sends a `.trigger-message` chip, not a user bubble.
  - **Composer clearance is a `::after` spacer, not padding-bottom**: WebKit counts a scroll container's padding-bottom only once the content overflows.

## Outside forces (iOS)

Things we don't control move the list too. Check every scroll change against this list:

- **Momentum.** A tap on the jump button (outside `#messages`) doesn't stop iOS coasting, and iOS drops `scrollTop` writes while a list coasts. Every glide calls `stopMomentumScroll` first (an overflow toggle, touch devices only, never under a finger moving on the list).
- **Who counts as the user.** `noteUserScrollIntent` marks real input: touchmove, wheel, scroll keys (page-wide, not in text fields or buttons), a mouse press (scrollbar drag). It also takes the list over from a glide, except for the mouse press. Only vertical input counts: swiping a wide table, code block or formula sideways is not scrolling away ([scroll-gesture.ts](../../web/src/utils/scroll-gesture.ts)). `userScrolledRecently()` covers the coast after a flick (`USER_SCROLL_MOMENTUM_MS`, 1.5 s). A tap on the jump button retires the input before it (`forgetUserScrollIntent`): it is the user's newest intent. A test that "scrolls up" should send input (a wheel).
- **The list resizing** (iOS keyboard, viewport, composer). A glide in flight aims at the new place, a held turn stays put. Device log from before the session: sent with the keyboard open (list 490px), it closed mid-glide (874px), the clamp moved the list 220px, the glide aborted and the turn stayed at the bottom.
- **The mobile keyboard** ([core/keyboard-viewport.ts](../../web/src/core/keyboard-viewport.ts)) overlays the page. The visualViewport overlap becomes `--keyboard-inset`, which shrinks the list; the session sees the resize. The keyboard code itself only resets iOS's pan and the caret.
- **Distance to the bottom changing without a scroll** (late content, resizes): the jump button re-checks on a ResizeObserver over the list and its messages, not only on scroll events.
- **Diagnosis**: the kbdebug overlay (5 taps on the title) logs `session-*`, `glide-*` and `composer` events; the [device checks](mobile-and-pwa.md#device-check-runner) and the field layout checks (`core/layout-checks.ts`) measure the result.

## The hiding top bar (phones)

[header-hide.ts](../../web/src/components/header-hide.ts) slides the bar away once the user has scrolled 16px down a chat (`HEADER_HIDE_AFTER_PX`) and brings it back after 32px up, within 140px of the start, when another chat or page opens, and with a new turn (`anchorTurn`). It only watches the list: the bar floats over the text, so nothing moves.

- **Only the user's scrolling counts** (`userScrolledRecently()`, no programmatic token): following a reply or a glide never moves the bar.
- **Positions are clamped to the list's range**, so the rubber band at the end is not a scroll up.
- **Position corrections are taken off** (`scrollCompensationPx()` in `utils/scroll-writes.ts`): an older page loading above moves `scrollTop` by its height, which would read as a long scroll down.
- The fade at the top (`.main::before`) slides up with the bar and ends just below the status bar, so text never runs into the clock.
- Chats only: not the planner (its bar is its navigation) and not pages without messages.

## Cursor-Based Pagination

The app uses cursor-based pagination for both conversations and messages to efficiently handle large datasets.

### Why Cursor-Based Pagination

- **Stable**: Cursors use `(timestamp, id)` tuples - new items don't shift existing pages
- **Efficient**: Uses existing indexes (`idx_conversations_user_id_updated_at`, `idx_messages_conversation_id_created_at`)
- **Bi-directional**: Supports both forward (older) and backward (newer) pagination for messages

### Cursor Format

- Format: `{timestamp}:{id}` (e.g., `2024-01-01T12:00:00.123456:msg-abc-123`)
- The ID serves as a tie-breaker when multiple items have the same timestamp
- Built with `build_cursor()` and parsed with `parse_cursor()` in [../../src/db/models/](../../src/db/models/)

### API Endpoints

1. **Conversations list** - `GET /api/conversations`
   - Query params: `limit` (default: 30, max: 100), `cursor` (optional)
   - Returns: Paginated conversations ordered by `updated_at DESC` (newest first)
   - Response includes: `next_cursor`, `has_more`, `total_count`

2. **Conversation detail** - `GET /api/conversations/<id>`
   - Query params: `message_limit` (default: 50, max: 200), `message_cursor` (optional), `direction` ("older" or "newer", default: "older")
   - Returns: Conversation with paginated messages ordered by `created_at ASC` (oldest first)
   - Response includes: `older_cursor`, `newer_cursor`, `has_older`, `has_newer`, `total_count`

3. **Messages endpoint** - `GET /api/conversations/<id>/messages`
   - Dedicated endpoint for fetching message pages (more efficient than full conversation endpoint)
   - Same query params and response format as conversation detail's message pagination

### Frontend Implementation

**1. Conversations infinite scroll** ([../../web/src/components/Sidebar.ts](../../web/src/components/Sidebar.ts)):
- Calculates optimal page size based on viewport height (`calculatePageSize()`)
- One scroll listener on the list (`watchListEnd()`, [sidebar-infinite-scroll.ts](../../web/src/components/sidebar-infinite-scroll.ts)); near the bottom, `loadMoreOfView()` loads the next page of the view that is open (chats, archive or trash), never another one
- Automatically fetches next page when threshold reached (200px from bottom)
- Shows loading spinner during fetch
- Debounced scroll handler (100ms) to avoid excessive checks

**2. Messages older pagination** ([../../web/src/components/messages/pagination.ts](../../web/src/components/messages/pagination.ts)):
- Scroll listener detects when user scrolls near the top (within 200px)
- Automatically fetches older messages when threshold reached
- Prepends messages to UI; the scroll session keeps the reader's place
- Shows loading indicator at top during fetch
- Debounced scroll handler (100ms) to avoid excessive checks
- **Disabled during streaming**: Older messages loading is skipped when streaming is active to prevent interference with streaming auto-scroll
- Cleanup function ensures proper listener removal on conversation switch

**3. Dynamic page sizing**:
- Conversations: Based on viewport height, 46px per item, minimum 15 items, with a 1.5x buffer
- Messages: the server's default page size

### Configuration

**Backend** ([../../src/config.py](../../src/config.py)):
- `CONVERSATIONS_DEFAULT_PAGE_SIZE`: Default limit (30)
- `CONVERSATIONS_MAX_PAGE_SIZE`: Server-enforced maximum (100)
- `MESSAGES_DEFAULT_PAGE_SIZE`: Default limit (50)
- `MESSAGES_MAX_PAGE_SIZE`: Server-enforced maximum (200)

**Frontend** ([../../web/src/config.ts](../../web/src/config.ts)):
- `CONVERSATION_ITEM_HEIGHT_PX`: Estimated item height (46px)
- `CONVERSATIONS_MIN_PAGE_SIZE`: Minimum items (15)
- `VIEWPORT_BUFFER_MULTIPLIER`: Buffer for page size calculation (1.5x)
- `LOAD_MORE_THRESHOLD_PX`: Distance from bottom to trigger loading more conversations (200px)
- `LOAD_OLDER_MESSAGES_THRESHOLD_PX`: Distance from top to trigger loading older messages (200px)
- `INFINITE_SCROLL_DEBOUNCE_MS`: Scroll handler debounce (100ms)

## Key Files

- [components/scroll-session/](../../web/src/components/scroll-session/) - the session: `session.ts` (modes), `geometry.ts` (the positions, pure), `measure.ts` (reading the list, the reader's mark), `glide.ts` (animated moves), `index.ts` (startup and observers)
- [utils/scroll-owner.ts](../../web/src/utils/scroll-owner.ts) - how the rest of the app reaches it
- [utils/programmatic-scroll.ts](../../web/src/utils/programmatic-scroll.ts) - the scroll commands and their tokens
- [utils/scroll-writes.ts](../../web/src/utils/scroll-writes.ts) - position writes, checked on the next frame
- [utils/dom.ts](../../web/src/utils/dom.ts) - `isScrolledToBottom()`, `revealInList()`, the user's scroll input
- [components/messages/](../../web/src/components/messages/) - `turn-anchor.ts` (send-to-top), `stream-follow.ts` (a growing reply), `pagination.ts`, `thumbnail-loader.ts`, `render.ts`
- [components/ScrollToBottom.ts](../../web/src/components/ScrollToBottom.ts) - the jump button and the "New messages" pill
- [core/response-scroll.ts](../../web/src/core/response-scroll.ts) - a finished reply: images in view, the batch reply's jump
- [components/Sidebar.ts](../../web/src/components/Sidebar.ts) - conversations infinite scroll
- Pagination on the server: [src/db/models/](../../src/db/models/), [conversations.py](../../src/api/routes/conversations.py), [conversation_messages.py](../../src/api/routes/conversation_messages.py), [schemas/conversations.py](../../src/api/schemas/conversations.py)

## Testing

- `web/tests/unit/scroll-session/` - the modes and geometry on a simulated list (keyboard, late content, older pages, dropped writes)
- `web/tests/e2e/scroll-session.spec.ts` - the same in real browsers, desktop and phone
- `web/tests/e2e/chat/streaming.spec.ts` - auto-scroll, the pause indicator, send-to-top (long / short / batch, re-follow)
- `web/tests/e2e/chat/conversation-switch.spec.ts`, `conversation.spec.ts`, `scroll-button.spec.ts`, `pagination.spec.ts`
- [test_routes_pagination.py](../../tests/integration/test_routes_pagination.py) - pagination endpoints

Tests run with full motion (the suite has no reduced-motion setting). What only a real iPhone shows (dropped writes, the keyboard) is in the [device checks](mobile-and-pwa.md#device-check-runner).

## See Also

- [Mobile and PWA](mobile-and-pwa.md) - iOS keyboard handling, viewport issues
- [Components](components.md) - UI component architecture
