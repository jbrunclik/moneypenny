/**
 * A project's page: the hero (project-hero.ts), the user's own chats in it,
 * the project instructions, memory and documents. The app's composer below
 * starts a chat in the project.
 */
import { createElement } from '../utils/dom';
import { BRAIN_ICON, EDIT_ICON, FOLDER_ICON, HISTORY_ICON } from '../utils/icons';
import { projectConversationRows } from './Sidebar';
import { renderProjectHero } from './project-hero';
import type { Conversation, DocumentsResponse, ProjectDetail } from '../types/api';
import { createEmptyState } from './EmptyState';
import { renderDocumentsSections, type DocumentCallbacks } from './kv-documents';
import { sectionTitle } from './kv-store-parts';
import { renderDeletedMemoriesSection, renderMemoriesSection, type MemoryCallbacks } from './KVStorePage';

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
export function renderProjectChats(chats: ProjectChats, callbacks: ProjectPageCallbacks): HTMLDivElement {
  const section = createElement('div', { class: 'kv-store-section project-chats' }, [
    sectionTitle(HISTORY_ICON, 'Your chats', String(chats.conversations.length)),
  ]);
  if (chats.conversations.length === 0) {
    section.appendChild(
      createEmptyState({
        icon: FOLDER_ICON,
        title: 'No chats in this project yet',
        hint: 'Start one here, or move a chat in from its menu.',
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

function countClass(count: number, limit: number): string {
  if (count > limit) return 'error';
  return count > limit * 0.9 ? 'warning' : '';
}

function renderInstructionsSection(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLDivElement {
  const limit = detail.instructions_limit;
  const textarea = createElement('textarea', {
    class: 'settings-textarea project-instructions-input',
    placeholder: 'How the assistant should work in this project (tone, units, what to keep in mind)...',
    maxlength: String(limit),
    'aria-label': 'Project instructions',
  });
  textarea.value = detail.instructions;
  const count = createElement('span', { class: 'settings-char-count project-instructions-count' }, [
    `${detail.instructions.length}/${limit}`,
  ]);
  const saved = createElement('span', { class: 'project-instructions-saved' }, ['']);
  let lastSaved = detail.instructions;
  textarea.addEventListener('input', () => {
    count.textContent = `${textarea.value.length}/${limit}`;
    count.className = `settings-char-count project-instructions-count ${countClass(textarea.value.length, limit)}`;
  });
  textarea.addEventListener('blur', () => {
    const text = textarea.value;
    if (text === lastSaved) return;
    void callbacks
      .onSaveInstructions(text)
      .then(() => {
        lastSaved = text;
        saved.textContent = 'Saved';
      })
      .catch(() => {
        saved.textContent = '';
      });
  });
  return createElement('div', { class: 'kv-store-section project-instructions' }, [
    sectionTitle(EDIT_ICON, 'Instructions', ''),
    textarea,
    createElement('div', { class: 'project-instructions-footer' }, [saved, count]),
  ]);
}

function documentsData(detail: ProjectDetail): DocumentsResponse {
  return {
    documents: detail.documents,
    deleted: detail.deleted_documents,
    limit: detail.documents_limit,
    bytes_used: 0,
    bytes_limit: 0,
  };
}

/** The whole project page. */
export function renderProjectPage(
  detail: ProjectDetail,
  chats: ProjectChats,
  callbacks: ProjectPageCallbacks
): HTMLDivElement {
  const authors = detail.project.shared
    ? new Map(detail.memories.map((m) => [m.id, m.author_name ?? '']))
    : undefined;
  const memories = renderMemoriesSection(detail.memories, callbacks, {
    limit: detail.memory_limit,
    emptyHint: "What the assistant learns in this project's chats is kept here, for every chat in it.",
    authors,
  });
  memories.classList.add('project-memory');
  memories.querySelector('.kv-store-section-title')?.replaceWith(
    sectionTitle(BRAIN_ICON, 'Project memory', `${detail.memories.length}/${detail.memory_limit}`)
  );
  const deletedMemories = detail.deleted_memories.length
    ? [renderDeletedMemoriesSection(detail.deleted_memories, callbacks)]
    : [];
  return createElement('div', { class: 'kv-store project-page', 'data-project-id': detail.project.id }, [
    renderProjectHero(detail, chats.conversations, callbacks),
    renderProjectChats(chats, callbacks),
    renderInstructionsSection(detail, callbacks),
    memories,
    ...deletedMemories,
    ...renderDocumentsSections(documentsData(detail), callbacks),
  ]);
}
