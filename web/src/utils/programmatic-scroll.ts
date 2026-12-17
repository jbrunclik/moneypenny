/**
 * Programmatic scrolls of #messages: tokens that mark our own scrolls so
 * scroll listeners never read them as the user's, the stream-follow marker,
 * and scroll wrappers that hold a token for the scroll's duration.
 */
import { scrollToBottom, scrollToElementTop, scrollToPosition, type SmoothScrollOptions } from './dom';
import { scrollOwner } from './scroll-owner';
import { SCROLL_PROGRAMMATIC_RESET_DELAY_MS } from '../config';

// Programmatic scrolls in flight, one token each. Scroll listeners ignore
// scroll events while any is held, so our own scrolls never read as the
// user's. Tokens (not one boolean): overlapping scrolls used to end each
// other's window early - the reserved-space release ended the still-running
// send glide's, and its last frames read as the user scrolling.
const programmaticScrollTokens = new Set<number>();
// UI-local (F2): scroll token ids
let nextProgrammaticScrollToken = 0;
// A token whose end was never called (a bug elsewhere) must not mute user
// scrolls forever
const PROGRAMMATIC_SCROLL_TOKEN_MAX_MS = 3000;

/**
 * Start a programmatic scroll. Pass the returned token to
 * endProgrammaticScroll when the scroll (animation included) is done.
 */
export function beginProgrammaticScroll(): number {
    const token = ++nextProgrammaticScrollToken;
    programmaticScrollTokens.add(token);
    window.setTimeout(() => programmaticScrollTokens.delete(token), PROGRAMMATIC_SCROLL_TOKEN_MAX_MS);
    return token;
}

/**
 * End a programmatic scroll - after a short delay, so the scroll events it
 * caused (dispatched a frame later) still count as ours.
 */
export function endProgrammaticScroll(token: number): void {
    window.setTimeout(() => programmaticScrollTokens.delete(token), SCROLL_PROGRAMMATIC_RESET_DELAY_MS);
}

/**
 * Whether a programmatic scroll is currently in flight - scroll listeners
 * use this to avoid attributing our own scrolls to the user.
 */
export function isProgrammaticScrollActive(): boolean {
    return programmaticScrollTokens.size > 0;
}

/**
 * Perform a programmatic scroll to bottom that won't trigger user scroll detection.
 * This is a convenience wrapper that handles the markers automatically.
 * @param element The element to scroll
 * @param smooth Whether to use smooth scrolling
 */
export function programmaticScrollToBottom(element: HTMLElement, smooth = false): void {
    // Already pinned: scrollTo() is a no-op and fires no scroll event, so
    // don't open a "programmatic" window - it would only swallow a genuine
    // user scroll that lands inside it (e.g. the composer hiding on the
    // Storage page re-pinned an empty list right before the user scrolled,
    // and that scroll was ignored).
    if (!scrollOwner(element) && element.scrollHeight - element.scrollTop - element.clientHeight < 1) {
        return;
    }
    const token = beginProgrammaticScroll();
    // Held until the animation actually ends (finished, aborted or cancelled)
    scrollToBottom(element, smooth, () => endProgrammaticScroll(token));
}

/**
 * Stay at the bottom after something changed the layout or added content. The
 * session engine does that by itself, for a reader who is following.
 */
export function repinToBottom(element: HTMLElement, smooth = false): void {
    if (!scrollOwner(element)) programmaticScrollToBottom(element, smooth);
}

/**
 * Perform a programmatic scroll to element top that won't trigger user scroll detection.
 * This is a convenience wrapper that handles the markers automatically.
 * @param container The scrollable container
 * @param targetElement The element to scroll to (its top will be at the top of the viewport)
 * @param smooth Whether to use smooth scrolling (default: true)
 */
export function programmaticScrollToElementTop(
    container: HTMLElement,
    targetElement: HTMLElement,
    smooth = true
): void {
    const token = beginProgrammaticScroll();
    scrollToElementTop(container, targetElement, smooth, () => endProgrammaticScroll(token));
}

/**
 * Programmatic scroll to an absolute position (see programmaticScrollToElementTop).
 */
export function programmaticScrollToPosition(
    container: HTMLElement,
    targetTop: number,
    smooth = true,
    options: SmoothScrollOptions = {},
    onDone?: () => void
): void {
    const token = beginProgrammaticScroll();
    scrollToPosition(container, targetTop, smooth, () => {
        endProgrammaticScroll(token);
        onDone?.();
    }, options);
}
