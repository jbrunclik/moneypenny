/**
 * What the sidebar shows in the list's place for Archive and Trash: the head
 * with the way back, and a line where there is nothing to list.
 */
import { createElement } from '../utils/dom';
import { CHEVRON_RIGHT_ICON, createIconElement } from '../utils/icons';

interface FolderHead {
  title: string;
  count: number;
  /** Marks the Back button for the click handlers in core/events.ts */
  backAttribute: string;
  action?: HTMLElement | null;
}

export function folderHead({ title, count, backAttribute, action }: FolderHead): HTMLElement {
  return createElement('div', { class: 'archive-view-header' }, [
    createElement('button', { type: 'button', class: 'archive-back-btn', [backAttribute]: '', 'aria-label': 'Back to chats' }, [
      createIconElement('archive-back-icon', CHEVRON_RIGHT_ICON),
    ]),
    createElement('span', { class: 'archive-view-title' }, [title]),
    count > 0 && createElement('span', { class: 'archive-count' }, [String(count)]),
    action ?? null,
  ]);
}

/**
 * Nothing to list, and why. When loading it failed: `retry` is what its button
 * does, or the attribute core/events.ts knows it by.
 */
export function listNotice(title: string, detail?: string, retry?: (() => void) | Record<string, string>): HTMLElement {
  const attributes = typeof retry === 'object' ? retry : {};
  const button = retry && createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm', ...attributes }, ['Retry']);
  if (button && typeof retry === 'function') button.addEventListener('click', retry);
  return createElement('div', { class: 'list-notice', ...(retry ? { role: 'alert' } : {}) }, [
    createElement('p', {}, [title]),
    !!detail && createElement('p', { class: 'list-notice-detail' }, [detail]),
    button ?? null,
  ]);
}
