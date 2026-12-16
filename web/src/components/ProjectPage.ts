/**
 * A project's page: the user's own chats in it beside what Moneypenny knows
 * in it (project-knowledge.ts); phones show one at a time. The project's name
 * and its actions are in the top bar (core/project-header.ts), and the app's
 * composer below starts a chat in the project.
 */
import { createElement } from '../utils/dom';
import { LOCK_ICON, USERS_ICON, createIconElement } from '../utils/icons';
import type { Conversation, Project, ProjectDetail } from '../types/api';
import type { DocumentActions } from './DocumentSection';
import { sectionHead } from './KnowledgeSection';
import type { MemoryActions } from './MemorySection';
import { createPage } from './PageParts';
import { renderProjectKnowledge } from './project-knowledge';
import { projectConversationRows } from './Sidebar';

/** What the project page can do. */
export interface ProjectPageActions {
  memory: MemoryActions;
  document: DocumentActions;
  onLoadMoreChats: () => void;
  /** Rejects when it was not saved (the caller said so); the editor keeps the text */
  onSaveInstructions: (instructions: string) => Promise<void>;
}

/** The user's chats in the project, a page at a time. */
export interface ProjectChats {
  conversations: Conversation[];
  hasMore: boolean;
}

/**
 * The user's chats in the project: the loaded page, or the server's count
 * while more pages can load (a page alone would undercount).
 */
export function projectChatTotal(project: Project, chats: ProjectChats): number {
  const loaded = chats.conversations.length;
  return chats.hasMore ? Math.max(project.chat_count, loaded) : loaded;
}

/** The "Your chats" section (re-rendered alone when the store's chats change). */
export function renderProjectChats(chats: ProjectChats, onLoadMore: () => void): HTMLElement {
  if (chats.conversations.length === 0) {
    return createElement('section', { class: 'project-chats' }, [
      sectionHead('Start your first chat', ''),
      createElement('p', { class: 'knowledge-empty' }, [
        'Write below to start a chat here. To bring in a chat you already have, open its More menu and choose Move to project.',
      ]),
    ]);
  }
  const more = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm project-more-chats' }, ['Show more']);
  more.addEventListener('click', onLoadMore);
  return createElement('section', { class: 'project-chats' }, [
    sectionHead('Your chats', ''),
    // The sidebar's own rows: same look, actions, swipe (core/events, gestures)
    createElement('div', { class: 'project-chat-list' }, projectConversationRows(chats.conversations)),
    chats.hasMore && more,
  ]);
}

/** In a shared project: what the others see, and what they don't. */
function sharedNote(): HTMLElement {
  return createElement('div', { class: 'project-scope' }, [
    createIconElement('project-scope-icon', USERS_ICON),
    createElement('p', {}, [
      createElement('strong', {}, ['Instructions, memories and documents are shared. Chats are not.']),
      ' Your replies here can also use your own memories and documents; the others never see those.',
    ]),
  ]);
}

/** Phones: Chats or Knowledge, each keeping its own place. */
function viewSwitch(page: () => HTMLElement): HTMLElement {
  const places: Record<string, number> = {};
  const options = [
    ['chats', 'Chats'],
    ['knowledge', 'Knowledge'],
  ] as const;
  const buttons = options.map(([view, label]) => {
    const button = createElement('button', { type: 'button', class: 'segment', 'aria-pressed': String(view === 'chats') }, [label]);
    button.addEventListener('click', () => {
      const scroller = document.getElementById('messages');
      const current = page().dataset.view ?? 'chats';
      if (scroller) places[current] = scroller.scrollTop;
      page().dataset.view = view;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      if (scroller) scroller.scrollTop = places[view] ?? 0;
    });
    return button;
  });
  return createElement('div', { class: 'segments project-view-switch', role: 'group', 'aria-label': 'Show' }, buttons);
}

/** The whole project page. */
export function renderProjectPage(detail: ProjectDetail, chats: ProjectChats, actions: ProjectPageActions): HTMLElement {
  const page: HTMLElement = createPage('project-page', [
    detail.project.shared && sharedNote(),
    viewSwitch(() => page),
    createElement('div', { class: 'project-layout' }, [
      renderProjectChats(chats, actions.onLoadMoreChats),
      renderProjectKnowledge(detail, actions),
    ]),
  ]);
  page.dataset.projectId = detail.project.id;
  page.dataset.view = 'chats';
  return page;
}

/** Who can see the project and how many chats the user has in it, for the bar. */
export function projectMeta(project: Project, members: string, chatTotal: number): HTMLElement {
  return createElement('p', { class: 'project-meta' }, [
    createIconElement('project-meta-icon', project.shared ? USERS_ICON : LOCK_ICON),
    createElement('span', { class: 'project-meta-members' }, [members]),
    createElement('span', { class: 'project-meta-chats' }, [`${chatTotal} ${chatTotal === 1 ? 'chat' : 'chats'}`]),
  ]);
}
