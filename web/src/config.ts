/**
 * Centralized configuration for the Moneypenny frontend.
 *
 * This file contains developer-configurable values like timeouts, thresholds,
 * and feature settings. For true constants (unit conversions), see constants.ts.
 *
 * Guidelines:
 * - Use SCREAMING_SNAKE_CASE for constant names
 * - Group related config together with section headers
 * - Include units in the constant name (e.g., _MS, _PX, _BYTES)
 * - Add comments explaining non-obvious values
 * - Import and use base constants from constants.ts
 */

import {
  MS_PER_SECOND,
  MS_PER_MINUTE,
  MS_PER_DAY,
  BYTES_PER_MB,
} from './constants';

// =============================================================================
// localStorage Keys
// =============================================================================

/** Main app state storage key (Zustand persist) */
export const STORAGE_KEY_APP_STATE = 'ai-chatbot-storage';

/** Voice input language preference */
export const STORAGE_KEY_VOICE_LANG = 'voice-input-lang';

/** Dismissed version banner storage key */
export const STORAGE_KEY_VERSION_DISMISSED = 'ai-chatbot-version-dismissed';

/** The chat list kept on the device, drawn at startup until the server's arrives */
export const STORAGE_KEY_CONVERSATION_LIST = 'ai-chatbot-conversation-list-v1';

/** Chats kept on the device: the server's first page (CONVERSATIONS_DEFAULT_PAGE_SIZE) */
export const LIST_CACHE_MAX_ENTRIES = 30;

/** Wait after the chat list changes before saving it on the device */
export const LIST_CACHE_WRITE_DEBOUNCE_MS = 2 * MS_PER_SECOND;

// =============================================================================
// API Client Configuration
// =============================================================================

/** Default timeout for API requests (30 seconds) */
export const API_DEFAULT_TIMEOUT_MS = 30 * MS_PER_SECOND;

/** Timeout for chat requests (5 minutes) */
export const API_CHAT_TIMEOUT_MS = 5 * MS_PER_MINUTE;

/**
 * The Quick actions sheet's Review: one model call that took 45 s on Nov 11
 * 2026 (the default 30 s timeout gave up while the server still answered) -
 * above the server's PROGRAM_REVIEW_TIMEOUT_SECONDS (60) plus the reads
 */
export const QUICK_ACTION_REVIEW_TIMEOUT_MS = 90 * MS_PER_SECOND;

/** Longest custom instructions text, chars (server: CUSTOM_INSTRUCTIONS_MAX_CHARS) */
export const CUSTOM_INSTRUCTIONS_MAX_CHARS = 8000;

/** Longest answer-feedback "Other" note, chars (server: FEEDBACK_NOTE_MAX_CHARS) */
export const FEEDBACK_NOTE_MAX_CHARS = 300;

/**
 * The steps the Review shows while it waits, in the work's real order (read
 * the setup, read the chat, the model call, the checks), advanced on a timer:
 * there are no progress events from one model call
 */
export const QUICK_ACTION_REVIEW_PHASES: readonly { afterSeconds: number; text: string }[] = [
  { afterSeconds: 0, text: 'Reading your quick actions and instructions…' },
  { afterSeconds: 3, text: 'Going through your recent chats…' },
  { afterSeconds: 10, text: 'Looking for repeated requests and corrections…' },
  { afterSeconds: 22, text: 'Checking each suggestion…' },
];

/** Settings' instructions Review: the same kind of wait, its own steps */
export const INSTRUCTIONS_REVIEW_PHASES: readonly { afterSeconds: number; text: string }[] = [
  { afterSeconds: 0, text: 'Reading your instructions and memories…' },
  { afterSeconds: 3, text: 'Going through your recent chats…' },
  { afterSeconds: 10, text: 'Looking for corrections and duplicates…' },
  { afterSeconds: 22, text: 'Checking each suggestion…' },
];

/** Timeout for individual stream reads (1 minute, backend sends keepalives every 15s) */
export const API_STREAM_READ_TIMEOUT_MS = 1 * MS_PER_MINUTE;

/** After a server-side Stop, how long to wait for the done event before aborting the reader */
/** How long a steering send waits for the server to acknowledge the turn it
 * steers (a send still connecting or uploading) before steering anyway */
export const STEER_ACK_WAIT_MS = 10_000;

export const STOP_DONE_GRACE_MS = 5 * MS_PER_SECOND;

