/**
 * Send-to-top: a new turn scrolls up so the user's message sits just under
 * the header with the reply growing below it (ChatGPT / Claude.ai). The view
 * no longer chases the reply - it is read from its start, and the
 * "New messages" pill offers the rest. A reply shorter than the screen still
 * needs room below it for the message to reach the top, so the reply element
 * reserves it with a min-height until the next turn takes over - also once it
 * has finished: the end of a reply moves nothing.
 */

import { TURN_REPLY_MIN_VISIBLE_PX } from '../../config';
import { isSmoothScrolling, scrollDebug, stopMomentumScroll } from '../../utils/dom';
import { scrollOwner } from '../../utils/scroll-owner';
import { onMessagesScroll } from '../../utils/scroll-manager';
import {
  beginProgrammaticScroll,
  endProgrammaticScroll,
  programmaticScrollToPosition,
} from '../../utils/programmatic-scroll';
import { showHeader } from '../header-hide';
import { disableScrollOnImageLoad } from './image-load-scroll';

// The anchored turn: its element, and how far below that element's top the
// visible area starts (0, or more for a message taller than the screen).
// Relative to the element, not an absolute coordinate - content inserted
// above it (an interject, an older page, a compaction divider) shifted a
// stored coordinate and left the reservation the wrong size.
let anchor: { el: HTMLElement; replyEl: HTMLElement; extra: number } | null = null;

// UI-local (F2): watches a finished turn's space until something lands below it
let finishedTurnWatch: MutationObserver | null = null;

const RESERVED_ATTR = 'data-turn-space';
// While a turn is anchored the list doesn't bottom-align a short chat
// (layout.css): the reservation fills the screen anyway, and the transient
// margin-top:auto collapsing/expanding as the placeholder is swapped moved
// every measurement by its height
const ANCHORED_CLASS = 'turn-anchored';

function topInset(container: HTMLElement): number {
  return parseFloat(getComputedStyle(container).scrollPaddingTop) || 0;
}

/**
 * The list's bottom clearance for the floating composer: the ::after spacer
 * plus the list gap before it (plus any padding-bottom).
 */
function bottomInset(container: HTMLElement): number {
  const style = getComputedStyle(container);
  const spacer = parseFloat(getComputedStyle(container, '::after').height) || 0;
  const gap = spacer > 0 ? parseFloat(style.rowGap) || 0 : 0;
  return spacer + gap + (parseFloat(style.paddingBottom) || 0);
}

/** Height of the band between the header and the composer. */
function visibleHeight(container: HTMLElement): number {
  return container.clientHeight - topInset(container) - bottomInset(container);
}

/**
 * The element's top in the list's scroll coordinates. Layout position, not
 * getBoundingClientRect: a message's entrance animation transforms it, and
 * measuring mid-animation put the target (and the reservation) tens of px off.
 */
