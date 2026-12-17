/**
 * The memories Moneypenny keeps: each with its kind, age and last day, and a
 * menu to protect it or to see and restore the text before its last change.
 */
import { createElement } from '../utils/dom';
import { HISTORY_ICON, LOCK_ICON, UNLOCK_ICON, createIconElement } from '../utils/icons';
import { formatAgo, formatCalendarDay } from '../utils/relative-time';
import type { Memory } from '../types/api';
import type { SheetAction } from './ActionSheet';
import { openDialog } from './Dialog';
import { createKnowledgeSection, type KnowledgeKind, type SectionView } from './KnowledgeSection';
import { toast } from './Toast';

export interface MemoryActions {
  remove: (id: string) => Promise<unknown>;
  restore: (id: string) => Promise<unknown>;
  setProtected: (id: string, isProtected: boolean) => Promise<unknown>;
  restorePrevious: (id: string) => Promise<Memory>;
}

const CATEGORIES: Record<string, string> = {
  preference: 'Preference',
  fact: 'Fact',
  context: 'Context',
  goal: 'Goal',
};

/** The text before the last change, and the way back to it. */
function showPrevious(memory: Memory, previous: string, actions: MemoryActions, replace: (next: Memory) => void): void {
  const restore = createElement('button', { type: 'button', class: 'btn btn-primary' }, ['Restore this version']);
  const dialog = openDialog({
    id: 'memory-previous',
    title: 'Before the last change',
    body: [createElement('p', { class: 'knowledge-previous' }, [previous])],
    footer: [restore],
  });
  restore.addEventListener('click', () => {
    restore.disabled = true;
    actions
      .restorePrevious(memory.id)
      .then((next) => {
        dialog.close();
        replace({ ...memory, ...next });
      })
      .catch(() => {
        restore.disabled = false;
        toast.error('Couldn’t restore this version. Try again.');
      });
  });
}

function menu(memory: Memory, actions: MemoryActions, replace: (next: Memory) => void): SheetAction[] {
  const isProtected = memory.protected === true;
  const toggle = async (): Promise<void> => {
    try {
      await actions.setProtected(memory.id, !isProtected);
      replace({ ...memory, protected: !isProtected });
      toast.success(isProtected ? 'It can be cleaned up automatically again.' : 'Kept. Only you can delete it.');
    } catch {
      toast.error('Couldn’t change this memory. Try again.');
    }
  };
  const previous = memory.previous_content;
  return [
    { label: isProtected ? 'Allow automatic clean-up' : 'Keep from automatic clean-up', icon: isProtected ? UNLOCK_ICON : LOCK_ICON, onSelect: () => void toggle() },
    ...(previous
      ? [{ label: 'Show previous version', icon: HISTORY_ICON, onSelect: () => showPrevious(memory, previous, actions, replace) }]
      : []),
  ];
}

/** `authors`: memory id to its author's name, in a shared project. */
export function createMemorySection(
  view: SectionView,
  data: { items: Memory[]; deleted: Memory[]; authors?: ReadonlyMap<string, string> | undefined },
  actions: MemoryActions
): HTMLElement {
  const kind: KnowledgeKind<Memory> = {
    noun: 'Memory',
    className: 'memory-section',
    name: (memory) => memory.content,
    statement: (memory) => createElement('p', { class: 'knowledge-statement' }, [memory.content]),
    meta: (memory) => {
      const category = memory.category ? CATEGORIES[memory.category] : undefined;
      const author = data.authors?.get(memory.id);
      return [
        category,
        formatAgo(memory.updated_at),
        author && `By ${author}`,
        memory.valid_until && `Until ${formatCalendarDay(memory.valid_until)}`,
        memory.protected && createElement('span', { class: 'knowledge-protected' }, [createIconElement('knowledge-meta-icon', LOCK_ICON), 'Protected']),
      ];
    },
    menu: (memory, replace) => menu(memory, actions, replace),
    remove: actions.remove,
    restore: actions.restore,
  };
  return createKnowledgeSection(view, kind, data);
}
