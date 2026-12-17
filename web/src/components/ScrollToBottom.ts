import {
  cancelSmoothScroll,
  forgetUserScrollIntent,
  getElementById,
  isScrolledToBottom,
  noteUserScrollIntent,
  scrollToBottom,
  stopMomentumScroll,
  userScrolledSince,
} from '../utils/dom';
import { scrollOwner } from '../utils/scroll-owner';
import { CHEVRON_DOWN_ICON, setIcon } from '../utils/icons';
import { beginProgrammaticScroll, endProgrammaticScroll } from '../utils/programmatic-scroll';
import { SCROLL_BUTTON_SHOW_THRESHOLD_PX } from '../config';
import { onVerticalScrollInput } from '../utils/scroll-gesture';
import { onMessagesScroll } from '../utils/scroll-manager';
import { createLogger } from '../utils/logger';

const log = createLogger('scroll-to-bottom');

let scrollButton: HTMLButtonElement | null = null;

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

// Optional callback called BEFORE scrolling - allows caller to load more messages if needed
// Returns a promise that resolves when any async work is done
let onBeforeScrollToBottom: (() => Promise<void>) | null = null;

// Optional callback fired synchronously when the user taps the button
// (streaming registers this to re-arm follow mode before the scroll starts)
let onJumpToBottom: (() => void) | null = null;

/**
 * Set a callback that runs before scroll-to-bottom action.
 * Useful for loading remaining messages when in a partial view.
 */
export function setBeforeScrollToBottomCallback(callback: (() => Promise<void>) | null): void {
  onBeforeScrollToBottom = callback;
}

/**
 * Register a synchronous handler for scroll-button taps.
 * Pass null to unregister.
 */
export function setOnJumpToBottom(callback: (() => void) | null): void {
  onJumpToBottom = callback;
}

/**
 * Initialize the scroll-to-bottom button
 * Creates the button and sets up scroll listeners on the messages container
 */
export function initScrollToBottom(): void {
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (!messagesContainer) return;

  // Create scroll-to-bottom button. The label renders only for messages
  // that are new (has-new-messages, CSS), turning the chevron into a
  // labeled pill; a reply still writing below only pulses it.
  scrollButton = document.createElement('button');
  scrollButton.className = 'scroll-to-bottom hidden';
  scrollButton.setAttribute('aria-label', 'Scroll to bottom');
  setIcon(scrollButton, CHEVRON_DOWN_ICON);
  const label = document.createElement('span');
  label.className = 'scroll-to-bottom-label';
  label.textContent = 'New messages';
  scrollButton.appendChild(label);

  // Insert button after messages container (inside .main)
  messagesContainer.parentElement?.insertBefore(
    scrollButton,
    messagesContainer.nextSibling
  );

  // Click handler - async to support loading messages before scroll.
  // A tap while the previous one still loads the remaining messages is
  // ignored (it used to start a second load and append duplicates).
  let busy = false;
  const jumpToBottom = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    const tappedAt = performance.now();
    try {
      // If there's a before-scroll callback (e.g., to load remaining messages), call it first
      if (onBeforeScrollToBottom) {
        try {
          await onBeforeScrollToBottom();
        } catch {
          // If loading fails, still try to scroll to current bottom
        }
      }
    } finally {
      busy = false;
    }
    // Scrolled away while the rest of the chat loaded: that is the newer wish
    if (userScrolledSince(tappedAt)) return;
    // Let interested parties (streaming follow mode) re-arm synchronously
    // before the smooth scroll starts
    onJumpToBottom?.();
    // Ours, not the user's
    const token = beginProgrammaticScroll();
    stopMomentumScroll(messagesContainer);
    // The tap is the user's newest intent: the flick before it is not them
    // scrolling up during this jump (after stopMomentumScroll, which checks it)
    forgetUserScrollIntent();
    scrollToBottom(messagesContainer, true, () => endProgrammaticScroll(token), { ignoreMomentum: true });
  };
  scrollButton.addEventListener('click', () => {
    void jumpToBottom().catch((error: unknown) => log.error('Failed to jump to the bottom', { error }));
  });

  // The user touching, wheeling or key-scrolling the list takes over from any
  // smooth scroll of ours (send glide, this button's own animation, image
  // re-pins). Those only aborted on a >5px deviation, so a press-and-hold or
  // a drag along with the glide was fought for up to 600ms.
  // touchmove, not touchstart: a tap (copy, an action button) mid-glide must
  // not stop it short of the top
  const takeOver = (): void => {
    noteUserScrollIntent();
    cancelSmoothScroll();
    scrollOwner(messagesContainer)?.takeOver();
  };
  onVerticalScrollInput(messagesContainer, takeOver);
  // A mouse press may be a scrollbar drag: an upward move after it is the
  // user's (smooth scrolls ignore upward drift with no input - momentum)
  messagesContainer.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') noteUserScrollIntent();
  });
  // Document-level: the list scrolls by keys while focus is on the page,
  // not only on the list (never while typing)
  document.addEventListener('keydown', (event) => {
    if (!SCROLL_KEYS.has(event.key)) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, button'))) {
      return;
    }
    takeOver();
  });

  // Scroll listener with debounce for performance
  let scrollTimeout: number | undefined;
  const scheduleVisibilityCheck = (): void => {
    if (scrollTimeout) {
      cancelAnimationFrame(scrollTimeout);
    }
    scrollTimeout = requestAnimationFrame(() => {
      updateScrollButtonVisibility(messagesContainer);
    });
  };
  onMessagesScroll('scroll-button-visibility', scheduleVisibilityCheck);
  watchLayoutChanges(messagesContainer, scheduleVisibilityCheck);
}

