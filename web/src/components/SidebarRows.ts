/**
 * The sidebar's chat rows (listed, archived, a project's), their recency labels
 * and actions.
 */

import { createElement } from '../utils/dom';
import { formatRelativeTime, groupForDate } from '../utils/relative-time';
import { areChatTitlesHidden, isSidebarPreviewsEnabled, getSwipeQuickAction } from '../utils/preferences';
import {
  ARCHIVE_ICON,
  CLOCK_ICON,
  DELETE_ICON,
  FOLDER_ICON,
  MORE_ICON,
  SPARKLES_ICON,
  UNARCHIVE_ICON,
  createIconButton,
  createIconElement,
} from '../utils/icons';
import { useStore } from '../state/store';
import { chatName } from '../utils/conversation-title';
import type { Conversation } from '../types/api';
import { selectionCheckbox } from './SidebarSelection';
import { isConversationSelected } from '../state/slices/selection';

const el = createElement;

export function groupLabel(text: string): HTMLElement {
  return el('div', { class: 'conversation-group-label' }, [text]);
}

/** Rows under recency labels (Today, Yesterday...), in the given order. */
export function recencyRows(conversations: Conversation[], activeId: string | undefined): HTMLElement[] {
  const rows: HTMLElement[] = [];
  let lastGroup: string | null = null;
  for (const conv of conversations) {
    const group = groupForDate(conv.updated_at);
    if (group !== lastGroup) rows.push(groupLabel(group));
    lastGroup = group;
    rows.push(conversationItem(conv, conv.id === activeId));
  }
  return rows;
}

/**
 * A project's chats as the sidebar shows chats - the same rows, recency
 * groups and actions (the project page; newest first).
 */
export function projectConversationRows(conversations: Conversation[]): HTMLElement[] {
  return recencyRows(conversations, undefined);
}

/** Three bouncing dots under a list while more rows can load. */
export function loadMoreDots(className: string, loading: boolean): HTMLElement {
  return el('div', { class: `${className} ${loading ? 'loading' : ''}` }, [
    el('div', { class: 'loading-dots' }, [el('span'), el('span'), el('span')]),
  ]);
}

/**
 * Roving tabindex: exactly one conversation row should be reachable via
 * Tab (the active one, or the first). Arrow keys move focus from there.
 */
export function ensureListTabStop(container: HTMLElement): void {
  const items = container.querySelectorAll<HTMLElement>('.conversation-item');
  if (items.length === 0) return;
  const hasStop = Array.from(items).some((el) => el.getAttribute('tabindex') === '0');
  if (!hasStop) {
    items[0]?.setAttribute('tabindex', '0');
  }
}

/** A row's relative time (null without an update time). */
function conversationTime(conv: Conversation): HTMLElement | null {
  return conv.updated_at ? el('span', { class: 'conversation-time' }, [formatRelativeTime(conv.updated_at)]) : null;
}

/** A clock when the chat has reminders, watchers or recurring checks (the
 *  header's chip, at a glance): the count from two on. */
function conversationJobs(conv: Conversation): HTMLElement | null {
  const count = conv.scheduled_count ?? 0;
  if (count < 1) return null;
  const label = count === 1 ? '1 scheduled job' : `${count} scheduled jobs`;
  return el('span', { class: 'conversation-jobs', title: label, 'aria-label': label }, [
    createIconElement('conversation-jobs-icon', CLOCK_ICON),
    count > 1 ? String(count) : null,
  ]);
}

/** "⋯ More" on a swiped row. */
function moreButton(dataAttribute: string, id: string): HTMLButtonElement {
  return el('button', { class: 'conversation-more-swipe', [dataAttribute]: id, 'aria-label': 'More actions' }, ['⋯']);
}

/**
 * A single conversation item
 */
