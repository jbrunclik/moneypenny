/**
 * The project page's hero: the project's mark and name (the owner renames it
 * in place), who has access, how many chats and when the last one moved;
 * Share for the owner and a ⋯ menu with the rarer actions.
 */
import { createElement } from '../utils/dom';
import { createIconButton, DELETE_ICON, EDIT_ICON, iconNodes, LOGOUT_ICON, MORE_ICON, USERS_ICON } from '../utils/icons';
import { formatRelativeTime } from '../utils/relative-time';
import { useStore } from '../state/store';
import { showActionSheet, type SheetAction } from './ActionSheet';
import { startInlineRename } from './inline-rename';
import { createProjectGlyph, membersText } from './project-glyph';
import type { Conversation, ProjectDetail } from '../types/api';
import type { ProjectPageCallbacks } from './ProjectPage';

/** Members shown as avatars before the rest collapse into "+N". */
const MAX_AVATARS = 4;

/** "2 chats", "last chat 2h ago" ([] without chats). */
export function heroMetaText(chats: Conversation[], now: Date = new Date()): string[] {
  if (chats.length === 0) return [];
  const newest = chats.reduce((a, b) => (b.updated_at > a.updated_at ? b : a));
  const ago = formatRelativeTime(newest.updated_at, now);
  return [
    `${chats.length} ${chats.length === 1 ? 'chat' : 'chats'}`,
    ago === 'now' ? 'last chat just now' : `last chat ${ago} ago`,
  ];
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function renderAvatars(names: string[]): HTMLSpanElement {
  const shown = names.slice(0, MAX_AVATARS).map((name) =>
    createElement('span', { class: 'project-avatar', title: name }, [initials(name)])
  );
  const rest = names.length - MAX_AVATARS;
  if (rest > 0) shown.push(createElement('span', { class: 'project-avatar project-avatar--more' }, [`+${rest}`]));
  return createElement('span', { class: 'project-avatars', 'aria-hidden': 'true' }, shown);
}

/** Avatars + who has access; for the owner a button that opens the share sheet. */
function renderMembers(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLElement {
  const { project } = detail;
  const children = [renderAvatars(project.member_names), membersText(project, useStore.getState().user?.id)];
  if (!project.is_owner) return createElement('span', { class: 'project-members' }, children);
  const members = createElement(
    'button',
    { type: 'button', class: 'project-members project-members-btn', title: 'Share' },
    children
  );
  members.addEventListener('click', callbacks.onShare);
  return members;
}

/** The meta line under the name; re-rendered alone when the store's chats change. */
export function renderHeroMeta(
  detail: ProjectDetail,
  chats: Conversation[],
  callbacks: ProjectPageCallbacks,
  now: Date = new Date()
): HTMLDivElement {
  const parts = heroMetaText(chats, now).map((text, i) =>
    // The second part (last chat) drops out on narrow screens
    createElement('span', { class: i === 0 ? 'project-hero-part' : 'project-hero-part project-hero-last' }, [text])
  );
  return createElement('div', { class: 'project-hero-meta' }, [renderMembers(detail, callbacks), ...parts]);
}

/** The name: the owner renames it in place (a click, or Rename in the menu), like a chat title. */
function renderName(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLHeadingElement {
  const name = createElement('h2', { class: 'project-name' }, [detail.project.name]);
  if (detail.project.is_owner) {
    name.classList.add('renameable');
    name.title = 'Rename project';
    name.addEventListener('click', () => startInlineRename(name, callbacks.onRename, 'project-name-input'));
  }
  return name;
}

function menuActions(detail: ProjectDetail, name: HTMLElement, callbacks: ProjectPageCallbacks): SheetAction[] {
  if (!detail.project.is_owner) {
    return [{ label: 'Leave', icon: LOGOUT_ICON, danger: true, onSelect: callbacks.onLeave }];
  }
  return [
    {
      label: 'Rename',
      icon: EDIT_ICON,
      onSelect: () => startInlineRename(name, callbacks.onRename, 'project-name-input'),
    },
    { label: 'Delete', icon: DELETE_ICON, danger: true, onSelect: callbacks.onDelete },
  ];
}

function renderActions(detail: ProjectDetail, name: HTMLElement, callbacks: ProjectPageCallbacks): HTMLDivElement {
  const actions: HTMLElement[] = [];
  if (detail.project.is_owner) {
    const share = createElement(
      'button',
      { type: 'button', class: 'btn btn-secondary btn-sm project-share', 'aria-label': 'Share' },
      [iconNodes(USERS_ICON), createElement('span', { class: 'project-share-label' }, ['Share'])]
    );
    share.addEventListener('click', callbacks.onShare);
    actions.push(share);
  }
  const more = createIconButton(
    { type: 'button', class: 'btn btn-secondary btn-sm project-more', 'aria-label': 'More actions', title: 'More actions' },
    MORE_ICON
  );
  more.addEventListener('click', () => showActionSheet(detail.project.name, menuActions(detail, name, callbacks)));
  actions.push(more);
  return createElement('div', { class: 'project-hero-actions' }, actions);
}

export function renderProjectHero(
  detail: ProjectDetail,
  chats: Conversation[],
  callbacks: ProjectPageCallbacks,
  now: Date = new Date()
): HTMLDivElement {
  const name = renderName(detail, callbacks);
  return createElement('div', { class: 'project-hero' }, [
    createProjectGlyph('lg'),
    createElement('div', { class: 'project-hero-title' }, [name, renderHeroMeta(detail, chats, callbacks, now)]),
    renderActions(detail, name, callbacks),
  ]);
}
