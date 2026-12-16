/**
 * "Knowledge" on a project's page: its instructions (read, then Edit), its
 * memories (the first few, then Show all) and its documents. The memory and
 * document sections are the Library's own.
 */
import { PROJECT_LIMIT_SHOW_RATIO, PROJECT_MEMORY_PREVIEW_COUNT } from '../config';
import type { ProjectDetail } from '../types/api';
import { autoResizeTextarea, createElement } from '../utils/dom';
import { createDocumentSection } from './DocumentSection';
import { sectionHead } from './KnowledgeSection';
import { createMemorySection } from './MemorySection';
import type { ProjectPageActions } from './ProjectPage';

/** "" until the count passes PROJECT_LIMIT_SHOW_RATIO of the limit, then "54 of 60". */
export function limitLabel(count: number, limit: number): string {
  return count > PROJECT_LIMIT_SHOW_RATIO * limit ? `${count} of ${limit}` : '';
}

/** A section's quiet count, or the limit once near it. */
const countLabel =
  (limit: number) =>
  (count: number): string =>
    limitLabel(count, limit) || (count > 0 ? String(count) : '');

function button(label: string, variant: 'primary' | 'secondary' | 'link', onClick: () => void): HTMLButtonElement {
  const el = createElement('button', { type: 'button', class: `btn btn-${variant} btn-sm` }, [label]);
  el.addEventListener('click', onClick);
  return el;
}

/** The saved text; long ones fold, with Show all when the fold cuts something. */
function instructionsText(text: string): HTMLElement[] {
  const body = createElement('p', { class: 'project-instructions-text is-clamped' }, [text]);
  const more = button('Show all', 'link', () => {
    const clamped = body.classList.toggle('is-clamped');
    more.textContent = clamped ? 'Show all' : 'Show less';
  });
  more.hidden = true;
  // Whether it is cut depends on the column's width: measured once laid out
  // and again on resize
  const check = (): void => {
    if (body.classList.contains('is-clamped')) more.hidden = body.scrollHeight <= body.clientHeight + 1;
  };
  requestAnimationFrame(check);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(check).observe(body);
  return [body, more];
}

function instructionsEditor(
  text: string,
  limit: number,
  onSave: (next: string) => Promise<void>,
  onCancel: () => void
): HTMLElement[] {
  const input = createElement('textarea', {
    class: 'field-input project-instructions-input',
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
    void onSave(input.value.trim()).finally(() => {
      save.disabled = false;
    });
  });
  queueMicrotask(() => {
    autoResizeTextarea(input);
    input.focus();
  });
  return [input, createElement('div', { class: 'project-instructions-footer' }, [count, button('Cancel', 'secondary', onCancel), save])];
}

function renderInstructions(detail: ProjectDetail, onSave: ProjectPageActions['onSaveInstructions']): HTMLElement {
  let saved = detail.instructions;
  const section = createElement('section', { class: 'knowledge-section project-instructions' });
  const showRead = (): void => {
    const edit = button(saved ? 'Edit' : 'Add', 'link', showEditor);
    section.replaceChildren(
      sectionHead('Instructions', '', edit),
      ...(saved
        ? instructionsText(saved)
        : [createElement('p', { class: 'knowledge-empty' }, ['Set a budget, preferences or other guidance for every chat here.'])])
    );
  };
  const showEditor = (): void => {
    const save = async (next: string): Promise<void> => {
      try {
        await onSave(next);
      } catch {
        return; // Said by the caller; the editor keeps the text
      }
      saved = next;
      showRead();
    };
    section.replaceChildren(sectionHead('Instructions', ''), ...instructionsEditor(saved, detail.instructions_limit, save, showRead));
  };
  showRead();
  return section;
}

function authorsOf(detail: ProjectDetail, items: { id: string; author_name: string | null }[]): ReadonlyMap<string, string> | undefined {
  return detail.project.shared ? new Map(items.map((item) => [item.id, item.author_name ?? ''])) : undefined;
}

export function renderProjectKnowledge(detail: ProjectDetail, actions: ProjectPageActions): HTMLElement {
  return createElement('section', { class: 'project-knowledge', 'aria-label': 'Knowledge' }, [
    createElement('h3', { class: 'knowledge-title project-knowledge-title' }, ['Knowledge']),
    renderInstructions(detail, actions.onSaveInstructions),
    createMemorySection(
      {
        id: 'project-memories',
        title: 'Memories',
        empty: 'What Moneypenny learns in these chats is kept here, for every chat in the project.',
        countLabel: countLabel(detail.memory_limit),
        previewCount: PROJECT_MEMORY_PREVIEW_COUNT,
      },
      { items: detail.memories, deleted: detail.deleted_memories, authors: authorsOf(detail, detail.memories) },
      actions.memory
    ),
    createDocumentSection(
      {
        id: 'project-documents',
        title: 'Documents',
        empty: 'Ask Moneypenny to keep a document you share in a chat here.',
        countLabel: countLabel(detail.documents_limit),
      },
      { items: detail.documents, deleted: detail.deleted_documents, authors: authorsOf(detail, detail.documents) },
      actions.document
    ),
  ]);
}
