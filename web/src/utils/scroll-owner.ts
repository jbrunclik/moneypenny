/**
 * Who decides where the message list stands.
 *
 * One owner does (components/scroll-session): the rest of the app hands it a
 * command to move the list, and never corrects the position after a layout
 * change, because the owner corrects every change itself. Registered here so
 * that utils/ can ask without importing the engine.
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

/** The owner of the message list's position (null before startup, or when `element` is another list). */
export function scrollOwner(element?: Element | null): ScrollOwner | null {
  if (!current || (element && element !== current.list)) return null;
  return current.owner;
}
