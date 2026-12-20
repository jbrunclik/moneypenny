/**
 * Publishes the room the thread keeps for notices that stay up, as
 * --notice-top (the spend banner under the header) and --notice-bottom
 * (lasting toasts above the composer: offline, the update notice) on :root.
 * The list's spacers add them, so neither notice covers a chat's first or
 * last lines (Astra design QA, Dec 2026). Short-lived toasts get no room:
 * the thread would jump twice for a three-second message.
 *
 * A reader at the bottom stays at the bottom; one reading higher up keeps
 * their line when the banner above them comes or goes.
 */
import { getElementById, isScrolledToBottom, userScrolledSince } from '../utils/dom';
import { scrollOwner } from '../utils/scroll-owner';
import { repinToBottom } from '../utils/programmatic-scroll';
import { holdTurnAnchor, isAtTurnAnchor, isTurnAnchored, refreshTurnSpace } from '../components/messages/turn-anchor';
import { createLogger } from '../utils/logger';

const log = createLogger('notice-insets');

/** Between a notice and the thread's text */
export const NOTICE_GAP_PX = 12;

interface NoticeGeometry {
  /** The spend banner's height, 0 without one */
  bannerHeight: number;
  /** The toast stack's bottom edge (viewport px) */
  toastsBottom: number;
  /** The top edges of the lasting toasts (viewport px) */
  lastingTops: number[];
}

/** The room to keep above and below the thread, in px. */
export function noticeInsets({ bannerHeight, toastsBottom, lastingTops }: NoticeGeometry): {
  top: number;
  bottom: number;
} {
  const top = bannerHeight > 0 ? Math.round(bannerHeight) + NOTICE_GAP_PX : 0;
  const bottom = lastingTops.length > 0 ? Math.round(toastsBottom - Math.min(...lastingTops)) + NOTICE_GAP_PX : 0;
  return { top, bottom };
}

function measure(): { top: number; bottom: number } {
  const banner = document.querySelector<HTMLElement>('.spend-banner');
  const toasts = getElementById<HTMLElement>('toast-container');
  const lasting = toasts ? Array.from(toasts.querySelectorAll<HTMLElement>('.toast-lasting')) : [];
  return noticeInsets({
    bannerHeight: banner?.getBoundingClientRect().height ?? 0,
    toastsBottom: toasts?.getBoundingClientRect().bottom ?? 0,
    lastingTops: lasting.map((el) => el.getBoundingClientRect().top),
  });
}

function readPx(name: string): number {
  return parseInt(document.documentElement.style.getPropertyValue(name), 10) || 0;
}

/** Keep the reader's place once the spacers changed (see composer-height). */
function keepPlace(messages: HTMLElement, wasAtBottom: boolean, atAnchor: boolean, topMoved: number, seenAt: number): void {
  scrollOwner(messages)?.reconcile();
  if (isTurnAnchored()) {
    if (atAnchor) holdTurnAnchor(messages, 'resize');
    else refreshTurnSpace(messages);
  } else if (wasAtBottom) {
    // A frame later, unless the user scrolled in it (as the composer does)
    requestAnimationFrame(() => {
      if (!userScrolledSince(seenAt)) repinToBottom(messages);
    });
  } else if (topMoved !== 0 && messages.scrollTop > 0) {
    scrollOwner(messages)?.shiftBy(topMoved);
  }
}

function publish(): void {
  const { top, bottom } = measure();
  const prevTop = readPx('--notice-top');
  const prevBottom = readPx('--notice-bottom');
  if (top === prevTop && bottom === prevBottom) return;

  const messages = getElementById<HTMLDivElement>('messages');
  const wasAtBottom = messages ? isScrolledToBottom(messages) : false;
  const atAnchor = messages ? isAtTurnAnchor(messages) : false;
  const seenAt = performance.now();

  document.documentElement.style.setProperty('--notice-top', `${top}px`);
  document.documentElement.style.setProperty('--notice-bottom', `${bottom}px`);
  log.debug('Notice insets changed', { top, bottom });
  if (messages) keepPlace(messages, wasAtBottom, atAnchor, top - prevTop, seenAt);
}

/** Watch the toast stack and the banner's place; call after initToast. */
export function initNoticeInsets(): void {
  const toasts = getElementById<HTMLElement>('toast-container');
  const bannerParent = getElementById<HTMLElement>('messages')?.parentElement;
  if (typeof ResizeObserver === 'function' && toasts) new ResizeObserver(publish).observe(toasts);
  // The banner is inserted before the list and removed on dismiss; toasts
  // re-render (a swap of the same height resizes nothing)
  const mutationObserver = new MutationObserver(publish);
  if (bannerParent) mutationObserver.observe(bannerParent, { childList: true });
  if (toasts) mutationObserver.observe(toasts, { childList: true });
  publish();
}
