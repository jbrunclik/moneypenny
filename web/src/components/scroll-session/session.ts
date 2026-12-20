/**
 * The one owner of the message list's position.
 *
 * It is always in one of three modes, and only the user or a command changes
 * which: FOLLOW keeps the end of the chat above the composer, TURN keeps a
 * sent message under the top bar, READ keeps what the user is looking at
 * where it is. Whatever else happens - a reply growing, an image loading, an
 * older page arriving, the keyboard opening - only changes the geometry, and
 * one function (reconcile) puts the list back where its mode says. It runs
 * from a ResizeObserver, after layout and before paint, so a correction is
 * never seen as a jump.
 */
import { SCROLL_SETTLE_MS, STREAMING_RESUME_THRESHOLD_PX } from '../../config';
import { prefersReducedMotion, scrollDebug, stopMomentumScroll } from '../../utils/dom';
import type { RevealBlock, ScrollOwner } from '../../utils/scroll-owner';
import { writeScrollTop, type ScrollWriteOptions } from '../../utils/scroll-writes';
import { latestTop, reserveFor, turnExtra, turnTop } from './geometry';
import { Glide } from './glide';
import { captureMark, contentTop, markShift, measureLayout, RESERVE_PROPERTY, type Layout, type Mark } from './measure';

type Mode = 'FOLLOW' | 'TURN' | 'READ';

// layout.css: a short chat stands at the bottom, except while a turn is held
const ANCHORED_CLASS = 'turn-anchored';
// Positions are whole px on some screens: closer than this is the same place
const SAME_PLACE_PX = 2;
// A list at rest on its turn stays held after a nudge this small
const TURN_HOLD_PX = 3;
// A disclosure opened by hand grows below the tap, also at the end of the chat
const DISCLOSURE_HOLD_MS = 1000;

export class ScrollSession implements ScrollOwner {
  private mode: Mode = 'READ';
  private turn: { el: HTMLElement; isOwnReply: boolean } | null = null;
  private mark: Mark | null = null;
  private reserve = 0;
  /** The geometry and position of the last reconcile: what a scroll event is compared with */
  private seen = { scrollHeight: 0, clientHeight: 0, top: 0 };
  /** The user's scroll in progress: where it began and in which mode, until the list rests */
  private gesture: { from: number; mode: Mode } | null = null;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private heldUntil = -Infinity;
  /** What a correction during the user's scroll meant to move but iOS ignored: made up at rest */
  private owed = 0;
  private readonly glide: Glide;

  constructor(private readonly list: HTMLElement) {
    this.glide = new Glide(list, (y) => this.write(y));
  }

  // ---- Commands ------------------------------------------------------------

  follow(smooth: boolean, onDone?: () => void): void {
    this.enter('FOLLOW');
    this.move(smooth, () => this.positionFor(this.layout()), onDone);
  }

  startTurn(turnEl: HTMLElement, isOwnReply: boolean): void {
    this.turn = { el: turnEl, isOwnReply };
    this.list.classList.add(ANCHORED_CLASS);
    this.enter('TURN');
    this.move(true, () => this.positionFor(this.layout()));
  }

  goTo(target: HTMLElement | number, block: RevealBlock, smooth: boolean, onDone?: () => void): void {
    this.enter('READ');
    this.mark = null;
    this.move(smooth, () => this.revealTop(target, block), () => {
      this.remember();
      onDone?.();
    });
  }

  reset(): void {
    this.enter('READ');
    this.mark = null;
    this.turn = null;
    this.list.classList.remove(ANCHORED_CLASS);
    this.setReserve(0);
    this.seen = { scrollHeight: -1, clientHeight: -1, top: 0 };
  }

  takeOver(): void {
    this.glide.cancel();
    this.gesture ??= { from: this.list.scrollTop, mode: this.mode };
    if (this.mode !== 'READ') this.setMode('READ');
    this.mark ??= captureMark(this.list, this.layout().band.top);
    this.restSoon();
  }

  /** A disclosure in the list was used: keep it under the finger while it opens. */
  holdForDisclosure(): void {
    if (this.mode !== 'FOLLOW') return;
    this.mark = captureMark(this.list, this.layout().band.top);
    this.heldUntil = performance.now() + DISCLOSURE_HOLD_MS;
  }

  shiftBy(px: number): void {
    this.glide.cancel();
    this.write(this.list.scrollTop + px);
    if (this.mode === 'FOLLOW') this.heldUntil = performance.now() + DISCLOSURE_HOLD_MS;
    else this.setMode('READ');
    this.remember();
  }

  // ---- What the rest of the app asks ----------------------------------------

  cancelGlide(): void {
    this.glide.cancel();
  }

  isGliding(): boolean {
    return this.glide.isRunning();
  }

  isFollowing(): boolean {
    return this.mode === 'FOLLOW';
  }

  hasTurn(): boolean {
    return this.turn !== null && this.turn.el.isConnected;
  }

  turnDrift(): number | null {
    const y = this.turnTop(this.layout());
    return y === null ? null : this.list.scrollTop - y;
  }

