/**
 * Send-to-top: a new turn scrolls up so the user's message sits just under
 * the header with the reply growing below it (ChatGPT / Claude.ai). The view
 * no longer chases the reply - it is read from its start, and the
 * "New messages" pill offers the rest. The scroll session holds the turn
 * there and keeps the room a short reply needs below it, also once the reply
 * has finished: the end of a reply moves nothing.
 */

import { scrollOwner } from '../../utils/scroll-owner';
import { showHeader } from '../header-hide';

/** Whether a turn is anchored (send-to-top owns the scroll position). */
export function isTurnAnchored(): boolean {
  return scrollOwner()?.hasTurn() ?? false;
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
  return scrollOwner(container)?.turnDrift() ?? null;
}

/**
 * How far below the turn's top the anchored view starts (0 unless the
 * message is taller than the band); null when no turn is anchored. Read-only.
 */
export function turnAnchorExtra(): number | null {
  return scrollOwner()?.turnExtra() ?? null;
}

/**
 * Scroll a new turn to the top: `turnEl` (the user's message, or the reply
 * itself for Continue) under the header, `replyEl` below it.
 */
export function anchorTurn(container: HTMLElement, turnEl: HTMLElement, replyEl: HTMLElement): void {
  showHeader();
  scrollOwner(container)?.startTurn(turnEl, turnEl === replyEl);
}

/** Forget the anchor (conversation switch re-renders the list). */
export function resetTurnAnchor(container: HTMLElement): void {
  scrollOwner(container)?.reset();
}
