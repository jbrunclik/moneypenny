/**
 * Who decides where the message list stands.
 *
 * With the session engine (components/scroll-session) one owner does: the
 * functions that used to move the list hand it a command instead, and the
 * ones that corrected the position after a layout change do nothing, because
 * the owner corrects every change itself. Without an owner they all work as
 * they did before. Registered here so that utils/ can ask without importing
 * the engine.
 */
export type RevealBlock = 'start' | 'center' | 'nearest';

export interface ScrollOwner {
  /** Go to the latest and stay there as content arrives. */
  follow(smooth: boolean, onDone?: () => void): void;
  /** Go to an element, or a position, and stay reading there. */
  goTo(target: HTMLElement | number, block: RevealBlock, smooth: boolean, onDone?: () => void): void;
  /** Send-to-top: hold `turnEl` under the bar; `isOwnReply`: the turn is the reply itself (Continue). */
  startTurn(turnEl: HTMLElement, isOwnReply: boolean): void;
  /** Another list is on screen (a chat was opened, a page took over). */
  reset(): void;
  /** Something around the list changed size (the composer). */
  reconcile(): void;
  /** The user folded something that ends above what they read: move by as much as that moved. */
  shiftBy(px: number): void;
  /** The user scrolls: a wheel, a finger or a key. */
  takeOver(): void;
  cancelGlide(): void;
  isGliding(): boolean;
  isFollowing(): boolean;
  hasTurn(): boolean;
  /** How far the view is from where the turn belongs (positive: past it). */
  turnDrift(): number | null;
  /** How far below the turn's top its view starts (a message taller than the screen). */
  turnExtra(): number | null;
}

// UI-local (F2): set once at startup
let current: { list: HTMLElement; owner: ScrollOwner } | null = null;

export function setScrollOwner(list: HTMLElement, owner: ScrollOwner): void {
  current = { list, owner };
}

/** The owner of the message list's position, if one is on (and `element` is that list). */
export function scrollOwner(element?: Element | null): ScrollOwner | null {
  if (!current || (element && element !== current.list)) return null;
  return current.owner;
}
