# Scroll Behavior

Scroll behavior in the Moneypenny is complex and carefully designed to handle multiple scenarios while providing a smooth user experience. This document covers all scroll-related functionality including automatic scrolling, user interruption, image loading, pagination, and streaming.

## Table of Contents

- [Overview](#overview)
- [Scroll Scenarios Reference](#scroll-scenarios-reference)
- [Scroll-to-Bottom Behavior](#scroll-to-bottom-behavior)
- [Streaming Auto-Scroll](#streaming-auto-scroll)
- [Programmatic Scroll Wrapper](#programmatic-scroll-wrapper)
- [Cursor-Based Pagination](#cursor-based-pagination)
- [Auto-Scroll Rules (Aug 2026 audit)](#auto-scroll-rules-aug-2026-audit)
- [The session engine (behind a switch)](#the-session-engine-the-default)
- [Race Conditions and Edge Cases](#race-conditions-and-edge-cases)
- [Key Files](#key-files)
- [Testing](#testing)

## Overview

The application implements sophisticated scroll behavior that:

- Automatically scrolls to bottom when opening conversations
- Handles lazy-loaded images gracefully
- Provides interruptible auto-scroll during streaming
- Maintains scroll position during pagination
- Prevents scroll hijacking when users are browsing history

**CRITICAL**: This behavior took significant effort to get right. Before modifying any scroll-related code, understand all scenarios and ensure changes don't break them.

## Scroll Scenarios Reference

| Scenario | Expected Behavior | Key Files |
|----------|-------------------|-----------|
| **Opening a conversation** | Scroll to bottom immediately, then smooth scroll again after all images load | `renderMessages()`, `enableScrollOnImageLoad()` |
| **Opening conversation with images** | Initial scroll to bottom (makes images visible), IntersectionObserver triggers thumbnail fetches, smooth scroll after all images finish loading | `messages/image-load-scroll.ts`, `messages/thumbnail-loader.ts`, `messages/render.ts` |
| **Sending a new message (batch)** | User message added → loader added → **send-to-top**: the turn glides under the header, the loader reserves room → the reply takes over the reservation, view stays | `showLoadingIndicator()`, `anchorTurn()`, `renderBatchReply()` |
| **Sending a new message (streaming)** | User message added → streaming bubble added → **send-to-top** (turn under the header, reply grows below, view stays; the scroll button, pulsing, once it runs past the screen) → no move at the end | `addStreamingMessage()`, `anchorTurn()`, `autoScrollForStreaming()` |
| **Auto-scroll during streaming** | Content auto-scrolls as tokens arrive, keeping latest content visible | `autoScrollForStreaming()` in `messages/stream-follow.ts` |
| **User scrolls up during streaming** | Auto-scroll pauses immediately, scroll button highlights with pulsing animation | `setupStreamingScrollListener()`, `setStreamingPausedIndicator()` |
| **User scrolls back to bottom during streaming** | Auto-scroll resumes automatically, scroll button returns to normal | streaming scroll listener threshold check |
| **Streaming completes** | Scroll button indicator cleared automatically | `cleanupStreamingContext()` |
| **Click scroll-to-bottom button** | Smooth animated scroll to bottom | `ScrollToBottom.ts`, `scrollToBottom()` |
| **Images loading after initial render** | Track all pending images, smooth scroll only after ALL finish loading | `pendingImageLoads` counter, `scheduleScrollAfterImageLoad()` |
| **User scrolled up when images finish loading** | NO scroll (user is browsing history, don't hijack position) | `safelyDisableScrollOnImageLoad()` |
| **PWA keyboard opens** | Scroll input into view using visualViewport API | `MessageInput.ts` `isIOSPWA()` check |
| **Conversation switch during streaming** | Clean up streaming context if switching away, restore if switching back | `cleanupStreamingContext()`, `restoreStreamingMessage()` |
| **Loading older messages with images** | Track image loads and re-adjust scroll position as images load | `trackPrependedImagesForScrollAdjustment()` |

## Scroll-to-Bottom Behavior

The app automatically scrolls to the bottom when loading conversations and when new messages are added, but handles lazy-loaded images specially to avoid scrolling before images have loaded and affected the layout.

The jump-to-latest button floats centred above the composer. Where the chat
area is at least 944px wide (a `main` container query in `buttons.css`) it
waits in the gutter right of the reading column instead, off the text (Dec 20
2026: centred, it covered a table's middle column on desktop).

### How It Works

1. **Initial conversation load**: When `renderMessages()` is called, it always scrolls to bottom immediately to ensure latest messages are visible and images at the bottom become visible (triggering IntersectionObserver). "Immediately" means synchronously, before the first paint, and again two frames later for what lays out late. With only the deferred scroll, a switched-to chat painted at its top and then jumped (Dec 2026, seen in Dia as a flash). The E2E test "a chat switched to is at its end from its first frame" guards it. The follow-up scroll stands down when the list has moved up since: otherwise a user who scrolled up within those two frames was pulled back to the end (CI WebKit, "does not hijack scroll when user scrolls up to view history"; guarded by "a scroll up right as a chat opens is not undone by the opening").
2. **Track image loads**: Each image that starts loading increments a `pendingImageLoads` counter
3. **Wait for completion**: The code waits for each image's `load` event (not just the fetch) to ensure it has fully rendered
4. **Debounced smooth scroll**: When all images finish loading (`pendingImageLoads === 0`), a smooth scroll animation is triggered after layout has settled
5. **Smooth animation**: Uses custom ease-out-cubic easing with duration based on scroll distance (300-600ms)

### New Message Additions

When a new message with images is added (via `sendBatchMessage()` or `finalizeStreamingMessage()`):

- Checks if the message has images that need loading (images without `previewUrl`)
- Checks if user was already at the bottom (`isScrolledToBottom()`)
- If both conditions are true: calls `enableScrollOnImageLoad()` so images are tracked when observed
- **Batch mode**: Message is added via `addMessageToUI()` (images are created and observed synchronously)
- **Streaming mode**: Images are added via `renderMessageFiles()` in `finalizeStreamingMessage()` (images are created and observed synchronously)
- Scrolls to bottom immediately (non-smooth) to ensure images are visible
- Uses double `requestAnimationFrame` to ensure scroll completed and layout settled
- Fallback: Checks if images are visible but haven't started loading, and re-observes them to trigger intersection check
- IntersectionObserver fires for visible images (either immediately or after re-observation)
- Scroll happens automatically after all images finish loading
- If no images or user wasn't at bottom: scrolls immediately (if at bottom)

### Smooth Scroll Implementation

- Custom animation in `scrollToBottom()` with ease-out-cubic easing
- Used both for button clicks and automatic scrolls after image loading
- Prevents abrupt flashing when images load and push content down

### User Scroll Detection

The app tracks user scrolls to disable auto-scroll when the user is browsing history:

- A scroll listener is set up when `enableScrollOnImageLoad()` is called
- Uses **direction-based detection**: only disables scroll mode when `scrollTop` DECREASES (user scrolled up)
- This prevents false positives when images loading above viewport increase `scrollHeight` (which increases distance from bottom but doesn't change `scrollTop`)
- Tracks `previousScrollTopForImageLoad` to detect scroll direction
- This prevents hijacking the scroll position when the user is viewing older messages
- **Critical**: The scroll listener distinguishes between user scrolls and programmatic scrolls (see Programmatic Scroll Wrapper section)

**Note**: Streaming auto-scroll uses a different approach - `wheel`/`touchmove` events instead of direction-based detection. See [Streaming Auto-Scroll](#streaming-auto-scroll) for details.

### Scroll Hijacking Prevention

When images load while the user is scrolled up, the system checks scroll position at multiple points to prevent race conditions:

- **Image load completion**: When an image finishes loading, the handler immediately checks scroll position using `isScrolledToBottom()` BEFORE decrementing `pendingImageLoads`. This prevents a race condition where layout changes from image loading could make the scroll position appear >200px from bottom, causing incorrect disabling. By checking BEFORE, we capture the state before layout changes affect the check.
- **Scheduled scroll protection**: The `isSchedulingScroll` flag prevents the user scroll listener from disabling scroll mode while a scroll is actively being scheduled. This prevents false positives from layout shifts during image loading.
- **Safe disable function**: `safelyDisableScrollOnImageLoad()` checks `isSchedulingScroll` before actually disabling scroll mode. This centralizes the logic and prevents race conditions.
- **Scheduled scroll**: `scheduleScrollAfterImageLoad()` re-checks `shouldScrollOnImageLoad` inside nested RAFs and ignores scroll-away checks when `isSchedulingScroll` is true (layout changes can cause false positives).
- **Final verification**: Verifies the user is still at/near the bottom using `isScrolledToBottom()` before actually scrolling
- If the user has scrolled up at any point, disables scroll mode immediately and returns early (prevents hijacking)

## Streaming Auto-Scroll

During streaming responses, a separate scroll system manages auto-scrolling to keep the latest content visible while allowing user interruption.

### How It Works

1. **Initial state**: When `addStreamingMessage()` is called, it checks if user is at bottom
2. **Scroll listener**: A streaming-specific scroll listener is set up to detect user scroll
3. **Auto-scroll during streaming**: `autoScrollForStreaming()` scrolls to bottom after each content update (thinking, tool, token)
4. **User interruption**: If user scrolls up (scrollTop decreases), auto-scroll is paused **immediately**
5. **Auto-scroll resume**: If user scrolls back to bottom, auto-scroll resumes automatically (with debounce)
6. **Cleanup**: When streaming ends (success or error), the scroll listener is cleaned up

### Key Behaviors

- **Interruptible**: User can scroll up during streaming to read history - auto-scroll pauses immediately
- **Resumable**: User can scroll back to bottom to resume auto-scroll (with 150ms debounce)
- **Threshold-based**: Uses 100px threshold to determine "at bottom" state for resume detection
- **Event-based detection**: Uses `wheel` and `touchmove` events to detect user scroll interaction

- **Only vertical input counts**: swiping a wide table, code block or formula sideways is not scrolling away ([scroll-gesture.ts](../../web/src/utils/scroll-gesture.ts), shared with the scroll button)

### Why Event-Based Detection

The scroll listener must distinguish user scrolls from layout changes (like images loading). We use `wheel` and `touchmove` events instead of scroll direction detection because:

1. **Reliable**: These events ONLY fire on actual user input (mouse wheel, trackpad, touch)
2. **No false positives**: Image loading can change `scrollTop` without user interaction, but never fires wheel/touchmove
3. **Layout-shift safe**: Content additions or layout shifts don't trigger these events

The previous direction-based approach (tracking `scrollTop` decreases) had issues when images loaded above the viewport - they could change `scrollTop` and incorrectly pause auto-scroll.

### Send-to-top (Oct 2026)

The ChatGPT / Claude.ai pattern ([turn-anchor.ts](../../web/src/components/messages/turn-anchor.ts)). Sending pins the user message to the bottom, then the reply placeholder (streaming bubble or batch loader) arrives and `anchorTurn()` glides the turn up so the user message sits just under the floating header (`scroll-padding-top`). Continue anchors the new bubble itself. A user message taller than the screen scrolls only far enough to keep `TURN_REPLY_MIN_VISIBLE_PX` of the reply in view. Only taller than the band: a message that fits stays whole at the top even when less than that much reply fits under it - the offset used to apply whenever message + 160px overflowed, so the iOS keyboard's short band (list 490px) slid a one-line message under the header, mid-stream too (device check, Oct 26 2026).

- **Reserved space**: a short reply in a short chat can't reach the top on its own, so the reply element gets a `min-height` (`data-turn-space`) filling the band to the composer. It stays when the turn ends (`finishTurn`, Dec 2026, user's decision): finishing moves nothing, and the empty area below a short answer is the price. A reply that outgrew its space gives it up at once, with nothing to see; otherwise it goes when something is added below the reply or the reply is deleted (a `MutationObserver` on the list). From Oct to Dec 2026 the end of the reply animated it away, so the question and the answer slid down as they were being read. A new turn or re-render drops any leftover (`releaseTurnSpace` / `resetTurnAnchor`). The batch reply takes the loader's reservation via `reserveTurnSpace()` **in the same task** the loader is removed — any layout read in between lets the browser clamp the position first.
- **No chasing**: anchored streams start with `shouldAutoScroll = false`. Once the reply runs past the screen the scroll button shows with a soft pulse ring (`streaming-paused`): a plain chevron, no label - it labelled the reply the user was watching "New messages". The labelled pill is only for messages that are new (`has-new-messages`: merged in from another device). Tapping it, or the user scrolling to the real bottom (`STREAMING_RESUME_THRESHOLD_PX`, 16px — not the 200px follow threshold: the anchored view already sits at the reserved bottom, so any small scroll re-armed following), switches following back on. Programmatic scrolls never re-arm it.
- **No end-of-turn jump** for long answers: an anchored reply that wasn't re-followed stays in place (`settleAnchoredReply`); a followed one stays at the bottom and so does a short one, with its reserved space. The old read-from-start jump (`scrollToFinishedStreamMessage`) is gone; `RESPONSE_JUMP_MIN_VIEWPORT_RATIO` only steers an unanchored batch reply.
- **Reduced motion**: `scrollToBottom`/`scrollToPosition` and the native `scrollIntoView` calls jump instead of animating under `prefers-reduced-motion: reduce`.
- **Robustness pass (Oct 10 2026, from a full audit):**
  - **Programmatic-scroll tokens** (`beginProgrammaticScroll` / `endProgrammaticScroll` in utils/programmatic-scroll.ts) replace the single global flag: overlapping scrolls each hold a token, smooth ones until their animation actually ends (the animators take an `onDone`, fired on finish, abort or cancel), and every token expires after 3s so a missed end can't mute user scrolls.
  - **Every turn end goes through `settleTurnFor(convId)`**: stream cleanup, batch send/resume, stream recovery - not only a normal done. A turn that ended without a reply has nothing to hold, and the list must get its bottom-align back.
  - **The user takes over**: touchstart / wheel / scroll keys on `#messages` cancel any smooth scroll (they used to fight a press-and-hold for up to 600ms). Following resumes only on a DOWNWARD move to the real bottom (not the anchored reserved bottom, not iOS's rubber-band bounce).
  - **Band changes hold the anchor** (`isAtTurnAnchor` / `holdTurnAnchor`): the iOS keyboard opening/closing and composer resizes re-fit the reservation and keep the turn put instead of pinning it under the header. The anchor is stored relative to the turn element, so content inserted above it doesn't skew it; an anchor whose element left the DOM (agents/planner/data views) is no anchor.
  - **Composer clearance is a `::after` spacer, not padding-bottom**: WebKit counts a scroll container's padding-bottom only once the content overflows, so a shrinking reservation dropped it and the turn fell (iOS). `bottomInset()` in turn-anchor.ts reads spacer + gap.
  - **Scroll-to-bottom button**: the bottom animation retargets on content AND viewport height changes and ends with a settle phase (pinned until the height has been stable for 400ms of the settle itself, max 1.5s - also under reduced motion; until Nov 2026 the stability clock started at the animation's start, so any curve of 400ms+ ended the settle on its last frame and content landing just after - the actions row, a diagram - left the list short), a tap during a still-loading "rest of the conversation" is ignored (the load itself is single-flight), and the scroll is marked ours (the header no longer hides on tap). A tap while the list still coasts from a flick used to do nothing - see **Outside forces** below.
  - Anchoring a turn disarms the open's image-load scroll mode (it chased anchored replies to their end); the "New messages" pill (`has-new-messages`) clears on any list re-render; the thinking-trace collapse compensation applies unless really at the bottom.
- **Pitfalls found shipping it** (each has an E2E in `Chat - Send-to-top` / `program auto-start on a phone`):
  - The anchored view sits *at its reserved bottom*, so every "pin if at bottom" path fires on it. `applyCompactionMarkers` (runs after every turn) now returns early when no divider changed and checks a 1px bottom, and `composer-height.ts` re-fits the reservation (`refreshTurnSpace`) instead of pinning when a turn is anchored (the sports quick-actions bar grows the composer after the reservation). Any new "re-pin if at bottom" code must check `isTurnAnchored()`.
  - Measure with `offsetTop`, not `getBoundingClientRect`: entrance animations transform new messages.
  - **Never `display:none` the reply placeholder**: it carries the reserved space. A send with attachments hides the streaming bubble until the server acks the upload (`awaiting-upload`); as `display:none` that dropped the reservation, the glide clamped at the bottom and the message stayed there (device). It is `visibility: hidden` now. Batch mode does the same with its loader (`showLoadingIndicator(awaitingUpload)`, revealed when the XHR body is sent - `upload.onload` reports 100%, as progress events alone may never get there); it used to show no loader with attachments, so the turn never anchored.
  - While anchored, `.messages.turn-anchored` drops the first message's bottom-aligning `margin-top: auto`; it collapsed/expanded as the batch loader was swapped for the reply and moved every measurement.
  - The turn element is any non-assistant message before the reply (`.message:not(.assistant)`): a program's auto-start sends a `.trigger-message` chip, not a user bubble. Views that clear `#messages` themselves (sports/language) call `resetTurnAnchor`.

## Programmatic Scroll Wrapper

The app uses a programmatic scroll wrapper to distinguish between user-initiated scrolls and app-initiated scrolls, preventing the user scroll listener from incorrectly disabling auto-scroll.

### Why It Exists

- The user scroll listener disables auto-scroll when the user scrolls up (browsing history)
- Without the wrapper, programmatic scrolls (from `scrollToBottom()`, `renderMessages()`, etc.) would be detected as user scrolls
- This would cause auto-scroll to be disabled immediately after the app scrolls, breaking the scroll-on-image-load behavior

### How It Works

- `programmaticScrollToBottom()` automatically sets programmatic scroll markers before and after scrolling
- The scroll listener checks `isProgrammaticScroll` flag and ignores programmatic scrolls
- **User input beats the marker** (Oct 2026): a programmatic window outlives an animation the user's own input aborted (`SCROLL_PROGRAMMATIC_RESET_DELAY_MS`), so the image-load guard only ignores a scroll inside it when the user did not scroll recently (`userScrolledRecently()`). Before, a scroll-up right after a reply settled was dropped, the chase stayed on, and the next image load pulled the user back to the bottom - found with the E2E scroll log (`installScrollLog`)
- **Room for notices that stay up** (Dec 2026, `core/notice-insets.ts`): the list's spacers add `--notice-top` (the spend banner's height + 12px) and `--notice-bottom` (from the stack bottom to the highest *lasting* toast - `toast-lasting`: no timeout or pinned, i.e. offline and the update notice - + 12px), so neither covers a chat's first or last lines; short-lived toasts get no room (the thread would jump twice). On a change it keeps the reader's place the way `composer-height.ts` does (re-pin a bottom reader a frame later, re-fit an anchored turn, else `shiftBy` the top change). E2E: `notice-room.spec.ts`
- **A deferred re-pin re-checks for user input** (Oct 2026): a re-pin decided on a stale `wasAtBottom` and run a frame later (`composer-height.ts`) must skip if `userScrolledSince(<when the state was read>)` - otherwise a scroll-up in that frame is yanked back to the bottom. Same rule for any `requestAnimationFrame`/timer-deferred scroll
- Markers are cleared after a short delay (150ms) to ensure scroll events have fired

### When to Use

**Always use `programmaticScrollToBottom()`** instead of raw `scrollToBottom()` for any programmatic scroll operations.

This includes:
- Scrolling after rendering messages
- Scrolling after adding new messages
- Scrolling after images load
- Any other app-initiated scroll operations

### Usage Example

```typescript
import { programmaticScrollToBottom } from './utils/programmatic-scroll';

// Instead of:
scrollToBottom(container, false);

// Use:
programmaticScrollToBottom(container, false);

// For smooth scrolling:
programmaticScrollToBottom(container, true);
```

### Implementation Details

- `markProgrammaticScrollStart()` - Sets flag before scroll
- `markProgrammaticScrollEnd()` - Clears flag after scroll (with 150ms delay for scroll events)
- `programmaticScrollToBottom()` - Convenience wrapper that handles markers automatically
- For smooth scrolls, waits 700ms before clearing the flag (smooth scroll takes 300-600ms)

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
- Uses `IntersectionObserver` to detect when user scrolls near bottom
- Automatically fetches next page when threshold reached (200px from bottom)
- Shows loading spinner during fetch
- Debounced scroll handler (100ms) to avoid excessive checks

**2. Messages older pagination** ([../../web/src/components/messages/pagination.ts](../../web/src/components/messages/pagination.ts)):
- Scroll listener detects when user scrolls near the top (within 200px)
- Automatically fetches older messages when threshold reached
- Prepends messages to UI while maintaining scroll position
- Shows loading indicator at top during fetch
- Debounced scroll handler (100ms) to avoid excessive checks
- **Disabled during streaming**: Older messages loading is skipped when streaming is active to prevent interference with streaming auto-scroll
- Cleanup function ensures proper listener removal on conversation switch

**3. Dynamic page sizing**:
- Conversations: Based on viewport height, ~60px per item, minimum 15 items
- Messages: ~120px per message estimate, minimum 20 items
- Buffer multiplier (1.5x) ensures smooth scrolling without gaps

### Configuration

**Backend** ([../../src/config.py](../../src/config.py)):
- `CONVERSATIONS_DEFAULT_PAGE_SIZE`: Default limit (30)
- `CONVERSATIONS_MAX_PAGE_SIZE`: Server-enforced maximum (100)
- `MESSAGES_DEFAULT_PAGE_SIZE`: Default limit (50)
- `MESSAGES_MAX_PAGE_SIZE`: Server-enforced maximum (200)

**Frontend** ([../../web/src/config.ts](../../web/src/config.ts)):
- `CONVERSATION_ITEM_HEIGHT_PX`: Estimated item height (60px)
- `MESSAGE_AVG_HEIGHT_PX`: Estimated message height (120px)
- `CONVERSATIONS_MIN_PAGE_SIZE`: Minimum items (15)
- `MESSAGES_MIN_PAGE_SIZE`: Minimum items (20)
- `VIEWPORT_BUFFER_MULTIPLIER`: Buffer for page size calculation (1.5x)
- `LOAD_MORE_THRESHOLD_PX`: Distance from bottom to trigger loading more conversations (200px)
- `LOAD_OLDER_MESSAGES_THRESHOLD_PX`: Distance from top to trigger loading older messages (200px)
- `INFINITE_SCROLL_DEBOUNCE_MS`: Scroll handler debounce (100ms)

## Auto-Scroll Rules (Aug 2026 audit)

The scroll behavior is the most annoyance-sensitive UX area (regressions here hurt daily use more than visual bugs). Key mechanics after the Aug 2026 audit:

- **One follow threshold**: every "is the user following?" decision uses `SCROLL_USER_DETECTION_THRESHOLD_PX` (200px) — `SCROLL_BOTTOM_THRESHOLD_PX` aliases it and `isScrolledToBottom` defaults to it. Don't introduce new distance constants for the same question.
- **Streaming pause** ([stream-follow.ts](../../web/src/components/messages/stream-follow.ts)): wheel/touchmove pause immediately; the scroll handler additionally pauses on **direction** (an upward, non-programmatic move landing away from the bottom) to cover scrollbar drags and keyboard scrolling. Never pause on position alone — streaming growth changes `scrollHeight` and produced false positives historically.
- **Scroll-button tap re-arms follow synchronously** (`setOnJumpToBottom` hook) — the debounced position-based resume can miss while tokens grow `scrollHeight` during the smooth animation. While paused mid-stream, the button pulses (no label: see Send-to-top).
- **End-of-turn**: see Send-to-top above — anchored turns don't move when the reply finishes.
- **Scrolls to an element clear the floating header** (Oct 2026): the header/toolbar float OVER the list, so `.messages` sets `scroll-padding-top` to the header spacer + list gap, and `scrollToElementTop` subtracts it (native `scrollIntoView` honours it already). Without it an element's first line landed under the header.
- **Older-page image compensation is per image** (`trackPrependedImagesForScrollAdjustment`): only the prepended page's images, each adding its own growth when it sits above the viewport. Comparing whole-list `scrollHeight` against the page-load baseline counted everything that grew since (a streamed reply) and threw the list down. The baseline height is taken before the loader goes in (it's gone again before compensation runs).
- **`overflow-anchor: none` on `.messages`**: scroll anchoring is manual (pagination prepend compensation + image-load adjustment); browser anchoring on top of it double-adjusted.
- **Mobile keyboard** ([core/keyboard-viewport.ts](../../web/src/core/keyboard-viewport.ts)): the fixed 100vh layout means keyboards OVERLAY the page. The visualViewport overlap becomes `--keyboard-inset` (shrinks `html/body` height) and the messages view re-pins to the bottom when the user was following. Guards: pinch zoom (`scale !== 1`), no editable element focused, overlaps under `KEYBOARD_INSET_MIN_PX`.
- **Thinking-trace collapse compensation**: finalizing the trace shrinks content above a reader scrolled below it — `finalizeThinkingIndicator` measures the height delta and restores `scrollTop`. Opening and closing the details by hand is compensated in `ThinkingIndicator.ts` (`keepingInPlace`, write reason `thinking-toggle`).
- **Don't touch** `scheduleScrollAfterImageLoad` in [image-load-scroll.ts](../../web/src/components/messages/image-load-scroll.ts) without a confirmed bug — it's correct-by-heavy-defense with dedicated regression E2E tests (2-image races in conversation.spec.ts).

### Outside forces (Oct 10 2026, iOS)

Our scrolls run while things we don't control move the list. Reading only our own code paths missed these; check every new scroll against this list:

- **Momentum.** A tap on the scroll button (outside `#messages`) doesn't stop iOS coasting, and iOS drops `scrollTop` writes while a list coasts. The button and the send glide call `stopMomentumScroll` (an overflow toggle, touch devices only) and pass `ignoreMomentum`.
- **Who counts as the user.** An outside move cancels a smooth scroll (`scrollToBottom`, `scrollToPosition`) only after real input: touchmove, wheel, scroll keys, or a mouse press (scrollbar drag), via `noteUserScrollIntent`. Automatic scrolls (follow, merges, image re-pins) also yield to input in the 1.5s before they started (`USER_SCROLL_MOMENTUM_MS`: the coast after a flick up is the user reading); `ignoreMomentum` scrolls only count input after their start. A tap on the scroll button also retires the earlier input (`forgetUserScrollIntent`): it is the user's newest intent, and inside the 1.5s window the image-load guard took the coast left over from the flick before the tap for the user scrolling up and cancelled the button's own jump (Nov 2026). Moves with no input are layout: keyboard-close clamps, a reservation re-fit. A test that "scrolls up" must send input (a wheel) - a bare `scrollTop` write is not the user.
- **The list resizing** (iOS keyboard, viewport, composer). `initTurnAnchorResizeHold` (turn-anchor.ts) observes `#messages`: in an anchored turn it re-measures the anchor offset (a message taller than the band is anchored lower so the reply's start shows - that offset depends on the band height), re-fits the reservation, retargets a send glide in flight, and puts a view that sat on the anchor back. Device log: sent with the keyboard open (list 490px), it closed mid-glide (874px), the clamp moved the list 220px, the glide aborted and the turn stayed at the bottom. The keyboard and composer handlers never bottom-pin an anchored turn (`isTurnAnchored()`, not "at the anchor": mid-glide it isn't yet).
- **Landing.** `scrollToPosition` re-writes its target after the curve until it sticks (500ms bound).
- **Position-based decisions** use the same rule (`userScrolledRecently()`): the image-load chase switches off on a move up only with input in it (a keyboard-close clamp or a reservation release switched it off - later images then left a gap); streaming follow re-arms at the bottom only with input (an anchored short reply sits within the 16px resume threshold, so a layout nudge re-armed it and the reply was chased once it outgrew the screen). Scroll keys count as input page-wide (not in text fields or buttons).
- **Holds vs glides.** The keyboard's delayed anchor holds (150/350/600ms) skip while a send glide runs (they jumped it to its end, the next frame pulled it back); `stopMomentumScroll` never toggles overflow under a finger moving on the list; the orientation restore leaves an anchored turn to the resize observer, skips when the user scrolled since the rotation, and is marked programmatic.
- **Distance to the bottom changing without a scroll** (late content, resizes): the scroll button re-checks on a ResizeObserver over the list and its messages, not only on scroll events.
- **Diagnosis**: the kbdebug overlay (5 taps on the title) logs `glide-*`, `bottom-*`, `composer`, `anchor-*` events.

Not yet handled (needs a device check): pagination's prepend compensation and other one-shot `scrollTop` writes are not verified if iOS drops them during a coast.

**Tests run with full motion** (the suite has no reduced-motion setting).

### The hiding top bar (phones)

[header-hide.ts](../../web/src/components/header-hide.ts) slides the bar away once the user has scrolled 16px down a chat (`HEADER_HIDE_AFTER_PX`) and brings it back after 32px up, within 140px of the start, when another chat or page opens, and with a new turn (`anchorTurn`). It only watches the list: the bar floats over the text, so nothing moves.

- **Only the user's scrolling counts** (`userScrolledRecently()`, no programmatic token): following a reply or a glide never moves the bar.
- **Positions are clamped to the list's range**, so the rubber band at the end is not a scroll up.
- **Position corrections are taken off** (`scrollCompensationPx()` in `utils/scroll-writes.ts`): an older page loading above moves `scrollTop` by its height, which would read as a long scroll down.
- The fade at the top (`.main::before`) slides up with the bar and ends just below the status bar, so text never runs into the clock.
- Chats only: not the planner (its bar is its navigation) and not pages without messages.

## The session engine (the default)

Everything above describes the old engine. Its replacement, `components/scroll-session/`, is on for everyone since Dec 17 2026; after some days of daily use it becomes the only one and the old code goes.

**Switch**: Admin tools > Device checks > New scrolling. On unless turned off there, per device (`localStorage.scrollEngine = 'old'`, [scroll-engine.ts](../../web/src/utils/scroll-engine.ts)), read once per load, so it restarts the app. Device check runs and layout reports carry `kbN-session` as their build marker, which is how the two engines are compared.

**One owner, three modes.** `ScrollSession` is the only code that writes the list's position while it is on:

| Mode | Keeps | Entered by |
|------|-------|-----------|
| FOLLOW | the end of the chat above the composer | opening a chat, the jump button, scrolling back to the end |
| TURN | the sent message under the top bar | sending |
| READ | what the user is looking at, where it is | any scroll by the user, search and other jumps to a message |

- **Anything else only changes the geometry**: a growing reply, a late image, an older page, the keyboard, a collapsing thinking block. A `ResizeObserver` on the list and its messages calls `reconcile()`, after layout and before paint, which puts the list where its mode says. No per-feature corrections.
- **READ marks the innermost block at the top of the readable area** and moves by as much as the block moved. While the user is scrolling only that shift is added. Marks are always in messages, never the older-page loader, which goes away.
- **A shift iOS ignored is made up at rest.** iOS drops a `scrollTop` write while the list coasts, and the content then jumps under the reader by the shift (device checks Dec 20 2026: 3 of 6 artifact resize corrections dropped mid-coast, each the whole 240px; both older-page corrections landed). `writeScrollTop` reports a dropped write on the next frame (`onDropped`), the session adds its shift to `owed` and waits for rest, and `rest()` moves the list by it once (`isRetry`), before deciding the mode. Every correction books its drop, also one made while no scroll is counted: a list iOS moves too slowly to report one ignores writes too (`[kb22]` made up none of 3 drops, Dec 20 2026). Retrying while it still coasts would fight the finger; a command (follow, a turn, a jump) drops what is owed. The old engine has no retry.
- **The room a sent message needs below it** is one CSS variable (`--turn-reserve`), not heights on messages.
- **The rest of the app asks through `utils/scroll-owner.ts`**: `scrollOwner(list)` is null with the old engine. The old corrections return early when there is an owner. One tells it instead: folding the thinking details from their end moves the list by what the answer moved (`shiftBy`).
- A scroll nobody announced (the scrollbar, the clock tapped, a screen reader) counts as the user's, unless the browser did it: the list is where it was, or at the end of a size it no longer fits (until Dec 17 2026 any change of geometry counted as the browser's, so a scroll up in the frame a reply grew in was undone).
- **The list is at rest only where it was last seen**: a busy page can deliver the scroll event after the rest timer, and settling then put the reader back where the scroll began (4 of 4 runs on Linux WebKit, Dec 17 2026). `rest()` takes an unreported move as the user's and waits again.

**Tests**: `tests/unit/scroll-session/`, `tests/e2e/scroll-session.spec.ts`, and the whole E2E suite (`SCROLL_ENGINE=old` runs any spec on the old engine).

## Race Conditions and Edge Cases

### Race Conditions Handled

1. **Image load timing**: The scroll listener has a 100ms debounce, but images can load faster than that. Without the immediate scroll position check in the image load handler, an image could finish loading while `shouldScrollOnImageLoad` is still `true` (because the debounced handler hasn't run yet), causing an unwanted scroll. The fix checks scroll position synchronously when the image finishes loading, ensuring we never scroll when the user has scrolled up, regardless of timing.

2. **Layout shift false positives**: When images load, they cause layout shifts that can temporarily make it appear the user has scrolled away from the bottom (scrollHeight increases, making distanceFromBottom > 200px). The `isSchedulingScroll` flag prevents the user scroll listener from disabling scroll mode during these layout shifts, and `scheduleScrollAfterImageLoad()` ignores scroll-away checks when `isSchedulingScroll` is true.

3. **Cached images on initial load**: On initial load, images may load instantly from cache before IntersectionObserver fires or before we can count them. The system verifies all tracked images are actually loaded before scheduling scroll.

4. **Images above viewport**: When loading a conversation with images at the TOP (above viewport), only VISIBLE images are tracked and waited for. The `checkTrackedImagesLoaded()` function only checks images marked with `data-scroll-tracked` (visible images), not all images. Images above the viewport will lazy-load when the user scrolls up, but they don't block the initial scroll to bottom.

5. **img.complete quirk**: Per MDN, `img.complete` returns `true` for images without a `src` attribute. When counting visible images, we check `img.src && img.complete` (not `img.src || img.complete`) to correctly identify cached images that are actually loaded.

6. **Programmatic vs user scrolls**: The programmatic marker system prevents false positives from layout shifts or race conditions between scroll events and debounced handlers.

## Key Files

**Scroll Utilities:**
- [../../web/src/utils/programmatic-scroll.ts](../../web/src/utils/programmatic-scroll.ts) - Programmatic-scroll tokens, the stream-follow marker, `programmaticScrollToBottom()`
- [../../web/src/utils/dom.ts](../../web/src/utils/dom.ts) - `scrollToBottom()` with smooth animation, `isScrolledToBottom()`

**Components:**
- [../../web/src/components/messages/](../../web/src/components/messages/) - Message display modules:
  - `render.ts` - `renderMessages()`, `addMessageToUI()`
  - `image-load-scroll.ts` - Scroll after image load: `enableScrollOnImageLoad()`, `scheduleScrollAfterImageLoad()`, user scroll detection
  - `thumbnail-loader.ts` - Thumbnail lazy loading (IntersectionObserver, fetch queue), `observeThumbnail()`
  - `stream-follow.ts` - `setupStreamingScrollListener()`, `autoScrollForStreaming()`
  - `streaming-context.ts` - The streaming reply's context, `cleanupStreamingContext()`
  - `pagination.ts` - Older/newer messages infinite scroll
- [../../web/src/components/ScrollToBottom.ts](../../web/src/components/ScrollToBottom.ts) - Button component that triggers smooth scroll
- [../../web/src/components/Sidebar.ts](../../web/src/components/Sidebar.ts) - Conversations infinite scroll

**Main:**
- [../../web/src/core/response-scroll.ts](../../web/src/core/response-scroll.ts) - end-of-response scroll (`settleAnchoredReply()`, `scrollToBatchReply()`, `watchForUserScroll()`), used by [stream-done.ts](../../web/src/core/stream-done.ts) and [batch-send.ts](../../web/src/core/batch-send.ts)

**Backend:**
- [../../src/db/models/](../../src/db/models/) - `build_cursor()`, `parse_cursor()`, pagination methods
- [../../src/api/routes/conversations.py](../../src/api/routes/conversations.py), [conversation_messages.py](../../src/api/routes/conversation_messages.py) - Pagination endpoints
- [../../src/api/schemas/conversations.py](../../src/api/schemas/conversations.py) - Pagination response schemas
- [../../src/config.py](../../src/config.py) - Backend configuration

**Frontend State:**
- [../../web/src/state/store.ts](../../web/src/state/store.ts) - Pagination state management
- [../../web/src/api/conversations.ts](../../web/src/api/conversations.ts) - Pagination API methods
- [../../web/src/config.ts](../../web/src/config.ts) - Frontend configuration

## Testing

### E2E Test Coverage

Scroll behavior is comprehensively tested in E2E tests:

- `web/tests/e2e/chat/streaming.spec.ts` - "Chat - Streaming Auto-Scroll" describe block
  - `scrolls to bottom when sending a new message`
  - `auto-scroll can be interrupted by scrolling up during streaming`
  - `auto-scroll resumes when scrolling back to bottom during streaming`
  - `scroll position is maintained when scrolling up during active token streaming`
  - `rapid scrolling during streaming does not cause flicker or unexpected scroll jumps`
- `web/tests/e2e/conversation.spec.ts` - "Scroll to bottom behavior" describe block
- `web/tests/e2e/chat/conversation-switch.spec.ts` - "Chat - Conversation Switch During Active Request" describe block
- `web/tests/e2e/chat/streaming.spec.ts` - "Chat - Streaming Scroll Pause Indicator" describe block
- `web/tests/e2e/chat/conversation-switch.spec.ts` - "Chat - Conversation Switch During Streaming Scroll" describe block
- `web/tests/e2e/chat/streaming.spec.ts` - "Chat - Send-to-top" (desktop + phone: long/short/batch, re-follow)
- `web/tests/e2e/pagination.spec.ts` - Pagination tests (incl. older page keeps the reading position)

### Backend Integration Tests

- [../../tests/integration/test_routes_pagination.py](../../tests/integration/test_routes_pagination.py) - Pagination endpoint tests

## See Also

- [Mobile and PWA](mobile-and-pwa.md) - iOS keyboard handling, viewport issues
- [Components](components.md) - UI component architecture
