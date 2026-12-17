/**
 * Tables and code wider than the message: a button that brings the next hidden
 * column, and one that wraps long code lines. Both stand where Copy does, so
 * showing them moves nothing, and only while something is out of sight.
 */
import { createElement } from '../../utils/dom';
import { CHEVRON_LEFT_ICON, CHEVRON_RIGHT_ICON, setIcon } from '../../utils/icons';

const EDGE_PX = 2; // rounding of fractional scroll positions

interface Reach {
  /** Column to bring, and which way it is */
  column: number;
  direction: 'left' | 'right';
}

/** The columns' spans in the scrolled content, px. */
type Span = readonly [start: number, end: number];

/**
 * The next column to bring: the first one cut off on the right, else (at the
 * end) the first one hidden behind the left edge. Null when all are in sight.
 */
export function nextHiddenColumn(spans: readonly Span[], scrollLeft: number, width: number, pinned: number): Reach | null {
  const right = spans.findIndex(([, end], i) => i > 0 && end > scrollLeft + width + EDGE_PX);
  if (right > 0) return { column: right, direction: 'right' };
  const left = spans.findIndex(([start], i) => i > 0 && start < scrollLeft + pinned - EDGE_PX);
  return left > 0 ? { column: left, direction: 'left' } : null;
}

function watchTable(wrapper: HTMLElement): void {
  const scroller = wrapper.querySelector<HTMLElement>('.message-content-scroll-wrapper');
  const heads = [...wrapper.querySelectorAll<HTMLElement>('thead th')];
  const first = heads[0];
  if (!scroller || !first || heads.length < 2) return;
  const button = createElement('button', { type: 'button', class: 'inline-tool-btn table-column-btn' });
  button.hidden = true;
  let reach: Reach | null = null;

  /** A first column that stays in place (phones) covers what scrolls under it. */
  const pinnedWidth = (): number => (getComputedStyle(first).position === 'sticky' ? first.offsetWidth : 0);
  const spans = (): Span[] => {
    // From the widths: a sticky cell's own offset moves with the scroll
    let start = 0;
    return heads.map((head) => [start, (start += head.offsetWidth)] as const);
  };
  const update = (): void => {
    reach = nextHiddenColumn(spans(), scroller.scrollLeft, scroller.clientWidth, pinnedWidth());
    button.hidden = !reach;
    wrapper.classList.toggle('is-wide', !!reach);
    if (!reach) return;
    const name = heads[reach.column]?.textContent?.trim() || 'next';
    if (button.dataset.reach === `${reach.direction} ${name}`) return;
    button.dataset.reach = `${reach.direction} ${name}`;
    button.setAttribute('aria-label', `Show ${name} column`);
    setIcon(button, reach.direction === 'right' ? CHEVRON_RIGHT_ICON : CHEVRON_LEFT_ICON);
    button.prepend(createElement('span', { class: 'table-column-name' }, [name]));
  };
  button.addEventListener('click', () => {
    const span = reach && spans()[reach.column];
    if (!reach || !span) return;
    const [start, end] = span;
    const left = reach.direction === 'right' ? end - scroller.clientWidth : start - pinnedWidth();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ left: Math.ceil(left), behavior: reduced ? 'auto' : 'smooth' });
  });
  scroller.addEventListener('scroll', update, { passive: true });
  wrapper.append(button);
  new ResizeObserver(update).observe(scroller);
}

function watchCode(wrapper: HTMLElement): void {
  const pre = wrapper.querySelector<HTMLElement>(':scope > pre');
  if (!pre) return;
  const button = createElement(
    'button',
    { type: 'button', class: 'inline-tool-btn code-wrap-btn', 'aria-pressed': 'false' },
    ['Wrap lines']
  );
  button.hidden = true;
  button.addEventListener('click', () => {
    const wrapped = wrapper.classList.toggle('is-wrapped');
    button.setAttribute('aria-pressed', String(wrapped));
  });
  wrapper.append(button);
  new ResizeObserver(() => {
    if (!wrapper.classList.contains('is-wrapped')) button.hidden = pre.scrollWidth <= pre.clientWidth + EDGE_PX;
  }).observe(pre);
}

/** Watch a finished message's tables and code blocks. */
export function watchWideBlocks(content: HTMLElement): void {
  if (typeof ResizeObserver === 'undefined') return;
  content.querySelectorAll<HTMLElement>('.table-wrapper').forEach(watchTable);
  content.querySelectorAll<HTMLElement>('.code-block-wrapper').forEach(watchCode);
}