/** Timeout for the initial chat POST to respond (before any stream event arrives) */
export const API_CHAT_CONNECT_TIMEOUT_MS = 30 * MS_PER_SECOND;

/** Delay before the single automatic retry of a transient send failure */
export const SEND_AUTO_RETRY_DELAY_MS = 2 * MS_PER_SECOND;

/**
 * A failed send is resent this long after the connection returns, the app
 * becomes visible or its conversation opens: resumed streams and lost-reply
 * checks register their requests first, and the resend must not race them
 */
export const OUTBOX_RESEND_DELAY_MS = 1000;

/** Rendered formulas kept (streaming re-renders a reply's math every frame) */
export const KATEX_CACHE_MAX_ENTRIES = 500;

/** After KaTeX failed to load, wait this long before a formula tries again */
export const KATEX_RETRY_AFTER_MS = 30 * MS_PER_SECOND;

/**
 * Only sends younger than this go again on their own: an old failed request
 * ("turn the heating off", typed offline last week) waits for the user's Retry
 */
export const OUTBOX_RESEND_MAX_AGE_MS = 24 * 60 * 60 * MS_PER_SECOND;

/**
 * Waits between one message's automatic resends; after the last it waits for
 * Retry. The device can be online with the server unreachable (a deploy, Wi-Fi
 * without internet), and every iPhone app switch fires a trigger (review)
 */
export const OUTBOX_RESEND_BACKOFF_MS = [5 * 60 * MS_PER_SECOND, 15 * 60 * MS_PER_SECOND] as const;

/**
 * Refetch schedule after a send's 409 ("already received"): the first attempt
 * landed and its turn may still be running, so keep looking for the reply
 * (about 3 min in total) instead of refetching once and leaving the message
 * unanswered - users resent it.
 */
export const SEND_CONFLICT_REPLY_POLL_DELAYS_MS = [
  1_000, 2_000, 3_000, 5_000, 5_000, 10_000, 10_000, 10_000, 15_000, 15_000, 15_000, 30_000, 30_000, 30_000,
];

/**
 * A failed lazy chunk within this long after a stale-chunk reload is a real
 * outage, not a page from before a deploy: no second reload (prevents a loop)
 */
export const STALE_CHUNK_RELOAD_GUARD_MS = 30 * MS_PER_SECOND;

/** Browser errors sent to the server per page load (one bad loop must not flood it) */
export const ERROR_REPORTS_PER_PAGE_MAX = 20;

/** Debounce for persisting the composer draft while typing */
export const DRAFT_SAVE_DEBOUNCE_MS = 300;

/** A pause in typing an agent's schedule before the server is asked what it means */
export const SCHEDULE_PARSE_DELAY_MS = 900;

/** localStorage key for the send outbox (pending/failed messages awaiting reconciliation) */
export const OUTBOX_STORAGE_KEY = 'ai-chatbot-send-outbox-v1';

/** localStorage key for the heartbeats of tabs with sends in flight (the outbox is shared by every tab) */
export const OUTBOX_TABS_STORAGE_KEY = 'ai-chatbot-send-outbox-tabs-v1';

/** How often a tab with sends in flight refreshes its heartbeat */
export const OUTBOX_TAB_HEARTBEAT_MS = 5_000;

/**
 * A tab whose heartbeat is older than this is gone (closed, crashed, frozen)
 * and its sends failed. Generous: browsers throttle a hidden tab's timers to
 * as little as once a minute.
 */
export const OUTBOX_TAB_STALE_MS = 90_000;

/** Max total base64 chars of attachments persisted per outbox entry (~1.5MB binary) */
export const OUTBOX_PERSIST_MAX_FILE_CHARS = 2_000_000;

// =============================================================================
// Client-side Image Compression
// =============================================================================

/** Long-edge cap for uploaded images (plenty for LLM vision + thumbnails) */
export const IMAGE_COMPRESSION_MAX_EDGE_PX = 2048;

/** JPEG re-encode quality for uploaded images */
export const IMAGE_COMPRESSION_JPEG_QUALITY = 0.85;

/** Images below this size are sent as-is (compression overhead not worth it) */
export const IMAGE_COMPRESSION_MIN_BYTES = 300 * 1024;

/** Compressed result must save at least this fraction to replace the original */
export const IMAGE_COMPRESSION_MIN_SAVINGS_RATIO = 0.1;

/** Maximum number of retry attempts for failed requests */
export const API_MAX_RETRIES = 3;