  turnExtra(): number | null {
    if (!this.turn || !this.hasTurn()) return null;
    const layout = this.layout();
    return turnExtra(contentTop(this.list, this.turn.el), this.replyTop(this.turn, layout), layout.band);
  }

  // ---- Keeping the place -----------------------------------------------------

  /** The geometry changed, or may have: put the list where its mode says. */
  reconcile(): void {
    if (!this.isChatShown()) return;
    this.dropLostTurn();
    const layout = this.layout();
    this.fitReserve(layout);
    // A glide reads the live target itself, every frame
    if (!this.glide.isRunning()) {
      const isHeld = performance.now() < this.heldUntil;
      if (!isHeld && this.heldUntil > 0) this.endDisclosureHold(layout);
      if (isHeld || this.isReading()) this.keepMark();
      else this.write(this.positionFor(layout));
    }
    this.see();
  }

  /** A scroll event of the list. */
  onScroll(): void {
    if (this.glide.isRunning()) return;
    const top = this.list.scrollTop;
    if (!this.gesture && this.isBrowserMove()) {
      this.reconcile();
      return;
    }
    if (Math.abs(top - this.seen.top) < SAME_PLACE_PX && !this.gesture) return;
    // Input without a touch on the list counts too: the scrollbar, the clock
    // tapped on an iPhone, a screen reader
    this.gesture ??= { from: this.seen.top, mode: this.mode };
    if (this.mode !== 'READ') this.setMode('READ');
    // What also moved above the reader in this frame (an older page) comes on top
    else if (this.isGeometryNew()) this.keepMark();
    this.remember();
    this.restSoon();
  }

  /** The list stands still after the user's scroll: did they come back to the end? */
  private rest(): void {
    scrollDebug('session-rest-check', { moved: Math.round(this.list.scrollTop - this.seen.top) });
    // A busy page reports the scroll after this timer: the old place is not the one to keep
    if (Math.abs(this.list.scrollTop - this.seen.top) >= SAME_PLACE_PX) {
      this.onScroll();
      return;
    }
    const gesture = this.gesture;
    this.gesture = null;
    scrollDebug('session-rest', { gesture: gesture !== null, owed: Math.round(this.owed) });
    if (!this.isChatShown() || this.glide.isRunning()) return;
    this.payOwed();
    if (!gesture) return;
    this.reconcile();
    const layout = this.layout();
    const top = this.list.scrollTop;
    const turn = this.turnTop(layout);
    const latest = latestTop(layout.contentEnd, layout.band);
    if (turn !== null && Math.abs(top - turn) <= TURN_HOLD_PX && (gesture.mode === 'TURN' || latest <= turn)) {
      this.setMode('TURN');
      this.reconcile();
    } else if (
      Math.abs(top - latest) <= STREAMING_RESUME_THRESHOLD_PX &&
      (turn === null || latest >= turn) &&
      (gesture.mode === 'FOLLOW' || top > gesture.from)
    ) {
      this.setMode('FOLLOW');
      this.reconcile();
    }
  }

  /**
   * iOS ignores a write while the list coasts (TODO "Scroll: iOS dropped
   * writes"): the content then jumped under the reader by what the
   * correction should have moved. Once the list rests, move it by that once.
   */
  private payOwed(): void {
    if (Math.abs(this.owed) < SAME_PLACE_PX) {
      this.owed = 0;
      return;
    }
    const owed = this.owed;
    this.owed = 0;
    scrollDebug('session-pay', { px: Math.round(owed) });
    this.write(this.list.scrollTop + owed, { isRetry: true });
    this.remember();
  }

  private owe(px: number): void {
    scrollDebug('session-owed', { px: Math.round(px), gesture: this.gesture !== null });
    this.owed += px;
    this.restSoon();
  }

  private isReading(): boolean {
    return this.mode === 'READ';
  }

  private restSoon(): void {
    clearTimeout(this.restTimer);
    this.restTimer = setTimeout(() => this.rest(), SCROLL_SETTLE_MS);
  }

  /** READ: move by as much as the marked content moved. */
  private keepMark(): void {
    const { mark } = this;
    const shift = mark && markShift(this.list, mark);
    if (!mark || shift === null) {
      this.remember();
      return;
    }
    // While the user moves the list only the shift is ours to add; at rest
    // the place itself is kept, also when the browser had to move the list
    const from = this.gesture ? this.list.scrollTop : mark.scrollTop;
    if (Math.abs(shift) >= SAME_PLACE_PX || !this.gesture) {
      const by = Math.abs(shift) < SAME_PLACE_PX ? 0 : shift;
      // Also at rest: a list iOS still moves too slowly to report a scroll ignores it too
      this.write(from + by, { onDropped: () => this.owe(by) });
    }
    if (Math.abs(shift) >= SAME_PLACE_PX) this.remember();
  }

  private remember(): void {
    this.mark = captureMark(this.list, this.layout().band.top);
    this.see();
  }

