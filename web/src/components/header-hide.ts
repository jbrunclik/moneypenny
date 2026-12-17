/**
 * The top bar gives its room to the chat while the user reads down it.
 *
 * Phones only (layout in chat-header.css and layout.css; the class does
 * nothing on wider screens). It only watches the list and never moves it:
 * the bar floats over the text, so hiding it shifts nothing. Only the user's
 * own scrolling counts - following a reply, a glide or an older page loading
 * above must not make the bar come and go by itself.
 */
import { HEADER_HIDE_AFTER_PX, HEADER_HIDE_TOP_ZONE_PX, HEADER_SHOW_AFTER_PX } from '../config';
import { useStore } from '../state/store';
import { userScrolledRecently } from '../utils/dom';
import { isProgrammaticScrollActive } from '../utils/programmatic-scroll';
import { onMessagesScroll } from '../utils/scroll-manager';
import { scrollCompensationPx } from '../utils/scroll-writes';

const HIDDEN_CLASS = 'header-hidden';

/** Bring the bar back: a new turn starts right under it. */
export function showHeader(): void {
  document.documentElement.classList.remove(HIDDEN_CLASS);
}

/** Chats only: the planner's bar is its navigation, other pages have no messages. */
function isChatShown(list: HTMLElement): boolean {
  return !useStore.getState().isPlannerView && list.querySelector('.message') !== null;
}

/** Watch the message list; returns the cleanup. */
export function initHeaderHide(list: HTMLElement): () => void {
  let lastTop = 0;
  let lastCompensation = scrollCompensationPx();
  // How far the user has scrolled since they last turned round (down: > 0)
  let travelled = 0;

  onMessagesScroll('header-hide', () => {
    // Past either end it is the rubber band, whose way back is not a scroll up
    const top = Math.max(0, Math.min(list.scrollTop, list.scrollHeight - list.clientHeight));
    const compensation = scrollCompensationPx();
    const moved = top - lastTop - (compensation - lastCompensation);
    lastTop = top;
    lastCompensation = compensation;

    if (top <= HEADER_HIDE_TOP_ZONE_PX) {
      travelled = 0;
      showHeader();
      return;
    }
    if (isProgrammaticScrollActive() || !userScrolledRecently()) {
      travelled = 0;
      return;
    }
    travelled = Math.sign(moved) === -Math.sign(travelled) ? moved : travelled + moved;
    if (travelled <= -HEADER_SHOW_AFTER_PX) showHeader();
    else if (travelled >= HEADER_HIDE_AFTER_PX && isChatShown(list)) {
      document.documentElement.classList.add(HIDDEN_CLASS);
    }
  });

  return useStore.subscribe((state, previous) => {
    const isSameView =
      state.currentConversation?.id === previous.currentConversation?.id &&
      state.isPlannerView === previous.isPlannerView &&
      state.isAgentsView === previous.isAgentsView &&
      state.isStorageView === previous.isStorageView &&
      state.isSportsView === previous.isSportsView &&
      state.isLanguageView === previous.isLanguageView &&
      state.isProjectView === previous.isProjectView;
    if (!isSameView) showHeader();
  });
}