/** Initial delay before first retry (exponential backoff) */
export const API_RETRY_INITIAL_DELAY_MS = 1 * MS_PER_SECOND;

/** Maximum delay between retries */
export const API_RETRY_MAX_DELAY_MS = 10 * MS_PER_SECOND;

/** Jitter factor for exponential backoff (0.25 = ±25%) */
export const API_RETRY_JITTER_FACTOR = 0.25;

/**
 * Startup auth check: delays between /auth/me attempts while the server
 * can't be reached (the last one repeats). Only an auth error signs out.
 */
export const AUTH_CHECK_RETRY_DELAYS_MS = [2 * MS_PER_SECOND, 5 * MS_PER_SECOND, 15 * MS_PER_SECOND, 30 * MS_PER_SECOND];

/** HTTP status codes that are safe to retry */
export const API_RETRYABLE_STATUS_CODES = [408, 429, 500, 502, 503, 504];

// =============================================================================
// Device Location
// =============================================================================

/** Reuse a device location fix younger than this at message-send time */
export const LOCATION_MAX_AGE_MS = 5 * MS_PER_MINUTE;

/** Give up waiting for a GPS fix after this long (send without location) */
export const LOCATION_FIX_TIMEOUT_MS = 3 * MS_PER_SECOND;

// First fix when enabling the toggle: includes the permission prompt and a
// cold positioning lookup, so it gets far more headroom than send-time fixes
export const LOCATION_ENABLE_TIMEOUT_MS = 20 * MS_PER_SECOND;

// POSITION_UNAVAILABLE retries during the enable flow (macOS CoreLocation
// often reports a transient failure on cold start and succeeds moments later)
export const LOCATION_ENABLE_RETRY_DELAYS_MS = [2 * MS_PER_SECOND, 4 * MS_PER_SECOND];

// =============================================================================
// Authentication
// =============================================================================

/**
 * Refresh the token when less than 2 days remain (tokens last 7 days): a
 * 48-hour window where any app open refreshes it, so users can skip a day
 * without getting logged out.
 */
export const TOKEN_REFRESH_BUFFER_MS = 2 * MS_PER_DAY;

/** Width of the Google Sign-In button */
export const GOOGLE_BUTTON_WIDTH = 280;

/** Poll interval when waiting for Google script to load */
export const GOOGLE_SCRIPT_POLL_INTERVAL_MS = 100;

/** Give up on the Google script (blocked, offline) and show a retry instead */
export const GOOGLE_SCRIPT_TIMEOUT_MS = 10_000;

// =============================================================================
// Responsive Breakpoints
// =============================================================================

/** Mobile breakpoint width - matches CSS media queries in layout.css */
export const MOBILE_BREAKPOINT_PX = 768;

/** Below this the sidebar is a drawer - matches --page-left in variables.css and layout.css */
export const SIDEBAR_DRAWER_BELOW_PX = 960;

/** Space between a desktop menu and the button that opened it, and to the window's edges. */
export const MENU_GAP_PX = 8;

// =============================================================================
// Touch Gestures / Swipe
// =============================================================================

/** Default minimum swipe distance to trigger action */
export const SWIPE_THRESHOLD_PX = 60;

/** Width of the edge zone for sidebar swipe-to-open */
export const SIDEBAR_EDGE_SWIPE_ZONE_PX = 50;

/** Duration to trigger long-press actions (e.g., voice input language selector) */
export const LONG_PRESS_DURATION_MS = 500;

// =============================================================================
// Thumbnail Loading
// =============================================================================

/** Maximum concurrent thumbnail fetches */
export const THUMBNAIL_MAX_CONCURRENT_FETCHES = 6;

/** Initial polling delay when thumbnail is pending (ms) */
export const THUMBNAIL_POLL_INITIAL_DELAY_MS = 500;

/** Maximum polling delay for pending thumbnails (ms) */
export const THUMBNAIL_POLL_MAX_DELAY_MS = 4 * MS_PER_SECOND;

/** Maximum number of polling attempts before giving up */
export const THUMBNAIL_POLL_MAX_ATTEMPTS = 5;

// =============================================================================
// Scroll Behavior
// =============================================================================

/** Delay after programmatic scroll to reset the flag (ensures scroll events fired) */
export const SCROLL_PROGRAMMATIC_RESET_DELAY_MS = 150;

/** Distance from bottom to consider user "scrolled away" from bottom */
export const SCROLL_USER_DETECTION_THRESHOLD_PX = 200;

