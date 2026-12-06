/**
 * "What Moneypenny knows" on the project page: one card with the project's
 * instructions (read, then Edit), its memory (the first few, then Show all),
 * its documents, and one Recently deleted disclosure. The memory and document
 * rows are the Data page's own (their actions and flows), shown quietly.
 */
import { PROJECT_LIMIT_SHOW_RATIO, PROJECT_MEMORY_PREVIEW_COUNT } from '../config';
import { autoResizeTextarea, createElement } from '../utils/dom';
import { BRAIN_ICON, EDIT_ICON } from '../utils/icons';
import { renderDocumentsSections } from './kv-documents';
import { sectionTitle } from './kv-store-parts';
import { renderDeletedMemoriesSection, renderMemoriesSection } from './KVStorePage';
import type { DocumentsResponse, ProjectDetail } from '../types/api';
import type { ProjectPageCallbacks } from './ProjectPage';

/** "" until the count passes PROJECT_LIMIT_SHOW_RATIO of the limit, then "54 of 60". */
export function limitLabel(count: number, limit: number): string {
  return count > PROJECT_LIMIT_SHOW_RATIO * limit ? `${count} of ${limit}` : '';
}

/** A section heading with its quiet count, or the limit once near it. */
function setSectionCount(section: HTMLElement, count: number, limit: number): void {
  const title = section.querySelector('.kv-store-section-title');
  if (!title) return;
  title.querySelector('.project-section-count')?.remove();
  const label = limitLabel(count, limit) || (count > 0 ? String(count) : '');
  if (label) title.appendChild(createElement('span', { class: 'project-section-count' }, [label]));
}

function button(label: string, variant: 'primary' | 'secondary' | 'link', onClick: () => void): HTMLButtonElement {
  const cls = variant === 'link' ? 'project-link-btn' : `btn btn-${variant} btn-sm`;
  const el = createElement('button', { type: 'button', class: cls }, [label]);
  el.addEventListener('click', onClick);
  return el;
}

function instructionsReadView(text: string, onEdit: () => void): HTMLElement[] {
  if (!text) {
    return [
      createElement('p', { class: 'project-instructions-empty' }, ['No instructions yet']),
      button('Add', 'secondary', onEdit),
    ];
  }
  const body = createElement('p', { class: 'project-instructions-text is-clamped' }, [text]);
  const more = button('Show more', 'link', () => {
    const clamped = body.classList.toggle('is-clamped');
    more.textContent = clamped ? 'Show more' : 'Show less';
  });
  more.hidden = true;
  offerShowMoreWhenClamped(body, more);
  return [body, more];
}

/**
 * The toggle shows only when the four-line clamp actually cuts the text: that
 * depends on the card's width (it changes at the layout breakpoint), so it is
 * measured once laid out and again on resize.
 */
function offerShowMoreWhenClamped(body: HTMLElement, more: HTMLButtonElement): void {
  const check = (): void => {
    if (!body.classList.contains('is-clamped')) return;
    more.hidden = body.scrollHeight <= body.clientHeight + 1;
  };
  requestAnimationFrame(check);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(check).observe(body);
}

function instructionsEditor(
  text: string,
  limit: number,
  onSave: (next: string) => Promise<void>,
  onCancel: () => void
): HTMLElement[] {
  const input = createElement('textarea', {
    class: 'settings-textarea project-instructions-input',
    placeholder: 'How the assistant should work in this project (tone, units, what to keep in mind)...',
    maxlength: String(limit),
    'aria-label': 'Project instructions',
  });
  input.value = text;
  const count = createElement('span', { class: 'project-instructions-count' }, [limitLabel(text.length, limit)]);
  input.addEventListener('input', () => {
    count.textContent = limitLabel(input.value.length, limit);
    autoResizeTextarea(input);
  });
  const save = button('Save', 'primary', () => {
    save.disabled = true;
    void onSave(input.value).finally(() => {
      save.disabled = false;
    });
  });
  queueMicrotask(() => {
    autoResizeTextarea(input);
    input.focus();
  });
  return [
    input,
    createElement('div', { class: 'project-instructions-footer' }, [
      count,
      button('Cancel', 'secondary', onCancel),
      save,
    ]),
  ];
}

