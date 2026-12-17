/** Reading the message list's layout for the scroll session. */
import type { Band } from './geometry';

/** Room below the content that the session asks for (layout.css adds it to the list's end). */
export const RESERVE_PROPERTY = '--turn-reserve';

/**
 * An element's top in the list's scroll coordinates. Layout offsets, not
 * getBoundingClientRect: a message's entrance animation transforms it.
 */
export function contentTop(list: HTMLElement, el: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = el;
  while (node && node !== list) {
    top += node.offsetTop;
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
  }
  return top;
}

export interface Layout {
  band: Band;
  contentEnd: number;
  gap: number;
}

/** The band and the end of the content, without the room the session reserved. */
export function measureLayout(list: HTMLElement, reserve: number): Layout {
  const style = getComputedStyle(list);
  const spacer = parseFloat(getComputedStyle(list, '::after').height) || 0;
  const gap = parseFloat(style.rowGap) || 0;
  let last = list.lastElementChild;
  while (last instanceof HTMLElement && last.offsetParent === null) last = last.previousElementSibling;
  const contentEnd = last instanceof HTMLElement ? contentTop(list, last) + last.offsetHeight : 0;
  return {
    gap,
    contentEnd,
    band: {
      height: list.clientHeight,
      top: parseFloat(style.scrollPaddingTop) || 0,
      bottom: Math.max(0, spacer - reserve) + (spacer > 0 ? gap : 0) + (parseFloat(style.paddingBottom) || 0),
    },
  };
}

/** What the reader is looking at: an element, and where it and the list stood. */
export interface Mark {
  /** The innermost block first, its message last: a re-render may replace the inner ones */
  chain: { el: HTMLElement; top: number }[];
  scrollTop: number;
}

/** The first of `elements` (in page order) that ends below `line`. */
function firstEndingBelow(list: HTMLElement, elements: HTMLElement[], line: number): HTMLElement | null {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const el = elements[middle] as HTMLElement;
    if (contentTop(list, el) + el.offsetHeight > line) high = middle;
    else low = middle + 1;
  }
  return elements[low] ?? null;
}

const htmlChildren = (el: Element): HTMLElement[] =>
  [...el.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.offsetParent !== null);

// The messages, and the planner's day above its chat
const READ_SELECTOR = '.message, .planner-dashboard-message';
// Enough to reach a paragraph or a list item inside a message
const MARK_DEPTH = 5;

/** Mark what stands at the top of the readable area. Null when no chat is shown. */
export function captureMark(list: HTMLElement, topInset: number): Mark | null {
  const line = list.scrollTop + topInset;
  const chain: Mark['chain'] = [];
  // Only what is read: the older-page loader and the like come and go
  const content = htmlChildren(list).filter((el) => el.matches(READ_SELECTOR));
  let next = firstEndingBelow(list, content, line);
  while (next && chain.length < MARK_DEPTH) {
    chain.unshift({ el: next, top: contentTop(list, next) });
    // Below the line already: what is inside it moves with it
    if (contentTop(list, next) >= line) break;
    next = firstEndingBelow(list, htmlChildren(next), line);
  }
  return chain.length > 0 ? { chain, scrollTop: list.scrollTop } : null;
}

/** How far the marked content has moved since; null when it is gone or hidden. */
export function markShift(list: HTMLElement, mark: Mark): number | null {
  const known = mark.chain.find(({ el }) => el.offsetParent !== null && list.contains(el));
  return known ? contentTop(list, known.el) - known.top : null;
}
