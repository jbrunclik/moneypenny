/**
 * "Knowledge" on the project page: the instructions (read, then
 * Edit), the memory list (five, then Show all), documents, limits shown only
 * near the cap, and who added what in a shared project. (The rows' own menu,
 * delete and restore: library-page.test.ts.)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Project, ProjectDetail } from '@/types/api';

type ProjectMemory = ProjectDetail['memories'][number];
type ProjectDocument = ProjectDetail['documents'][number];

const sheet = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/components/ActionSheet', () => ({ showActionSheet: sheet.show }));
vi.mock('@/components/Toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { limitLabel, renderProjectKnowledge } from '@/components/project-knowledge';
import type { ProjectPageActions } from '@/components/ProjectPage';

function project(extra: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'GT Grade Indoor',
    owner_id: 'user-1',
    is_owner: true,
    shared: false,
    member_names: ['Jiří'],
    member_ids: ['user-1'],
    chat_count: 0,
    unread_count: 0,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    ...extra,
  };
}

function memory(id: string, extra: Partial<ProjectMemory> = {}): ProjectMemory {
  return {
    id,
    content: `Memory ${id}`,
    category: 'fact',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    author_name: null,
    ...extra,
  } as ProjectMemory;
}

function doc(id: string, extra: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    id,
    title: `Doc ${id}`,
    filename: `${id}.pdf`,
    mime_type: 'application/pdf',
    size_bytes: 1000,
    created_at: '2026-11-01T00:00:00Z',
    author_name: null,
    ...extra,
  } as ProjectDocument;
}

function detail(extra: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    project: project(),
    instructions: 'Metric units.',
    memories: [],
    documents: [],
    deleted_memories: [],
    deleted_documents: [],
    instructions_limit: 4000,
    memory_limit: 60,
    documents_limit: 20,
    ...extra,
  };
}

function callbacks(): ProjectPageActions {
  return {
    onLoadMoreChats: vi.fn(),
    onSaveInstructions: vi.fn(() => Promise.resolve()),
    memory: { remove: vi.fn(() => Promise.resolve()), restore: vi.fn(() => Promise.resolve()), setProtected: vi.fn(), restorePrevious: vi.fn() },
    document: { remove: vi.fn(() => Promise.resolve()), restore: vi.fn(() => Promise.resolve()), download: vi.fn() },
  };
}

function deleteFirst(root: HTMLElement, section: string): void {
  root.querySelector<HTMLButtonElement>(`${section} .knowledge-more`)?.click();
  const [, actions] = sheet.show.mock.calls.at(-1) as [string, { label: string; onSelect: () => void }[]];
  actions.find((a) => a.label === 'Delete')?.onSelect();
}

function mount(d: ProjectDetail, cb = callbacks()): HTMLElement {
  const card = renderProjectKnowledge(d, cb);
  document.body.replaceChildren(card);
  return card;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function button(root: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
}

describe('limitLabel', () => {
  it('stays quiet until past 80% of the limit', () => {
    expect(limitLabel(48, 60)).toBe('');
    expect(limitLabel(49, 60)).toBe('49 of 60');
  });
});

describe('project knowledge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
  });

  it('instructions read-only, Edit opens the editor, Cancel keeps the text', () => {
    const card = mount(detail());
    expect(card.querySelector('.project-instructions-text')?.textContent).toBe('Metric units.');
    expect(card.querySelector('.project-instructions-input')).toBeNull();

    button(card, 'Edit')?.click();
    const input = card.querySelector<HTMLTextAreaElement>('.project-instructions-input');
    expect(input?.value).toBe('Metric units.');
    expect(button(card, 'Save')).toBeDefined();
    (input as HTMLTextAreaElement).value = 'Changed';
    button(card, 'Cancel')?.click();

    expect(card.querySelector('.project-instructions-input')).toBeNull();
    expect(card.querySelector('.project-instructions-text')?.textContent).toBe('Metric units.');
  });

  it('Save sends the text and shows it read-only', async () => {
    const cb = callbacks();
    const card = mount(detail(), cb);
    button(card, 'Edit')?.click();
    const input = card.querySelector<HTMLTextAreaElement>('.project-instructions-input') as HTMLTextAreaElement;
    input.value = 'Metric units. Czech shops.';
    button(card, 'Save')?.click();
    await flush();

    expect(cb.onSaveInstructions).toHaveBeenCalledWith('Metric units. Czech shops.');
    expect(card.querySelector('.project-instructions-text')?.textContent).toBe('Metric units. Czech shops.');
  });

  it('a failed save keeps the editor open with the text', async () => {
    const cb = callbacks();
    (cb.onSaveInstructions as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
    const card = mount(detail(), cb);
    button(card, 'Edit')?.click();
    const input = card.querySelector<HTMLTextAreaElement>('.project-instructions-input') as HTMLTextAreaElement;
    input.value = 'New rules';
    button(card, 'Save')?.click();
    await flush();

    expect(card.querySelector<HTMLTextAreaElement>('.project-instructions-input')?.value).toBe('New rules');
  });

  it('Show all appears when the clamped text overflows, whatever its length', async () => {
    const heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(88);
    const card = mount(detail({ instructions: 'x'.repeat(200) }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(button(card, 'Show all')?.hidden).toBe(false);
    button(card, 'Show all')?.click();
    expect(card.querySelector('.project-instructions-text')?.classList.contains('is-clamped')).toBe(false);
    heights.mockRestore();
    vi.restoreAllMocks();
  });

  it('no Show all when the text fits', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
    const card = mount(detail({ instructions: 'x'.repeat(400) }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(button(card, 'Show all')?.hidden ?? true).toBe(true);
    vi.restoreAllMocks();
  });

  it('the counter shows only near the limit while editing', () => {
    const card = mount(detail({ instructions: 'x'.repeat(50), instructions_limit: 100 }));
    button(card, 'Edit')?.click();
    const input = card.querySelector<HTMLTextAreaElement>('.project-instructions-input') as HTMLTextAreaElement;
    const count = (): string => card.querySelector('.project-instructions-count')?.textContent ?? '';
    expect(count()).toBe('');
    input.value = 'x'.repeat(81);
    input.dispatchEvent(new Event('input'));
    expect(count()).toBe('81 of 100');
  });

  it('no instructions shows Add, which opens the editor empty', () => {
    const card = mount(detail({ instructions: '' }));
    expect(card.querySelector('.project-instructions .knowledge-empty')?.textContent).toContain('Set a budget');
    button(card, 'Add')?.click();
    expect(card.querySelector<HTMLTextAreaElement>('.project-instructions-input')?.value).toBe('');
  });

  it('memory shows five, then Show all', () => {
    const memories = Array.from({ length: 7 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    const visible = (): number => card.querySelectorAll('.memory-section .knowledge-row:not(.knowledge-row--deleted)').length;
    expect(visible()).toBe(5);
    button(card, 'Show all 7')?.click();
    expect(visible()).toBe(7);
    expect(button(card, 'Show all 7')).toBeUndefined();
  });

  it('five or fewer memories need no Show all', () => {
    const card = mount(detail({ memories: [memory('a'), memory('b')] }));
    expect([...card.querySelectorAll('button')].some((b) => /^Show all \d/.test(b.textContent ?? ''))).toBe(false);
  });

  it('a shared project names who added a memory or a document; your own project does not', () => {
    const items = { memories: [memory('a', { author_name: 'Jana' })], documents: [doc('d', { author_name: 'Jiří' })] };
    const shared = mount(detail({ ...items, project: project({ shared: true }) }));
    expect([...shared.querySelectorAll('.knowledge-meta')].map((m) => m.textContent)).toEqual([
      expect.stringContaining('By Jana'),
      expect.stringContaining('By Jiří'),
    ]);
    expect(mount(detail(items)).textContent).not.toContain('By ');
  });

  it('section headers show the count, and the limit only near it', () => {
    const near = Array.from({ length: 50 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories: near, documents: [doc('d1')] }));
    expect(card.querySelector('#project-memories .page-section-note')?.textContent).toBe('50 of 60');
    expect(card.querySelector('#project-documents .page-section-note')?.textContent).toBe('1');
  });

  it('the memory count follows a delete', async () => {
    const card = mount(detail({ memories: [memory('a'), memory('b')] }));
    deleteFirst(card, '#project-memories');
    await vi.waitFor(() => expect(card.querySelector('#project-memories .page-section-note')?.textContent).toBe('1'));
  });

  it('the documents count follows a delete', async () => {
    const card = mount(detail({ documents: [doc('d1'), doc('d2')] }));
    expect(card.querySelector('#project-documents .page-section-note')?.textContent).toBe('2');
    deleteFirst(card, '#project-documents');
    await vi.waitFor(() => expect(card.querySelector('#project-documents .page-section-note')?.textContent).toBe('1'));
  });

  it('Show all follows a delete: still five shown, the label counts what is left', async () => {
    const memories = Array.from({ length: 7 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    deleteFirst(card, '#project-memories');
    const visible = (): number => card.querySelectorAll('.memory-section .knowledge-row:not(.knowledge-row--deleted)').length;
    await vi.waitFor(() => expect(button(card, 'Show all 6')).toBeDefined());
    expect(visible()).toBe(5);
  });

  it('Show all goes away once a delete leaves five', async () => {
    const memories = Array.from({ length: 6 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    deleteFirst(card, '#project-memories');
    await vi.waitFor(() => expect(card.querySelector('#project-memories .page-section-note')?.textContent).toBe('5'));
    expect([...card.querySelectorAll('button')].some((b) => /^Show all \d/.test(b.textContent ?? ''))).toBe(false);
  });

  it('recently deleted is folded under its own list', () => {
    const card = mount(detail({ deleted_memories: [memory('x', { deleted_at: '2026-12-01T00:00:00Z' })] }));
    const details = card.querySelector<HTMLDetailsElement>('#project-memories .knowledge-deleted');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('Memory x');
    expect(card.querySelector('#project-documents .knowledge-deleted')).toBeNull();
  });

  it('an empty project shows one-line empties', () => {
    const card = mount(detail({ instructions: '' }));
    expect(card.textContent).toContain('Set a budget, preferences or other guidance');
    expect(card.textContent).toContain('What Moneypenny learns in these chats is kept here');
    expect(card.textContent).toContain('Ask Moneypenny to keep a document you share in a chat here.');
  });
});