function renderInstructions(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLElement {
  let saved = detail.instructions;
  const edit = createElement('button', { type: 'button', class: 'project-link-btn project-instructions-edit' }, [
    'Edit',
  ]);
  const body = createElement('div', { class: 'project-instructions-body' });
  const showRead = (): void => {
    edit.hidden = !saved;
    body.replaceChildren(...instructionsReadView(saved, showEditor));
  };
  const showEditor = (): void => {
    edit.hidden = true;
    const onSave = async (next: string): Promise<void> => {
      try {
        await callbacks.onSaveInstructions(next);
      } catch {
        return; // Surfaced by the caller; the editor keeps the text
      }
      saved = next;
      showRead();
    };
    body.replaceChildren(...instructionsEditor(saved, detail.instructions_limit, onSave, showRead));
  };
  edit.addEventListener('click', showEditor);
  showRead();
  const title = sectionTitle(EDIT_ICON, 'Instructions', '');
  title.appendChild(edit);
  return createElement('div', { class: 'kv-store-section project-instructions' }, [title, body]);
}

/**
 * The first few memories, the rest behind "Show all N". Returns a refresh for
 * when rows go (a delete): the label counts what is left, and the button goes
 * once all fit. Once expanded, everything stays shown.
 */
function memoryPreview(section: HTMLElement): () => void {
  let expanded = false;
  const all = button('', 'link', () => {
    expanded = true;
    refresh();
  });
  all.classList.add('project-memory-all');
  const refresh = (): void => {
    const items = [...section.querySelectorAll<HTMLElement>('.memory-item')];
    const fold = !expanded && items.length > PROJECT_MEMORY_PREVIEW_COUNT;
    items.forEach((item, i) => {
      item.hidden = fold && i >= PROJECT_MEMORY_PREVIEW_COUNT;
    });
    if (!fold) {
      all.remove();
      return;
    }
    all.textContent = `Show all ${items.length}`;
    if (!all.isConnected) section.appendChild(all);
  };
  refresh();
  return refresh;
}

/** Keep a section's quiet count in step with its list's rows (deletes, restores). */
function followCount(section: HTMLElement, rowSelector: string, limit: number, onChange?: () => void): void {
  const list = section.querySelector('.kv-memories-list');
  if (!list) return;
  new MutationObserver(() => {
    setSectionCount(section, list.querySelectorAll(`:scope > ${rowSelector}`).length, limit);
    onChange?.();
  }).observe(list, { childList: true });
}

function renderMemory(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLElement {
  const authors = detail.project.shared
    ? new Map(detail.memories.map((m) => [m.id, m.author_name ?? '']))
    : undefined;
  const section = renderMemoriesSection(detail.memories, callbacks, {
    limit: detail.memory_limit,
    emptyHint: "What the assistant learns in this project's chats is kept here, for every chat in it.",
    authors,
    compact: true,
  });
  section.classList.add('project-memory');
  section.querySelector('.kv-store-section-title')?.replaceWith(sectionTitle(BRAIN_ICON, 'Memory', ''));
  setSectionCount(section, detail.memories.length, detail.memory_limit);
  const refreshPreview = memoryPreview(section);
  followCount(section, '.memory-item', detail.memory_limit, refreshPreview);
  return section;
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

/** Deleted memories and documents behind one disclosure; hidden while empty, its count kept live. */
function renderDeleted(detail: ProjectDetail, callbacks: ProjectPageCallbacks, deletedDocs: HTMLElement): HTMLDetailsElement {
  const summary = createElement('summary', { class: 'project-deleted-summary' });
  const deletedMemories = detail.deleted_memories.length
    ? [renderDeletedMemoriesSection(detail.deleted_memories, callbacks)]
    : [];
  const details = createElement('details', { class: 'project-deleted' }, [summary, ...deletedMemories, deletedDocs]);
  const recount = (): void => {
    const count = details.querySelectorAll('.memory-item--deleted').length;
    const text = `Recently deleted (${count})`;
    // Only on a change: rewriting the summary is itself a mutation it observes
    if (summary.textContent !== text) summary.textContent = text;
    details.hidden = count === 0;
  };
  recount();
  new MutationObserver(recount).observe(details, { childList: true, subtree: true });
  return details;
}

export function renderProjectKnowledge(detail: ProjectDetail, callbacks: ProjectPageCallbacks): HTMLElement {
  const [documents, deletedDocs] = renderDocumentsSections(documentsData(detail), callbacks);
  const parts: HTMLElement[] = [renderInstructions(detail, callbacks), renderMemory(detail, callbacks)];
  if (documents) {
    documents.querySelector('.kv-store-section-title')?.querySelector('.kv-store-section-count')?.remove();
    setSectionCount(documents, detail.documents.length, detail.documents_limit);
    followCount(documents, '.kv-doc-item', detail.documents_limit);
    parts.push(documents);
  }
  return createElement('section', { class: 'project-knowledge', 'aria-label': 'What Moneypenny knows' }, [
    createElement('p', { class: 'project-knowledge-eyebrow' }, ['What Moneypenny knows']),
    ...parts,
    ...(deletedDocs ? [renderDeleted(detail, callbacks, deletedDocs)] : []),
  ]);
}