/** Phones: the top bar hides once the user has scrolled this far down a chat */
export const HEADER_HIDE_AFTER_PX = 16;

/** ...and returns after this much up: more, so a wobble while reading down doesn't */
export const HEADER_SHOW_AFTER_PX = 32;

/** ...and stays this close to the start, where hiding it would only show a gap */
export const HEADER_HIDE_TOP_ZONE_PX = 140;

/** Grace period after enabling scroll mode to ignore false positives */
export const SCROLL_MODE_GRACE_PERIOD_MS = 500;

/** Delay between retry attempts for checking if images are loaded */
export const IMAGE_LOAD_RETRY_DELAY_MS = 300;

/** Maximum retry attempts for image load checking */
export const IMAGE_LOAD_MAX_RETRY_ATTEMPTS = 3;

/** IntersectionObserver root margin for lazy loading */
export const INTERSECTION_OBSERVER_ROOT_MARGIN = '50px';

/** IntersectionObserver threshold for visibility detection */
export const INTERSECTION_OBSERVER_THRESHOLD = 0.1;

/**
 * Default threshold for isScrolledToBottom checks. Kept equal to
 * SCROLL_USER_DETECTION_THRESHOLD_PX so every "is the user following?"
 * decision (streaming follow, scroll button, post-send repositioning,
 * image-load scrolls) agrees - divergent thresholds made the same scroll
 * position count as "following" in one code path and not in another.
 * @alias
 */
export const SCROLL_BOTTOM_THRESHOLD_PX = SCROLL_USER_DETECTION_THRESHOLD_PX;

/**
 * Unified threshold for streaming auto-scroll detection.
 * Used consistently across:
 * - addStreamingMessage: Initial "at bottom" check
 * - setupStreamingScrollListener: Re-enable auto-scroll detection
 * - autoScrollForStreaming: Pause detection
 * - restoreStreamingMessage: Restored state "at bottom" check
 * @alias
 */
export const STREAMING_SCROLL_THRESHOLD_PX = SCROLL_USER_DETECTION_THRESHOLD_PX;

/** A smooth scroll takes this long at least and at most, by distance */
export const SMOOTH_SCROLL_MIN_MS = 300;
export const SMOOTH_SCROLL_MAX_MS = 600;

/** How long a glide keeps re-writing a target the browser didn't take */
export const SMOOTH_SCROLL_LAND_MAX_MS = 500;

/** Session engine: no scroll event for this long means the list is at rest (iOS sends one a frame while it coasts) */
export const SCROLL_SETTLE_MS = 150;

/** Debounce delay for re-enabling streaming auto-scroll when user scrolls back to bottom */
export const STREAMING_SCROLL_RESUME_DEBOUNCE_MS = 150;

/** Distance from bottom to show scroll-to-bottom button */
export const SCROLL_BUTTON_SHOW_THRESHOLD_PX = 200;

/**
 * A finished response jumps to its top (read-from-the-start) only when taller
 * than this fraction of the viewport; shorter responses finish at the bottom.
 */
export const RESPONSE_JUMP_MIN_VIEWPORT_RATIO = 0.9;

/**
 * Send-to-top: when the user's message is taller than the screen, scroll
 * only far enough that this much of the reply below it stays in view.
 */
export const TURN_REPLY_MIN_VISIBLE_PX = 160;

/**
 * A paused stream resumes following only once the user is back within this
 * distance of the real bottom. Tight on purpose: right after a send-to-top
 * the view already sits at the (reserved) bottom, so the 200px follow
 * threshold re-armed following on any small scroll and the view then chased
 * the reply down.
 */
export const STREAMING_RESUME_THRESHOLD_PX = 16;

/**
 * Minimum visualViewport overlap treated as an on-screen keyboard.
 * Filters out browser chrome show/hide and iOS accessory-bar-only changes.
 */
export const KEYBOARD_INSET_MIN_PX = 80;

/**
 * Height of iOS's floating input-assistant pill (prev/next/done) above the
 * keyboard. In STANDALONE PWAs the visual viewport excludes only the
 * keyboard itself - the pill hovers over page content unreported (Safari
 * browser tabs exclude both). Added to the keyboard inset in standalone so
 * the composer clears the pill. Device-measured (iPhone, iOS 26, Aug 2026):
 * pill occupies ~[483..526] with keyboard top at 533.
 */
export const KEYBOARD_STANDALONE_ACCESSORY_PX = 50;

