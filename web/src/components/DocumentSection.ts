/**
 * The documents Moneypenny keeps: download in the row; its details (what it
 * holds and when it is used) in a dialog.
 */
import { createElement } from '../utils/dom';
import { DOWNLOAD_ICON, INFO_ICON, createIconButton } from '../utils/icons';
import { formatAgo, formatCalendarDay, localToday } from '../utils/relative-time';
import { formatFileSize } from '../utils/file-size';
import type { SavedDocument } from '../types/api';
import { openDialog } from './Dialog';
import { createKnowledgeSection, type KnowledgeKind, type SectionView } from './KnowledgeSection';

export interface DocumentActions {
  remove: (id: string) => Promise<unknown>;
  restore: (id: string) => Promise<unknown>;
  download: (id: string, fileName: string) => void;
}

function isExpired(doc: SavedDocument): boolean {
  return !!doc.valid_until && doc.valid_until < localToday();
}

function endText(doc: SavedDocument): string | null {
  if (!doc.valid_until) return null;
  return `${isExpired(doc) ? 'Expired' : 'Keep until'} ${formatCalendarDay(doc.valid_until)}`;
}

function showDetails(doc: SavedDocument, actions: DocumentActions): void {
  const download = createElement('button', { type: 'button', class: 'btn btn-secondary' }, ['Download']);
  download.addEventListener('click', () => actions.download(doc.id, doc.filename));
  const rows: [string, string | null][] = [
    ['What it holds', doc.summary],
    ['Used for', doc.use_for],
    ['File', `${doc.filename} · ${formatFileSize(doc.size_bytes)}`],
    ['Saved', [formatAgo(doc.created_at), endText(doc)].filter(Boolean).join(' · ')],
  ];
  openDialog({
    id: 'document-details',
    title: doc.title,
    body: [
      createElement(
        'dl',
        { class: 'knowledge-details' },
        rows.flatMap(([label, text]) => (text ? [createElement('dt', {}, [label]), createElement('dd', {}, [text])] : []))
      ),
    ],
    footer: [download],
  });
}

export function createDocumentSection(
  view: SectionView,
  data: { items: SavedDocument[]; deleted: SavedDocument[]; authors?: ReadonlyMap<string, string> | undefined },
  actions: DocumentActions
): HTMLElement {
  const kind: KnowledgeKind<SavedDocument> = {
    noun: 'Document',
    className: 'document-section',
    name: (doc) => doc.title,
    statement: (doc) => {
      const open = createElement('button', { type: 'button', class: 'knowledge-statement knowledge-open', 'aria-haspopup': 'dialog' }, [doc.title]);
      open.addEventListener('click', () => showDetails(doc, actions));
      return open;
    },
    meta: (doc) => {
      const author = data.authors?.get(doc.id);
      return [endText(doc) ?? `Saved ${formatAgo(doc.created_at)}`, formatFileSize(doc.size_bytes), author && `By ${author}`];
    },
    actions: (doc) => {
      const download = createIconButton(
        { type: 'button', class: 'btn-icon knowledge-download', title: 'Download', 'aria-label': `Download ${doc.title}` },
        DOWNLOAD_ICON
      );
      download.addEventListener('click', () => actions.download(doc.id, doc.filename));
      return [download];
    },
    menu: (doc) => [{ label: 'Details', icon: INFO_ICON, onSelect: () => showDetails(doc, actions) }],
    remove: actions.remove,
    restore: actions.restore,
    // The server drops a last day that has passed
    restored: (doc) => (isExpired(doc) ? { ...doc, valid_until: null } : doc),
  };
  return createKnowledgeSection(view, kind, data);
}
