/** Infinite scroll of the sidebar list: one listener per list element. */
import { INFINITE_SCROLL_DEBOUNCE_MS, LOAD_MORE_THRESHOLD_PX } from '../config';

const watched = new WeakSet<HTMLElement>();

/**
 * Call `onNearEnd` when scrolling settles near the list's bottom (idempotent
 * per element). The callback decides what the view on screen loads, so
 * switching views needs no listener bookkeeping.
 */
export function watchListEnd(container: HTMLElement, onNearEnd: () => void): void {
  if (watched.has(container)) return;
  watched.add(container);
  let settle: ReturnType<typeof setTimeout> | undefined;
  container.addEventListener('scroll', () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      const left = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (left < LOAD_MORE_THRESHOLD_PX) onNearEnd();
    }, INFINITE_SCROLL_DEBOUNCE_MS);
  });
}