/**
 * Which keyboard/layout code a bundle runs: shown as [kbN] in the kbdebug
 * overlay and sent with layout-check reports. Bump it whenever iterating on
 * keyboard-viewport.ts, so a screenshot or report names its bundle.
 */
export const KEYBOARD_BUILD_MARKER = 'kb26';

// =============================================================================
// Layout checks (core/layout-checks.ts; docs/ui/mobile-and-pwa.md)
// =============================================================================

/** Quiet time after the last viewport event before the layout counts as settled */
export const LAYOUT_CHECK_SETTLE_MS = 700;

/** A failed check is re-run this much later and reported only if it still fails */
export const LAYOUT_CHECK_CONFIRM_MS = 600;

/** Composer bottom vs the keyboard top (visual viewport bottom, minus the pill) */
export const LAYOUT_COMPOSER_GAP_TOLERANCE_PX = 20;

/** Applied --keyboard-inset vs what the formula gives for the settled viewport */
export const LAYOUT_INSET_TOLERANCE_PX = 4;

/** An anchored turn's distance from its anchor after the keyboard opened or closed */
export const LAYOUT_ANCHOR_DRIFT_TOLERANCE_PX = 8;

/** Distance from the bottom left after a scroll to the bottom finished */
export const LAYOUT_SCROLL_BOTTOM_TOLERANCE_PX = 24;

/** Layout reports per page load (each distinct failure is sent once anyway) */
export const LAYOUT_REPORTS_PER_PAGE_MAX = 5;

/** Minimum time between two layout reports; a skipped one may be sent later */
export const LAYOUT_REPORT_MIN_INTERVAL_MS = 10_000;

// =============================================================================
// Lightbox
// =============================================================================

/** Minimum horizontal swipe to navigate between lightbox images */
export const LIGHTBOX_SWIPE_MIN_PX = 50;

/** Zoom level applied by double-click/double-tap in the lightbox */
export const LIGHTBOX_ZOOM_SCALE = 2.5;

/** Maximum wheel-zoom level in the lightbox */
export const LIGHTBOX_ZOOM_MAX_SCALE = 4;

// =============================================================================
// Bottom sheets (mobile)
// =============================================================================

/** Height of the grab zone at a sheet's top edge where a drag can start */
export const SHEET_GRAB_ZONE_PX = 56;

/** A drag down past this share of the sheet's height dismisses it */
export const SHEET_DISMISS_DISTANCE_RATIO = 0.3;

/** ...or a flick at least this fast (downward), regardless of distance */
export const SHEET_DISMISS_VELOCITY_PX_PER_MS = 0.5;

/** Below this travel a release is a tap, never a flick */
export const SHEET_DISMISS_MIN_PX = 24;

/** Velocity is measured over the last stretch of the drag, not its whole length */
export const SHEET_VELOCITY_WINDOW_MS = 80;

/** Upward drags move the sheet only this fraction of the finger travel */
export const SHEET_DRAG_UPWARD_RESISTANCE = 0.2;

/** Snap-back / slide-out duration after a release */
export const SHEET_SETTLE_MS = 200;

// =============================================================================
// UI Animation Durations
// =============================================================================

/** Default toast notification display duration */
export const TOAST_DEFAULT_DURATION_MS = 5 * MS_PER_SECOND;

/**
 * Display duration for success/info toasts that carry an action (e.g. Undo):
 * long enough to reach the button, short enough not to pile up. Error and
 * warning toasts with an action stay until dismissed - they need the user.
 */
export const TOAST_ACTION_DURATION_MS = 8 * MS_PER_SECOND;

/** Toast exit animation duration */
export const TOAST_EXIT_ANIMATION_MS = 200;

// =============================================================================
// Version Banner
// =============================================================================

/** Interval between version checks (5 minutes) */
export const VERSION_CHECK_INTERVAL_MS = 5 * MS_PER_MINUTE;

// =============================================================================
// Sync Configuration
// =============================================================================

/** Interval between sync polls (1 minute) */
export const SYNC_POLL_INTERVAL_MS = 1 * MS_PER_MINUTE;

/** Threshold for triggering full sync after tab is hidden (5 minutes) */
export const SYNC_FULL_SYNC_THRESHOLD_MS = 5 * MS_PER_MINUTE;

/** Change-log pages fetched in one sync before waiting for the next poll. */
export const SYNC_MAX_CHANGE_PAGES = 10;

