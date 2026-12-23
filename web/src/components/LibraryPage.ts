/**
 * The Library: what Moneypenny remembers, its topic notes, the documents it keeps, recently
 * deleted projects, and the app's own data. One page; the links in the top
 * bar jump between its sections. A part that could not be loaded says so in
 * its place.
 */
import { offMessagesScroll, onMessagesScroll } from '../utils/scroll-manager';
import { createElement } from '../utils/dom';
import type { DocumentsResponse, KVNamespacesResponse, Memory, NotesResponse, Project } from '../types/api';
import { createAppDataSection, type AppDataActions } from './AppDataSection';
import { createDocumentSection, type DocumentActions } from './DocumentSection';
import { createSectionError, deletedRow, deletedRows, type SectionView } from './KnowledgeSection';
import { createMemorySection, type MemoryActions } from './MemorySection';
import { createNoteSection, type NoteActions } from './NoteSection';
import { createPage } from './PageParts';
import { toast } from './Toast';

/** The page's parts; null for one that could not be loaded. */
export interface LibraryData {
  memories: { items: Memory[]; deleted: Memory[]; limit: number } | null;
  notes: NotesResponse | null;
  documents: DocumentsResponse | null;
  deletedProjects: Project[];
  appData: KVNamespacesResponse | null;
}

export interface LibraryActions {
  memory: MemoryActions;
  note: NoteActions;
  document: DocumentActions;
  appData: AppDataActions;
  restoreProject: (id: string) => Promise<unknown>;
  onRetry: () => void;
}

/** Its sections, in the page's order; the top bar links to them. */
const SECTIONS = {
  memories: { id: 'library-memories', label: 'Memories', title: 'What Moneypenny remembers' },
  notes: { id: 'library-notes', label: 'Notes', title: 'Notes' },
  documents: { id: 'library-documents', label: 'Documents', title: 'Documents' },
  appData: { id: 'library-app-data', label: 'App data', title: 'App data' },
} as const;

const TABS_SCROLL_KEY = 'library-tabs';

function view(key: keyof typeof SECTIONS, empty: string, countLabel: (count: number) => string): SectionView {
  const { id, title } = SECTIONS[key];
  return { id, title, empty, countLabel };
}

function deletedProjects(projects: Project[], restore: LibraryActions['restoreProject']): HTMLElement | null {
  let left = projects;
  const section = createElement('section', { class: 'knowledge-section' });
  const render = (open: boolean): void => {
    const rows = left.map((project) =>
      deletedRow(project.name, project.deleted_at, () => {
        restore(project.id)
          .then(() => {
            left = left.filter((other) => other.id !== project.id);
            if (left.length > 0) render(true);
            else section.remove();
            toast.success('Project restored with its memories and documents.');
          })
          .catch(() => toast.error('Couldn’t restore this project. Try again.'));
      })
    );
    const list = deletedRows('Recently deleted projects', rows, open);
    section.replaceChildren(...(list ? [list] : []));
  };
  render(false);
  return left.length > 0 ? section : null;
}

export function createLibraryPage(data: LibraryData, actions: LibraryActions): HTMLElement {
  const { memories, notes, documents, appData } = data;
  return createPage('library-page', [
    memories
      ? createMemorySection(
          view('memories', 'What matters from your chats is remembered here.', (n) => `${n} of ${memories.limit}`),
          memories,
          actions.memory
        )
      : createSectionError({ ...SECTIONS.memories, title: SECTIONS.memories.label }, actions.onRetry),
    notes
      ? createNoteSection(
          view('notes', 'Ask Moneypenny to save what a chat settled as a note.', (n) => (n > 0 ? String(n) : '')),
          { items: notes.notes, deleted: notes.deleted },
          actions.note
        )
      : createSectionError(SECTIONS.notes, actions.onRetry),
    documents
      ? createDocumentSection(
          view('documents', 'Ask Moneypenny to keep a document you share in a chat.', (n) => (n > 0 ? `${n} of ${documents.limit}` : '')),
          { items: documents.documents, deleted: documents.deleted },
          actions.document
        )
      : createSectionError(SECTIONS.documents, actions.onRetry),
    deletedProjects(data.deletedProjects, actions.restoreProject),
    appData
      ? createAppDataSection(view('appData', 'Agents and programs keep their notes here.', (n) => (n > 0 ? String(n) : '')), appData, actions.appData)
      : createSectionError(SECTIONS.appData, actions.onRetry),
  ]);
}

/** The links to the sections, for the top bar; the one on screen is marked. */
export function createLibraryTabs(): HTMLElement {
  const sections = Object.values(SECTIONS);
  let picked: { id: string; distance: number } | null = null;
  const nav = createElement(
    'nav',
    { class: 'chat-header-tabs', 'aria-label': 'Library sections' },
    sections.map(({ id, label }) => {
      const tab = createElement('button', { type: 'button', class: 'chat-header-tab', 'data-section': id }, [label]);
      tab.addEventListener('click', () => {
        picked = { id, distance: Infinity };
        mark();
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
      });
      return tab;
    })
  );
  const mark = (): void => {
    const container = document.getElementById('messages');
    if (!container) return;
    const inset = parseFloat(getComputedStyle(container).scrollPaddingTop) || 0;
    const range = Math.max(0, container.scrollHeight - container.clientHeight);
    const topOf = (id: string): number =>
      (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) - container.getBoundingClientRect().top;
    // A picked section stays marked until the page moves away from it: a short
    // page can't bring it to the top
    if (picked) {
      const target = Math.min(range, container.scrollTop + topOf(picked.id) - inset);
      const distance = Math.abs(target - container.scrollTop);
      picked = distance > picked.distance + 1 ? null : { id: picked.id, distance };
    }
    // The line a section must pass moves down with the page, so the first one
    // is marked at the top and the last one at the end
    const line = inset + (range > 0 ? container.scrollTop / range : 0) * (container.clientHeight - inset);
    const passed = sections.filter(({ id }) => topOf(id) <= line + 1);
    const current = picked?.id ?? (passed.at(-1) ?? sections[0])?.id;
    for (const tab of nav.children) {
      if ((tab as HTMLElement).dataset.section === current) tab.setAttribute('aria-current', 'location');
      else tab.removeAttribute('aria-current');
    }
  };
  mark();
  // Opening a disclosure grows the page: the section on screen may be another one
  const container = document.getElementById('messages');
  const onToggle = (): void => {
    if (nav.isConnected) requestAnimationFrame(mark);
    else container?.removeEventListener('toggle', onToggle, true);
  };
  container?.addEventListener('toggle', onToggle, true);
  onMessagesScroll(TABS_SCROLL_KEY, () => {
    if (nav.isConnected) mark();
    else offMessagesScroll(TABS_SCROLL_KEY);
  });
  return nav;
}
