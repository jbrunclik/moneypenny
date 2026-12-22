/**
 * Publishes the composer's live height as --composer-height on :root.
 *
 * When the composer floats over the message list (mobile liquid-glass
 * layout), the list needs bottom padding equal to the composer's height so
 * the newest message clears it, and the scroll-to-bottom button must sit
 * above it. The composer grows with multi-line input, so a static value
 * won't do - a ResizeObserver keeps the variable in sync.
 */
import { scrollDebug } from '../utils/dom';
import { scrollOwner } from '../utils/scroll-owner';
import { createLogger } from '../utils/logger';

const log = createLogger('composer-height');

let observer: ResizeObserver | null = null;
let abort: AbortController | null = null;

/** Reset for tests (prod initializes once). */
export function cleanupComposerHeight(): void {
  observer?.disconnect();
  observer = null;
  abort?.abort();
  abort = null;
  document.documentElement.style.removeProperty('--composer-height');
}

export function initComposerHeight(): void {
  const inputArea = document.querySelector<HTMLElement>('.input-area');
  if (!inputArea) return;

  const publish = (): void => {
    // The list only needs to clear the VISIBLE composer pill, not the full
    // .input-area box - that box has a transparent gradient scrim / padding
    // above the pill (content is meant to fade THROUGH it), so measuring the
    // whole box over-clears and leaves a gap above the pill (device-verified:
    // cph=149 vs a ~87px visible pill). Measure from the pill's top edge to
    // the box bottom (= the viewport bottom, since .input-area is bottom:0).
    const pill = inputArea.querySelector<HTMLElement>('.input-container') ?? inputArea;
    const h = Math.round(
      inputArea.getBoundingClientRect().bottom - pill.getBoundingClientRect().top
    );
    const next = `${h}px`;
    const prev = document.documentElement.style.getPropertyValue('--composer-height');
    if (prev !== next) {
      document.documentElement.style.setProperty('--composer-height', next);
      log.debug('Composer height changed', { height: h });
      scrollDebug('composer', { h, prev });

      // The room below the thread changed, the list's own size did not: no
      // observer of the scroll session sees it
      scrollOwner()?.reconcile();
    }
  };

  publish();
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(publish);
    observer.observe(inputArea);
  }

  // The footprint depends on the pill's POSITION within the box, which
  // shifts across several reflows during a keyboard open/close while the
  // box size may not change (so the ResizeObserver misses the settled
  // state - the var froze at a mid-transition value). Re-measure across the
  // settle window on every viewport resize (keyboard transitions).
  abort = new AbortController();
  // This init's own: a late timer must not read the next init's controller
  const { signal } = abort;
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener(
      'resize',
      () => {
        for (const delay of [0, 150, 350, 600]) {
          setTimeout(() => {
            if (!signal.aborted) publish();
          }, delay);
        }
      },
      { signal }
    );
  }
}
