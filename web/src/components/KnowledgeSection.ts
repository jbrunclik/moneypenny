/**
 * A list of things Moneypenny keeps (memories, documents): rows with a More
 * menu, Delete with Undo, and the recently deleted ones folded under them.
 * The Library and a project's page show the same sections; MemorySection.ts
 * and DocumentSection.ts say what a row holds. Styles: components/knowledge.css.
 */
import { ApiError } from '../api/http';
import { createElement } from '../utils/dom';
import { DELETE_ICON, MORE_ICON, createIconButton } from '../utils/icons';
import { formatAgo } from '../utils/relative-time';
import { showActionSheet, type SheetAction } from './ActionSheet';
import { createDisclosure } from './Disclosure';
import { createErrorLine } from './PageParts';
import { toast } from './Toast';

type Child = Node | string | null | false | undefined;

export interface KnowledgeItem {
  id: string;
  deleted_at?: string | null | undefined;
}

/** How a section looks on its page. */
export interface SectionView {
  id: string;
  title: string;
  /** The line shown while the list is empty */
  empty: string;
  /** The count beside the title ("" hides it) */
  countLabel: (count: number) => string;
  /** More rows than this fold behind Show all */
  previewCount?: number;
}

/** What one kind of thing shows and does. */
export interface KnowledgeKind<T extends KnowledgeItem> {
  /** In the messages: "Memory moved to Recently deleted." */
  noun: string;
  className: string;
  /** The short text its buttons are named by */
  name: (item: T) => string;
  statement: (item: T) => HTMLElement;
  meta: (item: T) => Child[];
  /** Buttons that stay in the row, before More */
  actions?: (item: T) => HTMLElement[];
  /** `replace` shows a changed item in the same place */
  menu: (item: T, replace: (next: T) => void) => SheetAction[];
  remove: (id: string) => Promise<unknown>;
  restore: (id: string) => Promise<unknown>;
  /** The item as it is after a restore, when that changes it */
  restored?: (item: T) => T;
}

function metaLine(parts: Child[]): HTMLElement | false {
  const shown = parts.filter((part): part is Node | string => !!part);
  return shown.length > 0 && createElement('div', { class: 'knowledge-meta' }, shown.map((part) => createElement('span', {}, [part])));
}

/** The head of a section: its title, the count, and an action of its own. */
export function sectionHead(title: string, count: string, action?: HTMLElement): HTMLElement {
  return createElement('div', { class: 'knowledge-head' }, [
    createElement('h3', { class: 'knowledge-title' }, [title]),
    !!count && createElement('span', { class: 'knowledge-count' }, [count]),
    action ?? null,
  ]);
}

/** In a section's place when it could not be loaded. */
export function createSectionError(view: Pick<SectionView, 'id' | 'title'>, onRetry: () => void): HTMLElement {
  return createElement('section', { class: 'knowledge-section', id: view.id }, [
    sectionHead(view.title, ''),
    createErrorLine(`${view.title} unavailable`, 'They could not be loaded.', onRetry),
  ]);
}

/** A deleted thing: its name, when it went, and Restore. */
export function deletedRow(name: string, deletedAt: string | null | undefined, onRestore: () => void): HTMLElement {
  const restore = createElement('button', { type: 'button', class: 'btn btn-link btn-sm knowledge-restore', 'aria-label': `Restore ${name}` }, [
    'Restore',
  ]);
  restore.addEventListener('click', onRestore);
  return createElement('li', { class: 'page-row knowledge-row knowledge-row--deleted' }, [
    createElement('div', { class: 'knowledge-body' }, [
      createElement('p', { class: 'knowledge-statement' }, [name]),
      metaLine([deletedAt && `Deleted ${formatAgo(deletedAt)}`]),
    ]),
    restore,
  ]);
}

/** Recently deleted, folded; nothing while there are none. */
export function deletedRows(label: string, rows: HTMLElement[], open = false): HTMLElement | null {
  if (rows.length === 0) return null;
  return createDisclosure([label], [createElement('ul', { class: 'page-list' }, rows)], {
    className: 'knowledge-deleted',
    detail: String(rows.length),
    open,
  });
}

