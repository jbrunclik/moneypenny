/**
 * What every page in the reading column is made of: the column itself, the
 * line shown while it loads, and the line shown in place of what could not be
 * loaded. Styles: components/page.css.
 */
import { createElement } from '../utils/dom';
import { WARNING_ICON, createIconElement } from '../utils/icons';

/** A problem in the content's place: what is missing, why, and Retry. */
export function createErrorLine(title: string, message: string, onRetry: () => void): HTMLElement {
  const retry = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, ['Retry']);
  retry.addEventListener('click', onRetry);
  return createElement('div', { class: 'error-line', role: 'alert' }, [
    createIconElement('error-line-icon', WARNING_ICON),
    createElement('div', { class: 'error-line-text' }, [
      createElement('strong', {}, [title]),
      createElement('span', {}, [message]),
    ]),
    retry,
  ]);
}

export function createLoadingLine(text: string): HTMLElement {
  return createElement('div', { class: 'loading-line', role: 'status' }, [
    createElement('span', { class: 'loading-line-light', 'aria-hidden': 'true' }),
    text,
  ]);
}

/** Facts by name: a label at the left, its value at the right edge. */
export function detailRows(rows: readonly (readonly [label: string, value: string])[]): HTMLElement {
  return createElement(
    'dl',
    { class: 'detail-rows' },
    rows.map(([label, value]) => createElement('div', {}, [createElement('dt', {}, [label]), createElement('dd', {}, [value])]))
  );
}

export function createPage(className: string, children: (Node | null | false)[]): HTMLElement {
  return createElement('div', { class: `page ${className}` }, children);
}

/** The head of a section: its title, the count, and an action of its own. */
export function sectionHead(title: string, note: string | HTMLElement, action?: HTMLElement): HTMLElement {
  return createElement('div', { class: 'page-section-head' }, [
    createElement('h3', { class: 'page-section-title' }, [title]),
    !!note && createElement('span', { class: 'page-section-note' }, [note]),
    action ?? null,
  ]);
}
