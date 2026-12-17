/**
 * A long message the user typed or pasted shows its first six lines, with
 * Show full text under it: what was pasted in must not push its answer away.
 */
import { createElement, revealInList } from '../../utils/dom';

const FOLD_LINES = 6; // also .message-fold's line clamp (messages.css)

// Letters on a bubble's line, for the first guess before it is laid out
const PHONE_LINE_CHARS = 38;
const DESKTOP_LINE_CHARS = 72;

/** Whether the text probably takes more than six lines: the toggle then has its room from the start. */
function isProbablyLong(text: string): boolean {
  const perLine = window.matchMedia?.('(max-width: 768px)').matches ? PHONE_LINE_CHARS : DESKTOP_LINE_CHARS;
  const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return lines > FOLD_LINES;
}

/** Fold `body` (the message's text) and return the button that opens it, for under the bubble. */
export function foldLongText(body: HTMLElement, text: string): HTMLButtonElement {
  body.classList.add('message-fold');
  const toggle = createElement(
    'button',
    { type: 'button', class: 'btn btn-link btn-sm message-fold-toggle', 'aria-expanded': 'false' },
    ['Show full text']
  );
  toggle.hidden = !isProbablyLong(text);
  toggle.addEventListener('click', () => {
    const folded = body.classList.toggle('message-fold');
    toggle.textContent = folded ? 'Show full text' : 'Show less';
    toggle.setAttribute('aria-expanded', String(!folded));
    // Folded from further down: back to the message, not to what came after it
    const message = body.closest<HTMLElement>('.message');
    const list = message?.closest<HTMLElement>('#messages');
    if (folded && message && list && message.getBoundingClientRect().top < list.getBoundingClientRect().top) {
      revealInList(message, 'start');
    }
  });
  // The width decides what fits: checked once laid out, before it is painted
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      if (body.classList.contains('message-fold') && body.clientHeight > 0) {
        toggle.hidden = body.scrollHeight <= body.clientHeight + 1;
      }
    }).observe(body);
  }
  return toggle;
}
