/**
 * The user menu in the sidebar's footer.
 */

import { createElement, getElementById, clearElement } from '../utils/dom';
import { createUserAvatarElement } from '../utils/avatar';
import {
  ACTIVITY_ICON,
  ARCHIVE_ICON,
  CHECK_ICON,
  COST_ICON,
  DATABASE_ICON,
  DELETE_ICON,
  FOLDER_ICON,
  LOGOUT_ICON,
  SETTINGS_ICON,
  iconNodes,
} from '../utils/icons';
import type { IconHtml } from '../utils/icons';
import { useStore } from '../state/store';
import { renderTrashEntry } from './TrashView';
import { renderArchiveEntry } from './ArchiveView';

const el = createElement;

/** A user-menu item: its icon, label and extras. */
function menuItem(
  attributes: Record<string, string>,
  icon: IconHtml,
  label: string,
  extras: HTMLElement[] = [],
): HTMLButtonElement {
  return el('button', { ...attributes, role: 'menuitem' }, [iconNodes(icon), el('span', {}, [label]), ...extras]);
}

/**
 * Render user info in sidebar footer
 */
export function renderUserInfo(): void {
  const container = getElementById<HTMLDivElement>('user-info');
  if (!container) return;

  const { user } = useStore.getState();

  if (!user) {
    clearElement(container);
    return;
  }

  const name = user.name || user.email;

  container.replaceChildren(
    el(
      'button',
      {
        id: 'user-menu-btn',
        class: 'user-menu-btn',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
      },
      [createUserAvatarElement(user.picture || undefined, name), el('span', { class: 'user-name' }, [name])],
    ),
    el('div', { class: 'user-menu hidden', role: 'menu' }, [
      menuItem({ id: 'settings-btn', class: 'user-menu-item' }, SETTINGS_ICON, 'Settings'),
      menuItem({ id: 'memories-btn', class: 'user-menu-item' }, DATABASE_ICON, 'Library'),
      el('hr', { class: 'user-menu-divider' }),
      menuItem({ class: 'user-menu-item user-menu-archive', 'data-route': 'archive' }, ARCHIVE_ICON, 'Archive', [
        el('span', { class: 'archive-count' }, []),
      ]),
      menuItem({ class: 'user-menu-item user-menu-trash', 'data-route': 'trash' }, DELETE_ICON, 'Trash', [
        el('span', { class: 'archive-count trash-count' }, []),
      ]),
      menuItem({ id: 'new-project-btn', class: 'user-menu-item' }, FOLDER_ICON, 'New project'),
      menuItem({ id: 'select-chats-btn', class: 'user-menu-item' }, CHECK_ICON, 'Select chats'),
      el('hr', { class: 'user-menu-divider' }),
      menuItem({ id: 'cost-history-btn', class: 'user-menu-item' }, COST_ICON, 'Cost history'),
      ...(user.is_admin ? [menuItem({ id: 'admin-btn', class: 'user-menu-item' }, ACTIVITY_ICON, 'Admin')] : []),
      el('hr', { class: 'user-menu-divider' }),
      menuItem({ id: 'logout-btn', class: 'user-menu-item user-menu-item-danger' }, LOGOUT_ICON, 'Log out'),
    ]),
  );

  // Re-apply archive/trash badge state (the menu was just re-rendered)
  renderArchiveEntry();
  renderTrashEntry();
}
