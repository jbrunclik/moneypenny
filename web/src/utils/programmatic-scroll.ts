/**
 * Programmatic scrolls of #messages: tokens that mark our own scrolls so
 * scroll listeners never read them as the user's, and the commands to the
 * list's owner (scroll-owner.ts) that hold a token for the scroll's duration.
 */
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
function beginProgrammaticScroll(): number {
    const token = ++nextProgrammaticScrollToken;
    programmaticScrollTokens.add(token);
    window.setTimeout(() => programmaticScrollTokens.delete(token), PROGRAMMATIC_SCROLL_TOKEN_MAX_MS);
    return token;
}

/**
 * End a programmatic scroll - after a short delay, so the scroll events it
 * caused (dispatched a frame later) still count as ours.
 */
function endProgrammaticScroll(token: number): void {
    window.setTimeout(() => programmaticScrollTokens.delete(token), SCROLL_PROGRAMMATIC_RESET_DELAY_MS);
}

/**
 * Whether a programmatic scroll is currently in flight - scroll listeners
 * use this to avoid attributing our own scrolls to the user.
 */
export function isProgrammaticScrollActive(): boolean {
    return programmaticScrollTokens.size > 0;
}

/** Go to the latest and follow it from there. */
export function programmaticScrollToBottom(list: HTMLElement, smooth = false): void {
    const owner = scrollOwner(list);
    if (!owner) return;
    const token = beginProgrammaticScroll();
    // Held until the animation actually ends (finished or cancelled)
    owner.follow(smooth, () => endProgrammaticScroll(token));
}

/** Put an element's top at the top of the readable area. */
export function programmaticScrollToElementTop(list: HTMLElement, target: HTMLElement, smooth = true): void {
    goTo(list, target, smooth);
}

/** Go to an absolute position. */
export function programmaticScrollToPosition(list: HTMLElement, top: number, smooth = true): void {
    goTo(list, top, smooth);
}

function goTo(list: HTMLElement, target: HTMLElement | number, smooth: boolean): void {
    const owner = scrollOwner(list);
    if (!owner) return;
    const token = beginProgrammaticScroll();
    owner.goTo(target, 'start', smooth, () => endProgrammaticScroll(token));
}