/**
 * Re-check the button when the distance to the bottom changes WITHOUT a
 * scroll event: a reply's late content growing (actions row, highlighting,
 * a diagram), the list resizing (iOS keyboard, composer), a reservation
 * re-fit. Only scroll events re-checked it, so the button stayed hidden
 * with a tall reply below (or showed at the bottom) until the next scroll.
 */
function watchLayoutChanges(container: HTMLElement, onChange: () => void): void {
  if (typeof ResizeObserver !== 'function' || typeof MutationObserver !== 'function') return;
  const resizes = new ResizeObserver(onChange);
  resizes.observe(container);
  for (const child of container.children) resizes.observe(child);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node instanceof Element) resizes.observe(node);
      });
      mutation.removedNodes.forEach((node) => {
        if (node instanceof Element) resizes.unobserve(node);
      });
    }
    onChange();
  }).observe(container, { childList: true });
}

/**
 * Update the visibility of the scroll-to-bottom button
 * Shows the button when user has scrolled up, hides when at bottom
 */
function updateScrollButtonVisibility(container: HTMLElement): void {
  if (!scrollButton) return;

  // Use a larger threshold to show button earlier
  const atBottom = isScrolledToBottom(container, SCROLL_BUTTON_SHOW_THRESHOLD_PX);
  // Reading the planner's agenda, above its chat: the top bar has the way down
  const agendaBottom = document.getElementById('planner-dashboard')?.getBoundingClientRect().bottom ?? 0;
  const inAgenda =
    agendaBottom > container.getBoundingClientRect().bottom && !scrollButton.classList.contains(NEW_MESSAGES_CLASS);
  scrollButton.classList.toggle('hidden', atBottom || inAgenda);
  // Reached the new messages: the pill has done its job
  if (atBottom) scrollButton.classList.remove(NEW_MESSAGES_CLASS);
}

const NEW_MESSAGES_CLASS = 'has-new-messages';

/**
 * Turn the button into the "New messages" pill for messages that arrived
 * below while the user reads further up (merged in from another device).
 * Clears once they scroll to the bottom or switch conversations.
 */
export function showNewMessagesPill(): void {
  if (!scrollButton) return;
  scrollButton.classList.add(NEW_MESSAGES_CLASS);
  checkScrollButtonVisibility();
}

/** Drop the "New messages" pill (conversation switch). */
export function clearNewMessagesPill(): void {
  scrollButton?.classList.remove(NEW_MESSAGES_CLASS);
}

/**
 * Manually trigger visibility check (useful after rendering new messages)
 */
export function checkScrollButtonVisibility(): void {
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (messagesContainer) {
    updateScrollButtonVisibility(messagesContainer);
  }
}

/**
 * Set the streaming paused state for the scroll button.
 * When streaming is active and auto-scroll is paused (user scrolled up),
 * the button pulses: more of the reply is below.
 * @param paused - Whether streaming auto-scroll is paused
 */
export function setStreamingPausedIndicator(paused: boolean): void {
  if (scrollButton) {
    scrollButton.classList.toggle('streaming-paused', paused);
  }
}