  private see(): void {
    const { scrollHeight, clientHeight, scrollTop } = this.list;
    this.seen = { scrollHeight, clientHeight, top: scrollTop };
  }

  /** Is the list where it was, or at the end of a size it no longer fits? Only that is the browser's doing. */
  private isBrowserMove(): boolean {
    if (!this.isGeometryNew()) return false;
    const { scrollTop, scrollHeight, clientHeight } = this.list;
    const end = scrollHeight - clientHeight;
    const isClamped = this.seen.top > end && scrollTop >= end - SAME_PLACE_PX;
    return isClamped || Math.abs(scrollTop - this.seen.top) < SAME_PLACE_PX;
  }

  private isGeometryNew(): boolean {
    return this.list.scrollHeight !== this.seen.scrollHeight || this.list.clientHeight !== this.seen.clientHeight;
  }

  private endDisclosureHold(layout: Layout): void {
    this.heldUntil = -Infinity;
    const isAtEnd = Math.abs(this.list.scrollTop - this.positionFor(layout)) <= STREAMING_RESUME_THRESHOLD_PX;
    if (!isAtEnd) this.setMode('READ');
  }

  // ---- Positions ---------------------------------------------------------------

  private layout(): Layout {
    return measureLayout(this.list, this.reserve);
  }

  private replyTop(turn: { el: HTMLElement; isOwnReply: boolean }, layout: Layout): number {
    const top = contentTop(this.list, turn.el);
    return turn.isOwnReply ? top : top + turn.el.offsetHeight + layout.gap;
  }

  private turnTop(layout: Layout): number | null {
    if (!this.turn || !this.hasTurn()) return null;
    return turnTop(contentTop(this.list, this.turn.el), this.replyTop(this.turn, layout), layout.band);
  }

  /** FOLLOW stays on a turn whose reply doesn't fill the screen yet: that is its end. */
  private positionFor(layout: Layout): number {
    const turn = this.turnTop(layout);
    if (this.mode === 'TURN' && turn !== null) return turn;
    return Math.max(latestTop(layout.contentEnd, layout.band), turn ?? 0);
  }

  private revealTop(target: HTMLElement | number, block: RevealBlock): number {
    if (typeof target === 'number') return target;
    const { band } = this.layout();
    const top = contentTop(this.list, target);
    const height = target.offsetHeight;
    const start = top - band.top;
    if (block === 'start') return start;
    const end = top + height + band.bottom - band.height;
    if (block === 'center') return Math.min(start, (start + end) / 2);
    const now = this.list.scrollTop;
    return now > start ? start : Math.max(now, Math.min(end, start));
  }

  private fitReserve(layout: Layout): void {
    const turn = this.turnTop(layout);
    this.setReserve(turn === null ? 0 : reserveFor(turn, layout.contentEnd, layout.band));
  }

  private setReserve(px: number): void {
    if (px === this.reserve) return;
    this.reserve = px;
    if (px === 0) this.list.style.removeProperty(RESERVE_PROPERTY);
    else this.list.style.setProperty(RESERVE_PROPERTY, `${px}px`);
  }

  /** The turn's message was deleted, or the list was drawn again without it. */
  private dropLostTurn(): void {
    if (!this.turn || this.hasTurn()) return;
    this.turn = null;
    this.list.classList.remove(ANCHORED_CLASS);
    if (this.mode === 'TURN') this.setMode('READ');
  }

  // ---- Moving --------------------------------------------------------------------

  private enter(mode: Mode): void {
    scrollDebug('session-enter', { mode, owed: Math.round(this.owed) });
    clearTimeout(this.restTimer);
    this.gesture = null;
    this.owed = 0; // a command picks the place now
    this.heldUntil = -Infinity;
    this.glide.cancel();
    this.setMode(mode);
  }

  private setMode(mode: Mode): void {
    if (mode === this.mode) return;
    scrollDebug('session-mode', { from: this.mode, to: mode, top: Math.round(this.list.scrollTop) });
    this.mode = mode;
    if (mode === 'READ') this.mark = captureMark(this.list, this.layout().band.top);
  }

  private move(smooth: boolean, target: () => number, onDone?: () => void): void {
    this.fitReserve(this.layout());
    const done = (): void => {
      this.see();
      onDone?.();
    };
    if (!smooth) {
      this.write(target());
      done();
      return;
    }
    // A list still coasting from a flick ignores writes until it rests
    stopMomentumScroll(this.list);
    this.glide.start(target, prefersReducedMotion(), done);
  }

  private write(y: number, options: ScrollWriteOptions = {}): void {
    // Whole px: some browsers round, and would be written to again each time
    const reachable = Math.round(Math.max(0, Math.min(y, this.list.scrollHeight - this.list.clientHeight)));
    if (this.list.scrollTop !== reachable) writeScrollTop(this.list, reachable, 'session', options);
    this.seen.top = this.list.scrollTop;
  }

  private isChatShown(): boolean {
    return this.list.querySelector(':scope > .message') !== null;
  }
}
