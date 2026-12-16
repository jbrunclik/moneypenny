/**
 * New agent: a link in the top bar, or the empty page's one action. Apart from
 * the page, which loads on its own when first opened.
 */
import { createElement } from '../utils/dom';
import { PLUS_ICON, createIconElement } from '../utils/icons';

export function createNewAgentButton(onCreate: () => void, className: string): HTMLButtonElement {
  const button = createElement('button', { type: 'button', class: className, 'aria-label': 'New agent' }, [
    createIconElement('chat-header-link-icon', PLUS_ICON),
    createElement('span', {}, ['New agent']),
  ]);
  button.addEventListener('click', onCreate);
  return button;
}
