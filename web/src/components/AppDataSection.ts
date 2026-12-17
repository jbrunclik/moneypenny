/**
 * What agents, programs and the Planner keep for themselves: a group per
 * owner, its entries loaded when it opens. Deleting here can't be undone, so
 * both deletes ask first.
 */
import { useStore } from '../state/store';
import { createElement } from '../utils/dom';
import { DELETE_ICON, MORE_ICON, createIconButton } from '../utils/icons';
import type { KVKeysResponse, KVNamespacesResponse } from '../types/api';
import { showActionSheet } from './ActionSheet';
import { createDataValue, keyLabel } from './data-value';
import { createDisclosure } from './Disclosure';
import type { SectionView } from './KnowledgeSection';
import { showConfirm } from './Modal';
import { createErrorLine, createLoadingLine, sectionHead } from './PageParts';
import { toast } from './Toast';

export interface AppDataActions {
  load: (namespace: string) => Promise<KVKeysResponse>;
  deleteKey: (namespace: string, key: string) => Promise<unknown>;
  clear: (namespace: string) => Promise<unknown>;
}

/** A value with more rows than this starts folded */
const VALUE_PREVIEW_ROWS = 8;
/** A long text counts as a row per this many characters */
const ROW_CHARS = 60;

function entryCount(count: number): string {
  return `${count} ${count === 1 ? 'entry' : 'entries'}`;
}

function rowCount(block: HTMLElement): number {
  const lines = block.querySelectorAll('dt, li').length;
  return Math.max(lines, Math.ceil((block.textContent ?? '').length / ROW_CHARS));
}

function valueBlock(value: string): HTMLElement[] {
  const block = createDataValue(value, 'app-data-value');
  if (rowCount(block) <= VALUE_PREVIEW_ROWS) return [block];
  block.classList.add('is-clamped');
  const toggle = createElement('button', { type: 'button', class: 'btn btn-link btn-sm', 'aria-expanded': 'false' }, ['Show all']);
  toggle.addEventListener('click', () => {
    const clamped = block.classList.toggle('is-clamped');
    toggle.textContent = clamped ? 'Show all' : 'Show less';
    toggle.setAttribute('aria-expanded', String(!clamped));
  });
  return [block, toggle];
}

function entryRow(entry: KVKeysResponse['keys'][number], onDelete: (row: HTMLElement) => void): HTMLElement {
  const remove = createIconButton({ type: 'button', class: 'btn-icon app-data-delete', title: 'Delete', 'aria-label': `Delete ${keyLabel(entry.key)}` }, DELETE_ICON);
  const row = createElement('li', { class: 'page-row app-data-entry' }, [
    createElement('div', { class: 'knowledge-body' }, [createElement('p', { class: 'app-data-key', title: entry.key }, [keyLabel(entry.key)]), ...valueBlock(entry.value)]),
    remove,
  ]);
  remove.addEventListener('click', () => onDelete(row));
  return row;
}

const PLACE_NAMES: Record<string, string> = {
  sports: 'Sports programs',
  language: 'Language programs',
  planner_usual_owner: 'Who usually takes care of a calendar',
};

/** What keeps the entries, in words; a namespace the app does not know is shown as it is. */
function namespaceName(namespace: string): string {
  const agentId = namespace.startsWith('agent:') ? namespace.slice('agent:'.length) : null;
  if (agentId === null) return PLACE_NAMES[namespace] ?? namespace;
  const title = useStore.getState().conversations.find((c) => c.id === agentId)?.title;
  return title ? `Agent: ${title}` : 'Agent';
}

function groupRow(namespace: string, count: number, actions: AppDataActions, onGone: () => void): HTMLElement {
  const name = namespaceName(namespace);
  const content = createElement('div', { class: 'app-data-entries' });
  const disclosure = createDisclosure([createElement('span', { class: 'app-data-name', title: namespace }, [name])], [content], { detail: entryCount(count) });
  const detail = disclosure.querySelector('.disclosure-detail');

  const deleteEntry = async (key: string, row: HTMLElement): Promise<void> => {
    const confirmed = await showConfirm({
      title: 'Delete entry?',
      subject: keyLabel(key),
      message: ' will be deleted for good. Whatever uses it starts without it.',
      confirmLabel: 'Delete entry',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await actions.deleteKey(namespace, key);
    } catch {
      toast.error('Couldn’t delete this entry. Try again.');
      return;
    }
    row.remove();
    const left = content.querySelectorAll('.app-data-entry').length;
    if (detail) detail.textContent = entryCount(left);
    if (left === 0) onGone();
  };

  const load = async (): Promise<void> => {
    content.replaceChildren(createLoadingLine('Loading entries…'));
    try {
      const { keys } = await actions.load(namespace);
      content.replaceChildren(
        createElement('ul', { class: 'page-list' }, keys.map((entry) => entryRow(entry, (row) => void deleteEntry(entry.key, row))))
      );
    } catch {
      content.replaceChildren(createErrorLine('Entries unavailable', 'They could not be loaded.', () => void load()));
    }
  };
  disclosure.addEventListener('toggle', () => {
    if (disclosure.open) void load();
  });

  const clear = async (): Promise<void> => {
    const confirmed = await showConfirm({
      title: 'Delete all entries?',
      subject: name,
      message: ' will lose everything it keeps here, for good.',
      confirmLabel: 'Delete all',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await actions.clear(namespace);
    } catch {
      toast.error('Couldn’t delete these entries. Try again.');
      return;
    }
    toast.success('Entries deleted.');
    onGone();
  };
  const more = createIconButton({ type: 'button', class: 'btn-icon app-data-more', title: 'More', 'aria-label': `More actions for ${name}`, 'aria-haspopup': 'menu' }, MORE_ICON);
  more.addEventListener('click', () => {
    showActionSheet(name, [{ label: 'Delete all entries', icon: DELETE_ICON, danger: true, onSelect: () => void clear() }], { anchor: more });
  });
  return createElement('li', { class: 'page-row app-data-group' }, [disclosure, more]);
}

export function createAppDataSection(view: SectionView, data: KVNamespacesResponse, actions: AppDataActions): HTMLElement {
  const section = createElement('section', { class: 'knowledge-section app-data-section', id: view.id });
  let groups = data.namespaces;
  const render = (): void => {
    section.replaceChildren(
      sectionHead(view.title, view.countLabel(groups.length)),
      groups.length > 0
        ? createElement('ul', { class: 'page-list' }, groups.map(({ namespace, key_count: count }) =>
            groupRow(namespace, count, actions, () => {
              groups = groups.filter((group) => group.namespace !== namespace);
              render();
            })
          ))
        : createElement('p', { class: 'knowledge-empty' }, [view.empty])
    );
  };
  render();
  return section;
}