function contentTop(container: HTMLElement, el: HTMLElement): number {
  if (el.offsetParent === container) return el.offsetTop;
  return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

/**
 * How far below the turn's top the anchored view starts: 0, or more when the
 * message is taller than the visible band (the start of the reply stays in
 * view). Depends on the band's height - recomputed when the list resizes
 * (sent with the iOS keyboard open, it closes: the band grows and the turn
 * belongs at the top again, not the keyboard-open offset under the header).
 * A message that fits the band stays whole at the top even when less than
 * TURN_REPLY_MIN_VISIBLE_PX of the reply fits below it: the offset slid a
 * one-line message under the header when the keyboard opened (device check,
 * Oct 26 2026: -55px in the standalone PWA's 245px band).
 */
function anchorExtra(container: HTMLElement, turnEl: HTMLElement, replyEl: HTMLElement): number {
  const turnTop = contentTop(container, turnEl);
  const visible = visibleHeight(container);
  if (contentTop(container, replyEl) - turnTop <= visible) return 0;
  const replyStart = contentTop(container, replyEl) + TURN_REPLY_MIN_VISIBLE_PX - visible;
  return Math.max(0, Math.max(turnTop, replyStart) - turnTop);
}

function stopFinishedTurnWatch(): void {
  finishedTurnWatch?.disconnect();
  finishedTurnWatch = null;
}

/** Content-coordinate top of the visible area the turn is anchored to. */
function anchorTopOf(container: HTMLElement): number | null {
  if (!anchor || !anchor.el.isConnected) return null;
  return contentTop(container, anchor.el) + anchor.extra;
}

/** Drop the previous turn's reserved space. */
function releaseTurnSpace(container: HTMLElement): void {
  stopFinishedTurnWatch();
  container.querySelectorAll<HTMLElement>(`[${RESERVED_ATTR}]`).forEach((el) => {
    el.style.minHeight = '';
    el.removeAttribute(RESERVED_ATTR);
  });
  container.classList.remove(ANCHORED_CLASS);
  anchor = null;
}

/**
 * Reserve room under the anchored turn on `replyEl` (the streaming bubble,
 * the batch loader, or the reply that replaced it) so the turn stays at the
 * top. Call it in the same task that swaps a placeholder for the reply,
 * before anything reads layout, or the browser clamps the position first.
 */
export function reserveTurnSpace(container: HTMLElement, replyEl: HTMLElement): void {
  if (scrollOwner(container)) {
    scrollOwner(container)?.reconcile();
    return;
  }
  const anchorTop = anchorTopOf(container);
  if (anchorTop === null) return;
  const minHeight = anchorTop + visibleHeight(container) - contentTop(container, replyEl);
  if (minHeight <= 0) {
    replyEl.style.minHeight = '';
    replyEl.removeAttribute(RESERVED_ATTR);
    return;
  }
  replyEl.style.minHeight = `${Math.ceil(minHeight)}px`;
  replyEl.setAttribute(RESERVED_ATTR, '');
}

/**
 * Re-fit the reservation after the band between header and composer changed
 * height (the composer grew/shrank: quick actions, multi-line input, the
 * keyboard) so the list still ends exactly at the anchor - pinning to the
 * bottom instead pushed the turn under the header. Overwrites in place (the
 * element's own top doesn't depend on its min-height), never clearing first:
 * a layout read in between would clamp the position.
 */
export function refreshTurnSpace(container: HTMLElement): void {
  if (scrollOwner(container)) return;
  if (anchor === null) return;
  scrollDebug('anchor-refit', { top: Math.round(container.scrollTop), ch: container.clientHeight });
  container.querySelectorAll<HTMLElement>(`[${RESERVED_ATTR}]`).forEach((el) => {
    reserveTurnSpace(container, el);
  });
}

/** Whether a turn is anchored (send-to-top owns the scroll position). */
export function isTurnAnchored(): boolean {
  const owner = scrollOwner();
  if (owner) return owner.hasTurn();
  // A view that cleared #messages itself (agents, planner, data, programs)
  // took the anchored turn with it - nothing to hold
  return anchor !== null && anchor.el.isConnected;
}

/** Whether the view still sits exactly at the anchored position. */
export function isAtTurnAnchor(container: HTMLElement): boolean {
  const drift = turnAnchorDrift(container);
  return drift !== null && Math.abs(drift) < 3;
}

/**
 * How far the view sits from the anchored position, in px (positive: scrolled
 * past it); null when no turn is anchored. Read-only (the layout checks).
 */
export function turnAnchorDrift(container: HTMLElement): number | null {
  const owner = scrollOwner(container);
  if (owner) return owner.turnDrift();
  const anchorTop = anchorTopOf(container);
  return anchorTop === null ? null : container.scrollTop - (anchorTop - topInset(container));
}

/** Who held the anchor (the device check reports which holds ran). */
export type TurnAnchorHoldSource = 'keyboard' | 'keyboard-delayed' | 'composer' | 'resize' | 'input';

// Counts since load, read as deltas by the device checks: the holds by
// source, and the list-resize observer's other two outcomes
const anchorEvents: Record<TurnAnchorHoldSource | 'resize-refit' | 'resize-retarget', number> = {
  keyboard: 0,
  'keyboard-delayed': 0,
  composer: 0,
  resize: 0,
  input: 0,
  'resize-refit': 0,
  'resize-retarget': 0,
};

/** A copy of the anchor hold counters (read-only, for the device checks). */
export function turnAnchorEventCounts(): Readonly<typeof anchorEvents> {
  return { ...anchorEvents };
}

/**
 * How far below the turn's top the anchored view starts (0 unless the
 * message is taller than the band); null when no turn is anchored. Read-only.
 */
export function turnAnchorExtra(): number | null {
  const owner = scrollOwner();
  if (owner) return owner.turnExtra();
  return isTurnAnchored() && anchor ? anchor.extra : null;
}

/**
 * Keep an anchored view anchored through a change of the band between header
 * and composer (iOS keyboard opening/closing, composer resize): re-fit the
 * reservation, then put the view back on the anchor. Pinning to the bottom
 * instead pushed the turn under the header by the keyboard's height, and a
 * keyboard closing let the browser clamp it down. Only call it when the view
 * was at the anchor (isAtTurnAnchor) before the change.
 */
export function holdTurnAnchor(container: HTMLElement, source: TurnAnchorHoldSource): void {
  if (scrollOwner(container)) return;
  if (anchor === null) return;
  anchorEvents[source] += 1;
  refreshTurnSpace(container);
  const anchorTop = anchorTopOf(container);
  if (anchorTop === null) return;
  const token = beginProgrammaticScroll();
  scrollDebug('anchor-hold', { from: Math.round(container.scrollTop), to: Math.round(anchorTop - topInset(container)) });
  container.scrollTop = anchorTop - topInset(container);
  endProgrammaticScroll(token);
}

/**
 * Scroll a new turn to the top: `turnEl` (the user's message, or the reply
 * itself for Continue) under the header, `replyEl` below it.
 */
export function anchorTurn(container: HTMLElement, turnEl: HTMLElement, replyEl: HTMLElement): void {
  showHeader();
  const owner = scrollOwner(container);
  if (owner) {
    owner.startTurn(turnEl, turnEl === replyEl);
    return;
  }
  releaseTurnSpace(container);
  // The open's "scroll to the bottom as images load" mode would chase the
  // anchored reply to its end once a thumbnail in it loads
  disableScrollOnImageLoad();
  container.classList.add(ANCHORED_CLASS);
  anchor = { el: turnEl, replyEl, extra: anchorExtra(container, turnEl, replyEl) };
  reserveTurnSpace(container, replyEl);
  // A list still coasting from a flick ignores our writes until it rests
  stopMomentumScroll(container);
  glideToAnchor(container);
}

// Whether the smooth scroll running is the send glide (a resize retargets
// it); the generation tells a retarget's cancelled predecessor apart
// UI-local (F2): the running glide's identity
let isAnchorGlide = false;
let glideGeneration = 0;

/** Glide the view onto the anchor (the send, or a retarget mid-glide). */
function glideToAnchor(container: HTMLElement): void {
  const anchorTop = anchorTopOf(container);
  if (anchorTop === null) return;
  const generation = ++glideGeneration;
  isAnchorGlide = true;
  programmaticScrollToPosition(container, anchorTop - topInset(container), true, { ignoreMomentum: true }, () => {
    if (generation === glideGeneration) isAnchorGlide = false;
  });
}

/** The reply that still fills its reserved space, if the turn left one. */
function unfilledReply(container: HTMLElement): HTMLElement | null {
  const reply = container.querySelector<HTMLElement>(`[${RESERVED_ATTR}]`);
  if (!reply || reply.nextElementSibling) return null;
  return reply.offsetHeight <= Math.ceil(parseFloat(reply.style.minHeight) || 0) ? reply : null;
}

/**
 * The turn ended: nothing on screen moves. A short reply keeps the space
 * under it, so the question stays at the top where it was read; the space
 * goes once something is added below it (the next message) or the reply is
 * deleted, and a re-render drops it. A reply that outgrew its space needs
 * none, and the list is an ordinary one again.
 */
export function finishTurn(container: HTMLElement): void {
  if (scrollOwner(container)) return; // the turn keeps its place, and its room
  if (anchor === null || finishedTurnWatch !== null) return;
  const reply = unfilledReply(container);
  if (!reply) {
    releaseTurnSpace(container);
    return;
  }
  finishedTurnWatch = new MutationObserver(() => {
    if (!reply.isConnected || reply.nextElementSibling) releaseTurnSpace(container);
  });
  finishedTurnWatch.observe(container, { childList: true });
}

/**
 * Keep an anchored turn anchored whenever the list itself changes height -
 * whatever the cause (the iOS keyboard opening or closing, the viewport,
 * the composer). The reservation is sized for the visible band: a taller
 * list made the anchor unreachable (the browser clamped the position down
 * and a glide in flight landed short - device log Oct 10 2026, keyboard
 * closed mid-glide). The keyboard and composer handlers only covered their
 * own changes. Re-fit the reservation; a view that sat on the anchor goes
 * back onto it; a glide in flight lands on its own.
 */
export function initTurnAnchorResizeHold(container: HTMLElement): void {
  if (scrollOwner(container)) return;
  if (typeof ResizeObserver !== 'function') return;
  let lastClientHeight = container.clientHeight;
  // The position before a resize: a resize's own clamp fires a scroll event
  // (before the observer runs) that must not count as where the view sat
  let settledTop = container.scrollTop;
  onMessagesScroll('turn-anchor-settled', () => {
    if (container.clientHeight === lastClientHeight) settledTop = container.scrollTop;
  });
  new ResizeObserver(() => {
    const height = container.clientHeight;
    if (height === lastClientHeight) return;
    lastClientHeight = height;
    const anchorTop = anchorTopOf(container);
    if (anchor !== null && anchorTop !== null) {
      const wasAtAnchor = Math.abs(settledTop - (anchorTop - topInset(container))) < 3;
      const gliding = isSmoothScrolling();
      if (anchor.replyEl.isConnected) anchor.extra = anchorExtra(container, anchor.el, anchor.replyEl);
      scrollDebug('anchor-resize', { ch: height, wasAtAnchor, gliding, extra: Math.round(anchor.extra) });
      if (gliding && isAnchorGlide) {
        // Retarget the send glide in flight onto the re-measured anchor
        anchorEvents['resize-retarget'] += 1;
        refreshTurnSpace(container);
        glideToAnchor(container);
      } else if (wasAtAnchor && !gliding) {
        holdTurnAnchor(container, 'resize');
      } else {
        anchorEvents['resize-refit'] += 1;
        refreshTurnSpace(container);
      }
    }
    settledTop = container.scrollTop;
  }).observe(container);
}

/** Forget the anchor (conversation switch re-renders the list). */
export function resetTurnAnchor(container: HTMLElement): void {
  scrollOwner(container)?.reset();
  stopFinishedTurnWatch();
  container.classList.remove(ANCHORED_CLASS);
  anchor = null;
}