export function conversationItem(conv: Conversation, isActive: boolean): HTMLElement {
  const id = conv.id;
  // Bulk delete selection mode: a checkbox per row (none outside it)
  const state = useStore.getState();
  const selected = state.isSelecting && isConversationSelected(state, conv);
  const unread = conv.unreadCount ?? 0;

  return el(
    'div',
    {
      class: `conversation-item-wrapper ${isActive ? 'active' : ''}${selected ? ' selected' : ''}`,
      'data-conv-id': id,
    },
    [
      el(
        'div',
        {
          class: 'conversation-item',
          role: 'button',
          tabindex: isActive ? '0' : '-1',
          ...(isActive ? { 'aria-current': 'true' } : {}),
        },
        [
          selectionCheckbox(conv),
          el('div', { class: 'conversation-text' }, [
            el('div', { class: 'conversation-title' }, [
              conv.is_whats_new ? createIconElement('conversation-title-icon', SPARKLES_ICON) : null,
              chatName(conv),
            ]),
            conv.pinned ? projectLabel(conv) : null,
            // One-line snippet of the newest message (iMessage-style
            // scanability); per-device settings toggle
            !!conv.last_message_preview &&
              isSidebarPreviewsEnabled() &&
              !areChatTitlesHidden() &&
              el('div', { class: 'conversation-preview' }, [conv.last_message_preview]),
          ]),
          unread > 0 && el('span', { class: 'unread-badge' }, [unread > 99 ? '99+' : String(unread)]),
          conversationJobs(conv),
          conversationTime(conv),
          rowMenuButton('data-more-id', id),
        ],
      ),
      swipeActions(id),
    ],
  );
}

/** A row's hover button: every action in one menu, in the timestamp's place. */
function rowMenuButton(dataAttribute: string, id: string): HTMLElement {
  return el('div', { class: 'conversation-actions' }, [
    createIconButton(
      {
        class: 'conversation-more',
        [dataAttribute]: id,
        'aria-label': 'More actions',
        title: 'More actions',
      },
      MORE_ICON,
    ),
  ]);
}

/** "in <project>" under a chat's title where its project is not obvious (Pinned, Archive). */
function projectLabel(conv: Conversation): HTMLElement | null {
  if (!conv.project_id) return null;
  const project = useStore.getState().projects.find((p) => p.id === conv.project_id);
  return project
    ? el('div', { class: 'conversation-project' }, [
        createIconElement('conversation-project-icon', FOLDER_ICON),
        project.name,
      ])
    : null;
}

/**
 * Swipe-revealed action row: ⋯ More plus one quick action. Which quick
 * action (Archive or Delete) is a per-device preference - some people
 * delete far more often than they archive. Delete reuses the existing
 * data-delete-id delegation, so the confirm dialog still applies.
 */
export function swipeActions(convId: string): HTMLElement {
  const quickAction =
    getSwipeQuickAction() === 'delete'
      ? createIconButton(
          { class: 'conversation-delete-swipe', 'data-delete-id': convId, 'aria-label': 'Delete' },
          DELETE_ICON,
        )
      : createIconButton(
          {
            class: 'conversation-archive-swipe',
            'data-archive-id': convId,
            'aria-label': 'Archive',
          },
          ARCHIVE_ICON,
        );
  return el('div', { class: 'conversation-actions-swipe' }, [moreButton('data-more-id', convId), quickAction]);
}

/**
 * A single archived conversation item
 */
export function archivedConversationItem(conv: Conversation): HTMLElement {
  const id = conv.id;
  return el('div', { class: 'conversation-item-wrapper', 'data-conv-id': id }, [
    el('div', { class: 'conversation-item', role: 'button', tabindex: '-1' }, [
      el('div', { class: 'conversation-text' }, [
        el('div', { class: 'conversation-title' }, [chatName(conv)]),
        projectLabel(conv),
      ]),
      conversationTime(conv),
      rowMenuButton('data-more-archived-id', id),
    ]),
    el('div', { class: 'conversation-actions-swipe' }, [
      moreButton('data-more-archived-id', id),
      createIconButton(
        {
          class: 'conversation-unarchive-swipe',
          'data-unarchive-id': id,
          'aria-label': 'Unarchive',
        },
        UNARCHIVE_ICON,
      ),
    ]),
  ]);
}
