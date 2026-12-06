/**
 * A project's page: the hero (project-hero.ts), the user's own chats in it,
 * and what Moneypenny knows in it (project-knowledge.ts). The app's composer
 * below starts a chat in the project.
 */
import { createElement } from '../utils/dom';
import { FOLDER_ICON, HISTORY_ICON } from '../utils/icons';
import { projectConversationRows } from './Sidebar';
import { projectChatTotal, renderProjectHero } from './project-hero';
import { renderProjectKnowledge } from './project-knowledge';
import type { Conversation, ProjectDetail } from '../types/api';
import { createEmptyState } from './EmptyState';
import type { DocumentCallbacks } from './kv-documents';
import { sectionTitle } from './kv-store-parts';
import type { MemoryCallbacks } from './KVStorePage';

/** What the project page can do (errors are surfaced by the caller). */
export interface ProjectPageCallbacks extends MemoryCallbacks, DocumentCallbacks {
  onLoadMoreChats: () => void;
  onSaveInstructions: (instructions: string) => Promise<void>;
  /** The owner renamed the project in place */
  onRename: (name: string) => void;
  onShare: () => void;
  onDelete: () => void;
  onLeave: () => void;
}

/** The user's chats in the project, a page at a time. */
export interface ProjectChats {
  conversations: Conversation[];
  hasMore: boolean;
}

export function renderProjectLoading(): HTMLDivElement {
  return createElement('div', { class: 'kv-store project-page' }, [
    createElement('div', { class: 'kv-store-loading' }, [
      createElement('div', { class: 'loading-spinner' }),
      createElement('p', {}, ['Loading project...']),
    ]),
  ]);
}

/** The "Your chats" section (re-rendered alone when the store's chats change). */
export function renderProjectChats(
  chats: ProjectChats,
  callbacks: ProjectPageCallbacks,
  total: number = chats.conversations.length
): HTMLDivElement {
  const section = createElement('div', { class: 'kv-store-section project-chats' }, [
    sectionTitle(HISTORY_ICON, 'Your chats', String(total)),
  ]);
  if (chats.conversations.length === 0) {
    section.appendChild(
      createEmptyState({
        icon: FOLDER_ICON,
        title: 'No chats yet',
        hint: 'Start one below.',
        compact: true,
      })
    );
    return section;
  }
  // The sidebar's own rows: same look, actions, swipe (core/events, gestures)
  const list = createElement('div', { class: 'project-chat-list' }, projectConversationRows(chats.conversations));
  section.appendChild(list);
  if (chats.hasMore) {
    const more = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm project-more-chats' }, [
      'Show more',
    ]);
    more.addEventListener('click', callbacks.onLoadMoreChats);
    section.appendChild(more);
  }
  return section;
}

/** The whole project page. */
export function renderProjectPage(
  detail: ProjectDetail,
  chats: ProjectChats,
  callbacks: ProjectPageCallbacks
): HTMLDivElement {
  const total = projectChatTotal(detail.project, chats);
  return createElement('div', { class: 'kv-store project-page', 'data-project-id': detail.project.id }, [
    renderProjectHero(detail, chats.conversations, callbacks, { total }),
    createElement('div', { class: 'project-layout' }, [
      renderProjectChats(chats, callbacks, total),
      renderProjectKnowledge(detail, callbacks),
    ]),
  ]);
}
