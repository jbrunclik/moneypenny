/**
 * "What Moneypenny knows" on the project page: the instructions (read, then
 * Edit), the memory list (five, then Show all), documents, limits shown only
 * near the cap, and one Recently deleted disclosure.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Project, ProjectDetail } from '@/types/api';

type ProjectMemory = ProjectDetail['memories'][number];
type ProjectDocument = ProjectDetail['documents'][number];

vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn(() => Promise.resolve(true)) }));

import { limitLabel, renderProjectKnowledge } from '@/components/project-knowledge';
import type { ProjectPageCallbacks } from '@/components/ProjectPage';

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

function callbacks(): ProjectPageCallbacks {
  return {
    onLoadMoreChats: vi.fn(),
    onSaveInstructions: vi.fn(() => Promise.resolve()),
    onRename: vi.fn(),
    onShare: vi.fn(),
    onDelete: vi.fn(),
    onLeave: vi.fn(),
    onDeleteMemory: vi.fn(() => Promise.resolve()),
    onSetMemoryProtected: vi.fn(() => Promise.resolve()),
    onRestoreMemory: vi.fn(() => Promise.resolve()),
    onRestorePreviousMemory: vi.fn(),
    onDeleteDocument: vi.fn(() => Promise.resolve()),
    onRestoreDocument: vi.fn(() => Promise.resolve()),
    onDownloadDocument: vi.fn(),
  } as unknown as ProjectPageCallbacks;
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

describe('what Moneypenny knows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
  });

  it('is one card under the eyebrow', () => {
    const card = mount(detail());
    expect(card.classList.contains('project-knowledge')).toBe(true);
    expect(card.querySelector('.project-knowledge-eyebrow')?.textContent).toBe('What Moneypenny knows');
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

  it('Show more appears when the clamped text overflows, whatever its length', async () => {
    const heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(88);
    const card = mount(detail({ instructions: 'x'.repeat(200) }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(button(card, 'Show more')?.hidden).toBe(false);
    button(card, 'Show more')?.click();
    expect(card.querySelector('.project-instructions-text')?.classList.contains('is-clamped')).toBe(false);
    heights.mockRestore();
    vi.restoreAllMocks();
  });

  it('no Show more when the text fits', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
    const card = mount(detail({ instructions: 'x'.repeat(400) }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(button(card, 'Show more')?.hidden ?? true).toBe(true);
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
    expect(card.querySelector('.project-instructions-empty')?.textContent).toBe('No instructions yet');
    button(card, 'Add')?.click();
    expect(card.querySelector<HTMLTextAreaElement>('.project-instructions-input')?.value).toBe('');
  });

  it('memory shows five, then Show all', () => {
    const memories = Array.from({ length: 7 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    const visible = (): number => [...card.querySelectorAll<HTMLElement>('.memory-item')].filter((m) => !m.hidden).length;
    expect(visible()).toBe(5);
    button(card, 'Show all 7')?.click();
    expect(visible()).toBe(7);
    expect(button(card, 'Show all 7')).toBeUndefined();
  });

  it('five or fewer memories need no Show all', () => {
    const card = mount(detail({ memories: [memory('a'), memory('b')] }));
    expect([...card.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Show all'))).toBe(false);
  });

  it('compact memory rows drop the type chip and age but keep Protected and Until', () => {
    const card = mount(
      detail({ memories: [memory('a', { protected: true }), memory('b', { valid_until: '2027-01-31' })] })
    );
    expect(card.querySelector('.memory-category')).toBeNull();
    expect(card.querySelector('.memory-time')).toBeNull();
    expect(card.querySelector('.memory-protected-badge')).not.toBeNull();
    expect(card.querySelector('.memory-until-badge')).not.toBeNull();
    expect(card.querySelector('.memory-protect')).not.toBeNull();
    expect(card.querySelector('.memory-delete')).not.toBeNull();
  });

  it('section headers show the count, and the limit only near it', () => {
    const near = Array.from({ length: 50 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories: near, documents: [doc('d1')] }));
    expect(card.querySelector('.project-memory .project-section-count')?.textContent).toBe('50 of 60');
    expect(card.querySelector('.kv-doc-section .project-section-count')?.textContent).toBe('1');
  });

  it('the memory count follows a delete', async () => {
    const card = mount(detail({ memories: [memory('a'), memory('b')] }));
    card.querySelector<HTMLButtonElement>('.memory-delete')?.click();
    await vi.waitFor(() => expect(card.querySelector('.project-memory .project-section-count')?.textContent).toBe('1'));
  });

  it('the documents count follows a delete', async () => {
    const card = mount(detail({ documents: [doc('d1'), doc('d2')] }));
    expect(card.querySelector('.kv-doc-section .project-section-count')?.textContent).toBe('2');
    card.querySelector<HTMLButtonElement>('.kv-doc-delete')?.click();
    await vi.waitFor(() => expect(card.querySelector('.kv-doc-section .project-section-count')?.textContent).toBe('1'));
  });

  it('Show all follows a delete: still five shown, the label counts what is left', async () => {
    const memories = Array.from({ length: 7 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    card.querySelector<HTMLButtonElement>('.memory-delete')?.click();
    const visible = (): number => [...card.querySelectorAll<HTMLElement>('.memory-item')].filter((m) => !m.hidden).length;
    await vi.waitFor(() => expect(button(card, 'Show all 6')).toBeDefined());
    expect(visible()).toBe(5);
  });

  it('Show all goes away once a delete leaves five', async () => {
    const memories = Array.from({ length: 6 }, (_, i) => memory(`m${i}`));
    const card = mount(detail({ memories }));
    card.querySelector<HTMLButtonElement>('.memory-delete')?.click();
    await vi.waitFor(() => expect(card.querySelectorAll('.memory-item')).toHaveLength(5));
    await vi.waitFor(() => expect([...card.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Show all'))).toBe(false));
    expect([...card.querySelectorAll<HTMLElement>('.memory-item')].every((m) => !m.hidden)).toBe(true);
  });

  it('recently deleted is one collapsed disclosure', async () => {
    const cb = callbacks();
    const card = mount(
      detail({
        deleted_memories: [memory('x', { deleted_at: '2026-12-01T00:00:00Z' }), memory('y', { deleted_at: '2026-12-01T00:00:00Z' })],
        deleted_documents: [doc('z', { deleted_at: '2026-12-01T00:00:00Z' })],
      }),
      cb
    );
    const details = card.querySelector<HTMLDetailsElement>('details.project-deleted');
    expect(details?.open).toBe(false);
    expect(details?.hidden).toBe(false);
    expect(details?.querySelector('summary')?.textContent).toBe('Recently deleted (3)');

    details?.querySelector<HTMLButtonElement>('.memory-restore')?.click();
    await flush();
    expect(cb.onRestoreMemory).toHaveBeenCalledWith('x');
    expect(details?.querySelector('summary')?.textContent).toBe('Recently deleted (2)');
  });

  it('no deleted items, no disclosure', () => {
    const card = mount(detail());
    expect(card.querySelector<HTMLDetailsElement>('details.project-deleted')?.hidden ?? true).toBe(true);
  });

  it('an empty project shows one-line empties', () => {
    const card = mount(detail({ instructions: '' }));
    expect(card.textContent).toContain('No instructions yet');
    expect(card.textContent).toContain("What the assistant learns in this project's chats is kept here");
    expect(card.textContent).toContain('Ask Moneypenny to keep a document you share in a chat.');
  });
});
