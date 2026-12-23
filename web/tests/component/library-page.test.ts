/**
 * The Library (LibraryPage.ts and its sections): rows show their text as
 * text, delete offers Undo and folds the row under Recently deleted, a
 * memory's menu protects it and restores its previous text, a document opens
 * its details, app data loads when its group opens, and a part that failed to
 * load says so with a retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SheetAction } from '@/components/ActionSheet';
import type { Memory, Note, SavedDocument } from '@/types/api';

const sheet = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/components/ActionSheet', () => ({ showActionSheet: sheet.show }));
vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn(() => Promise.resolve(true)) }));
vi.mock('@/components/Toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { ApiError } from '@/api/http';
import { showConfirm } from '@/components/Modal';
import { createLibraryPage, createLibraryTabs, type LibraryActions, type LibraryData } from '@/components/LibraryPage';
import { toast } from '@/components/Toast';

const NOW = '2026-12-16T12:00:00Z';

function memory(id: string, extra: Partial<Memory> = {}): Memory {
  return { id, content: `<b>${id}</b>`, category: null, created_at: NOW, updated_at: NOW, ...extra } as Memory;
}

function doc(id: string, extra: Partial<SavedDocument> = {}): SavedDocument {
  return {
    id,
    title: `<b>${id}</b>`,
    summary: 'Equity value per exit valuation',
    use_for: 'Exit scenarios',
    filename: 'waterfall.pdf',
    mime_type: 'application/pdf',
    size_bytes: 1_250_000,
    created_at: NOW,
    valid_until: null,
    deleted_at: null,
    last_opened_at: null,
    source_conversation_id: null,
    ...extra,
  };
}

function note(id: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    title: `<b>${id}</b>`,
    body: '## Open\nA <img src=x onerror=alert(1)> sharpener',
    previous_body: null,
    decisions: [{ id: 'd1', decided_on: '2026-12-01', text: 'Buy in summer', why: 'Cash flow', revisit: '' }],
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
    ...extra,
  };
}

function data(extra: Partial<LibraryData> = {}): LibraryData {
  return {
    memories: { items: [], deleted: [], limit: 200 },
    notes: { notes: [], deleted: [], limit: 300 },
    documents: { documents: [], deleted: [], limit: 50, bytes_used: 0, bytes_limit: 200 },
    deletedProjects: [],
    appData: { namespaces: [] },
    ...extra,
  };
}

function actions() {
  return {
    memory: {
      remove: vi.fn(() => Promise.resolve()),
      restore: vi.fn(() => Promise.resolve()),
      setProtected: vi.fn(() => Promise.resolve()),
      restorePrevious: vi.fn((id: string) => Promise.resolve(memory(id, { content: 'Has a dog named Max', previous_content: 'Has a dog' }))),
    },
    note: {
      remove: vi.fn(() => Promise.resolve()),
      restore: vi.fn(() => Promise.resolve()),
      save: vi.fn((id: string, change: { title: string; body: string }) => Promise.resolve(note(id, change))),
      removeDecision: vi.fn(() => Promise.resolve()),
    },
    document: { remove: vi.fn(() => Promise.resolve()), restore: vi.fn(() => Promise.resolve()), download: vi.fn() },
    appData: {
      load: vi.fn(() =>
        Promise.resolve({
          namespace: 'ns',
          keys: [
            { key: 'k', value: '{"name":"Eva 2","age":7,"ok":true}' },
            { key: 'raw', value: 'not <json>' },
          ],
        })
      ),
      deleteKey: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
    },
    restoreProject: vi.fn(() => Promise.resolve()),
    onRetry: vi.fn(),
  } satisfies LibraryActions;
}

function mount(d: LibraryData, a = actions()): HTMLElement {
  const page = createLibraryPage(d, a);
  document.body.replaceChildren(page);
  return page;
}

function menuOf(row: Element | null | undefined, selector = '.knowledge-more'): (label: string) => void {
  row?.querySelector<HTMLButtonElement>(selector)?.click();
  const [, offered] = sheet.show.mock.calls.at(-1) as [string, SheetAction[]];
  return (label) => {
    const action = offered.find((a) => a.label === label);
    if (!action) throw new Error(`no ${label} in ${offered.map((a) => a.label).join(', ')}`);
    action.onSelect();
  };
}

const rows = (root: ParentNode, section: string): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(`${section} .knowledge-row:not(.knowledge-row--deleted)`),
];
const deleted = (root: ParentNode, section: string): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(`${section} .knowledge-row--deleted`),
];
const text = (root: ParentNode | undefined, selector: string): string | undefined =>
  root?.querySelector(selector)?.textContent ?? undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('memories', () => {
  it('a row shows the text as text, its kind, age, last day and protection', () => {
    const page = mount(
      data({
        memories: {
          items: [memory('m1', { category: 'fact', valid_until: '2027-01-31', protected: true, updated_at: '2026-12-13T12:00:00Z' })],
          deleted: [],
          limit: 200,
        },
      })
    );
    const [row] = rows(page, '.memory-section');
    expect(text(row, '.knowledge-statement')).toBe('<b>m1</b>');
    expect(row?.querySelector('b')).toBeNull();
    expect([...(row?.querySelectorAll('.knowledge-meta > span') ?? [])].map((s) => s.textContent?.trim())).toEqual([
      'Fact',
      '3 days ago',
      'Until 31 January 2027',
      'Protected',
    ]);
    expect(text(page, '.memory-section .page-section-note')).toBe('1 of 200');
  });

  it('an empty list says where memories come from', () => {
    expect(text(mount(data()), '.memory-section .knowledge-empty')).toBe('What matters from your chats is remembered here.');
  });

  it('keeping it from clean-up marks the row, allowing it again takes that back', async () => {
    const a = actions();
    const page = mount(data({ memories: { items: [memory('m1')], deleted: [], limit: 200 } }), a);
    menuOf(rows(page, '.memory-section')[0])('Keep from auto-deletion');
    await vi.waitFor(() => expect(page.querySelector('.knowledge-protected')).not.toBeNull());
    expect(a.memory.setProtected).toHaveBeenCalledWith('m1', true);

    menuOf(rows(page, '.memory-section')[0])('Allow auto-deletion');
    await vi.waitFor(() => expect(page.querySelector('.knowledge-protected')).toBeNull());
    expect(a.memory.setProtected).toHaveBeenLastCalledWith('m1', false);
  });

  it('shows the text before the last change and restores it', async () => {
    const a = actions();
    const item = memory('m1', { content: 'Has a dog', previous_content: 'Has a dog named Max' });
    const page = mount(data({ memories: { items: [item], deleted: [], limit: 200 } }), a);
    menuOf(rows(page, '.memory-section')[0])('Show previous version');
    const dialog = document.getElementById('memory-previous') as HTMLElement;
    expect(text(dialog, '.knowledge-previous')).toBe('Has a dog named Max');
    dialog.querySelector<HTMLButtonElement>('.btn-primary')?.click();
    await vi.waitFor(() => expect(text(rows(page, '.memory-section')[0], '.knowledge-statement')).toBe('Has a dog named Max'));
    expect(document.getElementById('memory-previous')).toBeNull();
  });

  it('a memory that never changed offers no previous version', () => {
    const page = mount(data({ memories: { items: [memory('m1')], deleted: [], limit: 200 } }));
    expect(() => menuOf(rows(page, '.memory-section')[0])('Show previous version')).toThrow();
  });

  it('Delete folds the row under Recently deleted at once, and Undo brings it back', async () => {
    const a = actions();
    const page = mount(data({ memories: { items: [memory('m1'), memory('m2')], deleted: [], limit: 200 } }), a);
    menuOf(rows(page, '.memory-section')[0])('Delete');
    await vi.waitFor(() => expect(rows(page, '.memory-section')).toHaveLength(1));
    expect(a.memory.remove).toHaveBeenCalledWith('m1');
    expect(text(deleted(page, '.memory-section')[0], '.knowledge-meta')).toBe('Deleted just now');
    expect(text(page, '.memory-section .disclosure-detail')).toBe('1');

    const [message, options] = vi.mocked(toast.success).mock.calls.at(-1) ?? [];
    expect(message).toBe('Memory moved to Recently deleted.');
    options?.action?.onClick();
    await vi.waitFor(() => expect(rows(page, '.memory-section')).toHaveLength(2));
    expect(a.memory.restore).toHaveBeenCalledWith('m1');
    expect(deleted(page, '.memory-section')).toHaveLength(0);
  });

  it('a failed delete keeps the row and says so', async () => {
    const a = actions();
    a.memory.remove.mockRejectedValue(new Error('offline'));
    const page = mount(data({ memories: { items: [memory('m1')], deleted: [], limit: 200 } }), a);
    menuOf(rows(page, '.memory-section')[0])('Delete');
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Couldn’t delete this memory. Try again.'));
    expect(rows(page, '.memory-section')).toHaveLength(1);
  });

  it('a restore refused because the list is full shows why', async () => {
    const a = actions();
    a.memory.restore.mockRejectedValue(new ApiError('Delete a memory first.', 409));
    const page = mount(data({ memories: { items: [], deleted: [memory('d1', { deleted_at: NOW })], limit: 200 } }), a);
    deleted(page, '.memory-section')[0]?.querySelector('button')?.click();
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Delete a memory first.'));
    expect(deleted(page, '.memory-section')).toHaveLength(1);
  });
});

describe('documents', () => {
  const docs = (documents: SavedDocument[], gone: SavedDocument[] = []): Partial<LibraryData> => ({
    documents: { documents, deleted: gone, limit: 50, bytes_used: 0, bytes_limit: 200 },
  });

  it('a row shows its title as text, until when it is kept and its size', () => {
    const page = mount(data(docs([doc('d1', { valid_until: '2099-06-30' }), doc('d2', { valid_until: '2020-01-01' }), doc('d3')])));
    expect(rows(page, '.document-section').map((row) => text(row, '.knowledge-meta'))).toEqual([
      expect.stringMatching(/^Keep until 30 June 2099/),
      expect.stringMatching(/^Expired 1 January 2020/),
      expect.stringMatching(/^Saved just now/),
    ]);
    expect(text(page, '.document-section .knowledge-statement')).toBe('<b>d1</b>');
    expect(text(page, '.document-section .page-section-note')).toBe('3 of 50');
  });

  it('the title opens what it holds and what it is used for', () => {
    const a = actions();
    const page = mount(data(docs([doc('d1')])), a);
    page.querySelector<HTMLButtonElement>('.knowledge-open')?.click();
    const details = document.getElementById('document-details') as HTMLElement;
    expect(details.textContent).toContain('Equity value per exit valuation');
    expect(details.textContent).toContain('Exit scenarios');
    [...details.querySelectorAll('button')].find((b) => b.textContent === 'Download')?.click();
    expect(a.document.download).toHaveBeenCalledWith('d1', 'waterfall.pdf');
  });

  it('Download is in the row', () => {
    const a = actions();
    mount(data(docs([doc('d1')])), a)
      .querySelector<HTMLButtonElement>('.knowledge-download')
      ?.click();
    expect(a.document.download).toHaveBeenCalledWith('d1', 'waterfall.pdf');
  });

  it('a restored document comes back without its passed last day', async () => {
    const page = mount(data(docs([], [doc('d2', { deleted_at: NOW, valid_until: '2020-01-01' })])));
    deleted(page, '.document-section')[0]?.querySelector('button')?.click();
    await vi.waitFor(() => expect(rows(page, '.document-section')).toHaveLength(1));
    expect(text(page, '.document-section .knowledge-meta')).toMatch(/^Saved /);
  });
});

describe('app data', () => {
  const open = async (page: HTMLElement): Promise<void> => {
    const details = page.querySelector<HTMLDetailsElement>('.app-data-group details') as HTMLDetailsElement;
    details.open = true;
    await vi.waitFor(() => expect(page.querySelectorAll('.app-data-entry')).toHaveLength(2));
  };
  const withGroup = data({ appData: { namespaces: [{ namespace: 'ns', key_count: 2 }] } });

  it('names what keeps the entries; an unknown namespace stays as it is', () => {
    const page = mount(data({ appData: { namespaces: ['agent:gone', 'ns', 'sports'].map((namespace) => ({ namespace, key_count: 1 })) } }));
    expect([...page.querySelectorAll('.app-data-name')].map((n) => n.textContent)).toEqual(['Agent', 'ns', 'Sports programs']);
  });

  it('opening a group loads its entries, JSON as named rows', async () => {
    const page = mount(withGroup);
    await open(page);
    const [json, raw] = [...page.querySelectorAll<HTMLElement>('.app-data-value')];
    expect([...(json?.querySelectorAll('dt, dd') ?? [])].map((el) => el.textContent)).toEqual(['Name', 'Eva 2', 'Age', '7', 'Ok', 'Yes']);
    expect(raw?.textContent).toBe('not <json>');
    expect(raw?.children).toHaveLength(0);
  });

  it('deleting an entry asks first, and the count follows', async () => {
    const a = actions();
    const page = mount(withGroup, a);
    await open(page);
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    page.querySelector<HTMLButtonElement>('.app-data-delete')?.click();
    await vi.waitFor(() => expect(showConfirm).toHaveBeenCalledTimes(1));
    expect(a.appData.deleteKey).not.toHaveBeenCalled();

    page.querySelector<HTMLButtonElement>('.app-data-delete')?.click();
    await vi.waitFor(() => expect(page.querySelectorAll('.app-data-entry')).toHaveLength(1));
    expect(a.appData.deleteKey).toHaveBeenCalledWith('ns', 'k');
    expect(text(page, '.app-data-group .disclosure-detail')).toBe('1 entry');
  });

  it('Delete all entries drops the group', async () => {
    const a = actions();
    const page = mount(withGroup, a);
    menuOf(page.querySelector('.app-data-group'), '.app-data-more')('Delete all entries');
    await vi.waitFor(() => expect(page.querySelector('.app-data-group')).toBeNull());
    expect(a.appData.clear).toHaveBeenCalledWith('ns');
    expect(text(page, '.app-data-section .knowledge-empty')).toBe('Agents and programs keep their notes here.');
  });

  it('entries that fail to load can be retried', async () => {
    const a = actions();
    a.appData.load.mockRejectedValueOnce(new Error('offline'));
    const page = mount(withGroup, a);
    const details = page.querySelector<HTMLDetailsElement>('.app-data-group details') as HTMLDetailsElement;
    details.open = true;
    await vi.waitFor(() => expect(details.textContent).toContain('Entries unavailable'));
    details.querySelector<HTMLButtonElement>('button')?.click();
    await vi.waitFor(() => expect(page.querySelectorAll('.app-data-entry')).toHaveLength(2));
  });
});

describe('the page', () => {
  it('a deleted project is restored from its own list', async () => {
    const a = actions();
    const page = mount(data({ deletedProjects: [{ id: 'p1', name: 'Old client', deleted_at: NOW } as never] }), a);
    expect(page.textContent).toContain('Recently deleted projects');
    [...page.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Restore Old client')?.click();
    await vi.waitFor(() => expect(page.textContent).not.toContain('Old client'));
    expect(a.restoreProject).toHaveBeenCalledWith('p1');
  });

  it('a part that failed to load says so and offers a retry; the rest shows', () => {
    const a = actions();
    const page = mount(data({ memories: null, appData: null }), a);
    expect(page.textContent).toContain('Memories unavailable');
    expect(page.textContent).toContain('App data unavailable');
    expect(page.querySelector('.document-section')).not.toBeNull();
    page.querySelector<HTMLButtonElement>('#library-memories button')?.click();
    expect(a.onRetry).toHaveBeenCalledTimes(1);
  });

  it('the tabs name the sections that are on the page, in its order', () => {
    const page = mount(data());
    const tabs = [...createLibraryTabs().querySelectorAll<HTMLElement>('.chat-header-tab')];
    expect(tabs.map((t) => t.textContent)).toEqual(['Memories', 'Notes', 'Documents', 'App data']);
    for (const tab of tabs) expect(page.querySelector(`#${tab.dataset.section}`)).not.toBeNull();
  });
});