export function createKnowledgeSection<T extends KnowledgeItem>(
  view: SectionView,
  kind: KnowledgeKind<T>,
  initial: { items: T[]; deleted: T[] }
): HTMLElement {
  let { items, deleted } = initial;
  let expanded = false;
  const section = createElement('section', { class: `knowledge-section ${kind.className}`, id: view.id });

  const focusRow = (id: string | undefined): void => {
    if (id) section.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"] .knowledge-more`)?.focus();
  };

  const restore = async (item: T): Promise<void> => {
    try {
      await kind.restore(item.id);
    } catch (error) {
      // 409: the list is full, and the message says what to do
      const full = error instanceof ApiError && error.status === 409;
      toast.error(full ? error.message : `Could not restore this ${kind.noun.toLowerCase()}. Try again.`);
      return;
    }
    deleted = deleted.filter((other) => other.id !== item.id);
    const back = { ...item, deleted_at: null };
    items = [kind.restored?.(back) ?? back, ...items];
    render();
    focusRow(item.id);
    toast.success(`${kind.noun} restored.`);
  };

  const remove = async (item: T): Promise<void> => {
    try {
      await kind.remove(item.id);
    } catch {
      toast.error(`Could not delete this ${kind.noun.toLowerCase()}. Try again.`);
      return;
    }
    const index = items.findIndex((other) => other.id === item.id);
    items = items.filter((other) => other.id !== item.id);
    const gone = { ...item, deleted_at: new Date().toISOString() };
    deleted = [gone, ...deleted];
    render();
    focusRow((items[index] ?? items[index - 1])?.id);
    toast.success(`${kind.noun} moved to Recently deleted.`, { action: { label: 'Undo', onClick: () => void restore(gone) } });
  };

  const openMenu = (item: T, anchor: Element): void => {
    const own = kind.menu(item, (next) => {
      items = items.map((other) => (other.id === next.id ? next : other));
      render();
      focusRow(next.id);
    });
    showActionSheet(
      kind.name(item),
      [...own, { label: 'Delete', icon: DELETE_ICON, danger: true, startsGroup: own.length > 0, onSelect: () => void remove(item) }],
      { anchor }
    );
  };

  const row = (item: T): HTMLElement => {
    const more = createIconButton(
      { type: 'button', class: 'btn-icon knowledge-more', title: 'More', 'aria-label': `More actions for ${kind.name(item)}`, 'aria-haspopup': 'menu' },
      MORE_ICON
    );
    more.addEventListener('click', () => openMenu(item, more));
    return createElement('li', { class: 'page-row knowledge-row', 'data-item-id': item.id }, [
      createElement('div', { class: 'knowledge-body' }, [kind.statement(item), metaLine(kind.meta(item))]),
      ...(kind.actions?.(item) ?? []),
      more,
    ]);
  };

  const showAll = (): HTMLElement | null => {
    if (expanded || view.previewCount === undefined || items.length <= view.previewCount) return null;
    const button = createElement('button', { type: 'button', class: 'btn btn-link btn-sm knowledge-show-all' }, [`Show all ${items.length}`]);
    button.addEventListener('click', () => {
      expanded = true;
      render();
      focusRow(items[view.previewCount ?? 0]?.id);
    });
    return button;
  };

  function render(): void {
    const more = showAll();
    const shown = more ? items.slice(0, view.previewCount) : items;
    const wasOpen = section.querySelector<HTMLDetailsElement>('.knowledge-deleted')?.open ?? false;
    const gone = deletedRows(
      'Recently deleted',
      deleted.map((item) => deletedRow(kind.name(item), item.deleted_at, () => void restore(item))),
      wasOpen
    );
    const list = items.length > 0
      ? createElement('ul', { class: 'page-list' }, shown.map(row))
      : createElement('p', { class: 'knowledge-empty' }, [view.empty]);
    section.replaceChildren(sectionHead(view.title, view.countLabel(items.length)), list, ...(more ? [more] : []), ...(gone ? [gone] : []));
  }

  render();
  return section;
}
