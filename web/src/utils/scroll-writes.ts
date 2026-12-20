/**
 * One-shot scroll position writes that are checked on the next frame.
 *
 * iOS may ignore a `scrollTop` write while the list still coasts from a
 * flick (TODO "Scroll: iOS dropped writes"). These writes keep the reader's
 * place when content above them changes height - a prepended page, an image
 * or an artifact growing, a thinking line opened or closed - so a dropped one
 * shows as a jump. This only measures (counts per source, read by the
 * device checks); it never retries, which could fight a real user scroll.
 */
import { SCROLL_WRITE_MIN_VERIFY_PX, SCROLL_WRITE_MOVING_MS } from '../config';

export type ScrollWriteSource = 'pagination-prepend' | 'image-growth' | 'artifact-resize' | 'thinking-toggle' | 'session';

interface LastWrite {
  fromPx: number;
  targetPx: number;
  actualPx: number;
  landed: boolean;
  /** The list was still moving when it was written */
  moving: boolean;
}

export interface ScrollWriteStats {
  /** Every write */
  writes: number;
  /** Writes large enough to tell a drop from the list coasting on */
  verified: number;
  dropped: number;
  /** Verified writes made while the list was moving (only where motion is tracked) */
  midMotion: number;
  /** Writes that made up for a dropped one once the list rested, and how many of those landed */
  retries: number;
  retriesLanded: number;
  /** The largest distance a dropped write ended from its target */
  maxMissPx: number;
  last: LastWrite | null;
}

const SOURCES: readonly ScrollWriteSource[] = [
  'pagination-prepend',
  'image-growth',
  'artifact-resize',
  'thinking-toggle',
  'session',
];

function emptyStats(): Record<ScrollWriteSource, ScrollWriteStats> {
  return Object.fromEntries(
    SOURCES.map((source) => [source, { writes: 0, verified: 0, midMotion: 0, retries: 0, retriesLanded: 0, dropped: 0, maxMissPx: 0, last: null }])
  ) as Record<ScrollWriteSource, ScrollWriteStats>;
}

// UI-local (F2): per-page measurement counters, read by the device checks; never app state
let stats = emptyStats();

// UI-local (F2): how far these writes have moved the position in all
let compensationPx = 0;

// UI-local (F2): when each tracked list last moved by itself (performance.now())
const lastMotionAt = new WeakMap<HTMLElement, number>();
// UI-local (F2): the position a write just set, whose own scroll event is not motion
const pendingEcho = new WeakMap<HTMLElement, number>();
// UI-local (F2): the last position each tracked list moved to by itself, and its speed
const lastSample = new WeakMap<HTMLElement, { at: number; top: number }>();
const velocity = new WeakMap<HTMLElement, number>(); // px per ms, up negative
// UI-local (F2): frames counted while a list is tracked, and the frame it last moved in
const frames = new WeakMap<HTMLElement, { now: number; moved: number }>();

/**
 * Note when the list moves by itself, so each write knows whether it came
 * mid-motion (the device checks' gesture steps). Returns the stop.
 */
export function trackScrollMotion(container: HTMLElement): () => void {
  const onScroll = (): void => {
    const echo = pendingEcho.get(container);
    pendingEcho.delete(container);
    if (echo !== undefined && Math.abs(container.scrollTop - echo) < 1) return;
    const at = performance.now();
    const top = container.scrollTop;
    const prev = lastSample.get(container);
    if (prev && at > prev.at) velocity.set(container, (top - prev.top) / (at - prev.at));
    lastSample.set(container, { at, top });
    lastMotionAt.set(container, at);
    const count = frames.get(container);
    if (count) count.moved = count.now;
  };
  // Frames as well as time: on a slow page one frame takes longer than the window
  const count = { now: 0, moved: -Infinity };
  frames.set(container, count);
  let tick = requestAnimationFrame(function next() {
    count.now++;
    tick = requestAnimationFrame(next);
  });
  container.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    cancelAnimationFrame(tick);
    frames.delete(container);
    container.removeEventListener('scroll', onScroll);
    lastMotionAt.delete(container);
    pendingEcho.delete(container);
    lastSample.delete(container);
    velocity.delete(container);
  };
}

/** Moved within the window, or in this frame or one of the last two (a slow page's frames are long). */
function isMoving(container: HTMLElement): boolean {
  const at = lastMotionAt.get(container);
  if (at === undefined) return false;
  const count = frames.get(container);
  return performance.now() - at <= SCROLL_WRITE_MOVING_MS || (count !== undefined && count.now - count.moved <= 2);
}

/**
 * Set `container.scrollTop` to `target` and check on the next frame whether
 * it landed: it did when the position is closer to the (reachable) target
 * than to where it was. A list that coasts on meanwhile moves both by the
 * same distance, its measured speed times the time since the write, so a
 * fast coast is not taken for a drop.
 */
export interface ScrollWriteOptions {
  /** Told on the next frame when the write did not land: what it was meant to move is still owed */
  onDropped?: () => void;
  /** This write makes up for a dropped one */
  isRetry?: boolean;
}

export function writeScrollTop(
  container: HTMLElement,
  target: number,
  source: ScrollWriteSource,
  options: ScrollWriteOptions = {}
): void {
  const from = container.scrollTop;
  const moving = isMoving(container);
  const speed = moving ? (velocity.get(container) ?? 0) : 0;
  const writtenAt = performance.now();
  container.scrollTop = target;
  pendingEcho.set(container, container.scrollTop);
  // The coast measured after this starts from where the write put the list
  if (lastSample.has(container)) lastSample.set(container, { at: writtenAt, top: container.scrollTop });
  compensationPx += target - from;
  const entry = stats[source];
  entry.writes++;
  if (options.isRetry) entry.retries++;
  const reachable = Math.max(0, Math.min(target, container.scrollHeight - container.clientHeight));
  if (Math.abs(reachable - from) < SCROLL_WRITE_MIN_VERIFY_PX) return;
  requestAnimationFrame(() => {
    const actual = container.scrollTop;
    const max = container.scrollHeight - container.clientHeight;
    const coast = speed * (performance.now() - writtenAt);
    const clamp = (px: number): number => Math.max(0, Math.min(px, max));
    const expected = clamp(reachable + coast);
    const landed = Math.abs(actual - expected) <= Math.abs(actual - clamp(from + coast));
    entry.verified++;
    if (moving) entry.midMotion++;
    if (landed && options.isRetry) entry.retriesLanded++;
    if (!landed) {
      options.onDropped?.();
      entry.dropped++;
      entry.maxMissPx = Math.max(entry.maxMissPx, Math.round(Math.abs(actual - expected)));
    }
    entry.last = { fromPx: Math.round(from), targetPx: Math.round(reachable), actualPx: Math.round(actual), landed, moving };
  });
}

/**
 * The sum of every move made here (down: positive). A scroll listener takes
 * its change off the distance scrolled: what is left is the reader's own.
 */
export function scrollCompensationPx(): number {
  return compensationPx;
}

/** A snapshot of the counts per source (the device checks diff two of them). */
export function scrollWriteStats(): Record<ScrollWriteSource, ScrollWriteStats> {
  return structuredClone(stats);
}

export function _resetScrollWriteStats(): void {
  compensationPx = 0;
  stats = emptyStats();
}