/** Interval for refreshing relative-time labels in the sidebar (1 minute) */
export const SIDEBAR_TIME_REFRESH_INTERVAL_MS = 1 * MS_PER_MINUTE;

/** Viewport shrink at or above this is unambiguously a keyboard, even when
 * focus detection misses (iOS can resize before focus lands) */
export const KEYBOARD_DEFINITE_SHRINK_PX = 150;

// =============================================================================
// Client-side Video Transcoding (upload-size reduction on slow connections)
// =============================================================================

/** Videos smaller than this upload as-is - transcoding isn't worth the battery */
export const VIDEO_TRANSCODE_MIN_SIZE_BYTES = 8 * 1024 * 1024;

/** Longest output dimension; sources are downscaled to fit (aspect preserved) */
export const VIDEO_TRANSCODE_MAX_DIMENSION_PX = 1280;

/** Abort a stuck transcode and upload the original after this long */
export const VIDEO_TRANSCODE_TIMEOUT_MS = 2 * MS_PER_MINUTE;

// =============================================================================
// Stream Recovery Configuration
// =============================================================================

/**
 * Retry delays for stream recovery (exponential backoff).
 * Total wait: ~15.5 seconds (500ms + 1s + 2s + 4s + 8s)
 * Aligns with typical stream duration to catch messages saved during retry window.
 */
export const STREAM_RECOVERY_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];

/** Minimum time hidden before recovery is attempted (avoid false positives from quick app switches) */
export const STREAM_RECOVERY_MIN_HIDDEN_MS = 500;

/** Debounce for recovery attempts (prevent rapid retriggers) */
export const STREAM_RECOVERY_DEBOUNCE_MS = 300;

/**
 * Polling delays for waiting for placeholder content to be filled.
 * Total: ~120s. Starts faster (2s, 3s, 5s) for quick finishes,
 * settles to 10s intervals to cover long tool chains (60-120s).
 */
export const STREAM_RECOVERY_CONTENT_POLL_DELAYS_MS = [
  2_000, 3_000, 5_000, 5_000, 5_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000,
  10_000, 10_000, 10_000,
];

// =============================================================================
// Pagination Configuration
// =============================================================================

/** Approximate height of a conversation item in pixels (for viewport calculation) */
export const CONVERSATION_ITEM_HEIGHT_PX = 46;

/** Minimum page size for conversations (floor for small viewports) */
export const CONVERSATIONS_MIN_PAGE_SIZE = 15;

/** Buffer multiplier for viewport-based page size calculation */
export const VIEWPORT_BUFFER_MULTIPLIER = 1.5;

/** Distance from bottom of scroll container to trigger loading more conversations (in pixels) */
export const LOAD_MORE_THRESHOLD_PX = 200;

/** Distance from top of scroll container to trigger loading older messages (in pixels) */
export const LOAD_OLDER_MESSAGES_THRESHOLD_PX = 200;

/** Debounce delay for infinite scroll scroll event handler */
export const INFINITE_SCROLL_DEBOUNCE_MS = 100;

// =============================================================================
// File Upload
// =============================================================================

/** Default maximum file size (20MB) */
export const UPLOAD_DEFAULT_MAX_FILE_SIZE_BYTES = 20 * BYTES_PER_MB;

/** Default maximum number of files per message */
export const UPLOAD_DEFAULT_MAX_FILES = 10;

/** Default maximum video file size (server config overrides via /api/config/upload) */
export const UPLOAD_DEFAULT_MAX_VIDEO_FILE_SIZE_BYTES = 100 * 1024 * 1024;

// =============================================================================
// Search Configuration
// =============================================================================

/** Debounce delay for search input (ms) */
export const SEARCH_DEBOUNCE_MS = 300;

/** Duration for search result highlight animation (ms) */
export const SEARCH_HIGHLIGHT_DURATION_MS = 2 * MS_PER_SECOND;

/** Number of messages to load when navigating to a search result (split between before/after) */
export const SEARCH_RESULT_MESSAGES_LIMIT = 100;

/** Distance from bottom of scroll container to trigger loading newer messages (in pixels) */
export const LOAD_NEWER_MESSAGES_THRESHOLD_PX = 200;

// =============================================================================
// Planner Configuration
// =============================================================================

/** Cache duration for planner dashboard data (5 minutes) */
export const PLANNER_DASHBOARD_CACHE_MS = 5 * MS_PER_MINUTE;

