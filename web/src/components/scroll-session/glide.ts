/**
 * One animated move of the message list. It aims at a live target, so content
 * or the keyboard changing the layout on the way bends it instead of leaving
 * it short, and it ends by checking that it arrived.
 */
import { SMOOTH_SCROLL_LAND_MAX_MS, SMOOTH_SCROLL_MAX_MS, SMOOTH_SCROLL_MIN_MS } from '../../config';
import { scrollDebug } from '../../utils/dom';

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

export class Glide {
  private frame: number | null = null;
  private onDone: (() => void) | null = null;

  constructor(
    private readonly list: HTMLElement,
    private readonly write: (y: number) => void
  ) {}

  isRunning(): boolean {
    return this.frame !== null;
  }

  /** Stop where it is; its callback still runs (it ends the caller's bookkeeping). */
  cancel(): void {
    if (this.frame === null) return;
    cancelAnimationFrame(this.frame);
    scrollDebug('glide-cancel');
    this.finish();
  }

  start(target: () => number, isInstant: boolean, onDone: () => void): void {
    this.cancel();
    this.onDone = onDone;
    const from = this.list.scrollTop;
    const distance = Math.abs(target() - from);
    const duration = isInstant ? 0 : Math.min(SMOOTH_SCROLL_MAX_MS, Math.max(SMOOTH_SCROLL_MIN_MS, distance * 0.5));
    const startedAt = performance.now();
    scrollDebug('glide-start', { from: Math.round(from), to: Math.round(target()), ch: this.list.clientHeight });

    const step = (now: number): void => {
      const elapsed = Math.max(0, now - startedAt);
      const progress = duration === 0 ? 1 : Math.min(1, elapsed / duration);
      const to = target();
      this.write(from + (to - from) * easeOutCubic(progress));
      const reachable = Math.max(0, Math.min(to, this.list.scrollHeight - this.list.clientHeight));
      // iOS drops writes for a moment after a flick: keep at it, bounded
      const hasLanded = Math.abs(this.list.scrollTop - reachable) <= 1;
      if (progress < 1 || (!hasLanded && elapsed < duration + SMOOTH_SCROLL_LAND_MAX_MS)) {
        this.frame = requestAnimationFrame(step);
        return;
      }
      scrollDebug('glide-done', { top: Math.round(this.list.scrollTop), wanted: Math.round(to) });
      this.finish();
    };
    this.frame = requestAnimationFrame(step);
    if (isInstant) {
      cancelAnimationFrame(this.frame);
      step(startedAt);
    }
  }

  private finish(): void {
    this.frame = null;
    const done = this.onDone;
    this.onDone = null;
    done?.();
  }
}
