/**
 * Starting the scroll session: which engine this device runs, and everything
 * that can change where the list should stand.
 */
import { useStore } from '../../state/store';
import { createLogger } from '../../utils/logger';
import { isSessionEngineOn } from '../../utils/scroll-engine';
import { onMessagesScroll } from '../../utils/scroll-manager';
import { setScrollOwner } from '../../utils/scroll-owner';
import { ScrollSession } from './session';

const log = createLogger('scroll-session');

/** Reconcile whenever the list, one of its messages, or their number changes. */
function watchLayout(list: HTMLElement, session: ScrollSession): void {
  // After layout and before paint: the correction lands in the same frame
  const resizes = new ResizeObserver(() => session.reconcile());
  resizes.observe(list);
  for (const child of list.children) resizes.observe(child);
  new MutationObserver((mutations) => {
    let removed = false;
    for (const { addedNodes, removedNodes } of mutations) {
      // Observing reports the first size too, in this same frame
      for (const node of addedNodes) if (node instanceof Element) resizes.observe(node);
      for (const node of removedNodes) {
        if (!(node instanceof Element)) continue;
        resizes.unobserve(node);
        removed = true;
      }
    }
    if (removed) requestAnimationFrame(() => session.reconcile());
  }).observe(list, { childList: true });
}

/** Give the list one owner, if this device has the engine on. Call before anything else moves it. */
export function initScrollSession(list: HTMLElement): void {
  if (!isSessionEngineOn()) return;
  const session = new ScrollSession(list);
  setScrollOwner(list, session);
  onMessagesScroll('scroll-session', () => session.onScroll());
  watchLayout(list, session);
  list.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element && event.target.closest('[aria-expanded], summary')) session.holdForDisclosure();
    },
    { capture: true }
  );
  // Planner, programs, agents...: what is remembered belongs to another list
  useStore.subscribe((state, previous) => {
    if (state.isPlannerView !== previous.isPlannerView || state.isProjectView !== previous.isProjectView) session.reset();
  });
  log.info('Scroll session on');
}