/** How long the sports and language program lists are kept (5 minutes) */
export const PROGRAMS_CACHE_MS = 5 * MS_PER_MINUTE;

// =============================================================================
// Default Values
// =============================================================================

/** Product name, shown in the header/sidebar when no conversation is active. */
export const APP_NAME = 'Moneypenny';

// =============================================================================
// Logging
// =============================================================================

/** Available log levels */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Log level priority (higher = more severe) */
export const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

/**
 * Current log level.
 * In development mode, defaults to 'debug' to show all logs.
 * In production, defaults to 'warn' to reduce noise.
 * Can be overridden by:
 * 1. localStorage.setItem('log-level', 'debug') - persists across reloads
 * 2. window.__LOG_LEVEL__ = 'debug' before app loads
 */
export const LOG_LEVEL: LogLevel = (() => {
  if (typeof window === 'undefined') {
    return 'warn';
  }

  // Check localStorage first (persists across reloads)
  try {
    const stored = localStorage.getItem('log-level');
    if (stored && stored in LOG_LEVELS) {
      return stored as LogLevel;
    }
  } catch {
    // localStorage may be unavailable
  }

  // Allow runtime override via window property
  if (
    '__LOG_LEVEL__' in window &&
    typeof (window as Record<string, unknown>).__LOG_LEVEL__ === 'string'
  ) {
    const level = (window as Record<string, unknown>).__LOG_LEVEL__ as string;
    if (level in LOG_LEVELS) {
      return level as LogLevel;
    }
  }

  // Default based on environment
  return import.meta.env.DEV ? 'debug' : 'warn';
})();
// =============================================================================
// Conversation Compaction Indicator
// =============================================================================

/**
 * Summarization passes at which the compaction chip/divider switch to a
 * warning tint. Each pass folds the previous summary into a new one, so the
 * oldest messages lose detail every time - by the third pass recall of early
 * specifics is noticeably degraded.
 */
export const COMPACTION_DEEP_GENERATION = 3;

/** Days a deleted conversation stays restorable (mirrors the server's TRASH_RETENTION_DAYS default; the trash view shows the server's purge_at) */
export const TRASH_RETENTION_DAYS = 14;

/** Most ids one bulk trash / restore request may carry (mirrors the server's CONVERSATIONS_BULK_MAX_IDS default) */
export const CONVERSATIONS_BULK_MAX_IDS = 500;

/** Hover delay before a grounding claim's card opens (devices that hover) */
export const CLAIM_CARD_HOVER_DELAY_MS = 250;

/** How long a claim stays highlighted after jumping to it from the claims list */
export const CLAIM_FLASH_MS = 1600;

// =============================================================================
// Deep Research
// =============================================================================

/** Plan limits, mirroring the server's DEEP_RESEARCH_MAX_* defaults (the server enforces them on start) */
export const DEEP_RESEARCH_MAX_SUB_QUESTIONS = 8;
export const DEEP_RESEARCH_MAX_ITEM_CHARS = 300;
export const DEEP_RESEARCH_MAX_CONTEXT_CHARS = 600;
/** An explicitly requested deep research starts after this countdown (editing the plan pauses it) */
export const DEEP_RESEARCH_AUTOSTART_SECONDS = 8;

// =============================================================================
// Artifacts
// =============================================================================

/** Tallest an inline artifact frame grows (% of the viewport); taller ones scroll inside */
export const ARTIFACT_MAX_HEIGHT_VH = 80;
/** A frame that has not said "ready" by now shows the failed card (Retry, View source) */
export const ARTIFACT_READY_TIMEOUT_MS = 5000;
/** A copied artifact's frame that says nothing for this long is named, not quoted */
export const ARTIFACT_READ_TIMEOUT_MS = 800;
/** Quick mp.state.set calls (ticking several items) save once */
export const ARTIFACT_STATE_SAVE_DEBOUNCE_MS = 400;
/** Shortest a frame gets: one that reports no height stays visible and clickable */
export const ARTIFACT_MIN_HEIGHT_PX = 32;
/** How long a View source tab has to read its blob before the URL is freed */
export const ARTIFACT_SOURCE_URL_TTL_MS = 60_000;
/** Reserved before the first height report when this device has none cached */
export const ARTIFACT_PLACEHOLDER_HEIGHT_PX = 160;
/** Longest text an artifact's mp.send may post as the user's message */
export const ARTIFACT_SEND_MAX_CHARS = 2000;
/** One artifact send per click burst: a script cannot fire many on one click */
export const ARTIFACT_SEND_MIN_INTERVAL_MS = 1500;
/** Frame widths within one bucket share a cached height (phone vs laptop differ) */
export const ARTIFACT_HEIGHT_WIDTH_BUCKET_PX = 80;
/** Cached heights kept on this device (oldest dropped) */
export const ARTIFACT_HEIGHT_CACHE_MAX_ENTRIES = 200;

// =============================================================================
// Device check runner (admin page; docs/ui/mobile-and-pwa.md)
// =============================================================================

/** A list "at the bottom" is at most this far from it */
export const DEVICE_CHECK_BOTTOM_TOLERANCE_PX = 2;
/** An anchored turn sits this close to scroll-padding-top (isAtTurnAnchor uses 3) */
export const DEVICE_CHECK_ANCHOR_TOLERANCE_PX = 3;
/** --keyboard-inset vs the unified formula, re-measured after the settle */
export const DEVICE_CHECK_INSET_TOLERANCE_PX = 2;
/** Composer-to-keyboard gap vs the expected (accessory pill) allowance */
export const DEVICE_CHECK_GAP_TOLERANCE_PX = 6;
/** Window pan (scrollY / visualViewport.offsetTop) counted as none */
export const DEVICE_CHECK_PAN_TOLERANCE_PX = 1;
/** How far an anchored turn may move while the keyboard opens */
export const DEVICE_CHECK_TURN_MOVE_TOLERANCE_PX = 4;
/** What a scroll correction may still owe when its step ends (the session engine's SAME_PLACE_PX) */
export const DEVICE_CHECK_UNPAID_TOLERANCE_PX = 4;
/** Layout flushness (#app vs viewport, composer vs #app bottom) */
export const DEVICE_CHECK_LAYOUT_TOLERANCE_PX = 1;
/** A measure counts as settled once unchanged this long (past the keyboard's 600ms holds) */
export const DEVICE_CHECK_SETTLE_MS = 700;
/** Longest a step waits for its measure to settle */
export const DEVICE_CHECK_SETTLE_TIMEOUT_MS = 5000;
/** A keyboard that hasn't shrunk the viewport by then never appeared (hardware keyboard) */
export const DEVICE_CHECK_KEYBOARD_APPEAR_MS = 2500;
/** Longest the flick step waits for the older page to load and the list to settle */
export const DEVICE_CHECK_FLICK_TIMEOUT_MS = 20 * MS_PER_SECOND;
/** The artifact step resizes the test card this often while the list moves */
export const DEVICE_CHECK_ARTIFACT_RESIZE_MS = 700;
/** The artifact step ends after this many measured corrections... */
export const DEVICE_CHECK_ARTIFACT_CORRECTIONS = 3;
/** ...or this long */
export const DEVICE_CHECK_ARTIFACT_TIMEOUT_MS = 25 * MS_PER_SECOND;
/** Longest the artifact step waits, after the scrolling, for the list to stand still */
export const DEVICE_CHECK_REST_TIMEOUT_MS = 15 * MS_PER_SECOND;
/**
 * A checked scroll write (utils/scroll-writes.ts) smaller than this isn't
 * verified: a coasting list moves about that far per frame, so a drop would
 * look like a landing
 */
export const SCROLL_WRITE_MIN_VERIFY_PX = 20;
/**
 * A scroll write counts as made mid-motion when the list reported a scroll of
 * its own (not the echo of a write) at most this long before it: iOS drops
 * writes only while the list coasts, so a run with none proves little
 */
export const SCROLL_WRITE_MOVING_MS = 100;

/**
 * Longest a sidebar re-render waits for a press on the list to end. A press
 * normally ends in a release or a cancel; the cap only guards a release the
 * list never hears about.
 */
export const LIST_PRESS_RENDER_HOLD_MAX_MS = 2 * MS_PER_SECOND;

/** A project's name (the server's PROJECT_NAME_MAX_CHARS default) */
export const PROJECT_NAME_MAX_CHARS = 60;

/** Project page: a section's limit shows once its count passes this share of it */
export const PROJECT_LIMIT_SHOW_RATIO = 0.8;

/** Project page: memories listed before "Show all" */
export const PROJECT_MEMORY_PREVIEW_COUNT = 5;

/** A mermaid drawing is not shrunk below this (or its own width, if less): it scrolls sideways */
export const MERMAID_MIN_WIDTH_PX = 560;
