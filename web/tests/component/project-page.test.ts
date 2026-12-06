/**
 * The project page's hero: the glyph, the name, who has access, how many
 * chats and when the last one moved; Share for the owner and a ⋯ menu.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Conversation, Project, ProjectDetail } from '@/types/api';

const sheet = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/components/ActionSheet', () => ({ showActionSheet: sheet.show }));
vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn() }));
vi.mock('@/components/Sidebar', () => ({
  projectConversationRows: (convs: Array<{ id: string }>) =>
    convs.map((c) => {
      const row = document.createElement('div');
      row.dataset.convId = c.id;
      return row;
    }),
}));

import { useStore } from '@/state/store';
import { renderProjectHero, heroMetaText, projectChatTotal } from '@/components/project-hero';
import { renderProjectPage, type ProjectPageCallbacks } from '@/components/ProjectPage';
import type { SheetAction } from '@/components/ActionSheet';

const NOW = new Date('2026-12-06T12:00:00Z');

function project(extra: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'GT Grade Indoor',
    owner_id: 'user-1',
    is_owner: true,
    shared: false,
    member_names: ['Jiří Brunclík'],
    member_ids: ['user-1'],
    chat_count: 0,
    unread_count: 0,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    deleted_at: null,
    ...extra,
  };
}

function detail(p: Project): ProjectDetail {
  return {
    project: p,
    instructions: '',
    memories: [],
    documents: [],
    deleted_memories: [],
    deleted_documents: [],
    instructions_limit: 4000,
    memory_limit: 60,
    documents_limit: 20,
  };
}

function chat(id: string, updated: string): Conversation {
  return { id, title: id, model: 'm', created_at: updated, updated_at: updated };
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
    onOpenDocument: vi.fn(),
  } as unknown as ProjectPageCallbacks;
}

function sheetActions(): SheetAction[] {
  const [, actions] = sheet.show.mock.calls.at(-1) as [string, SheetAction[]];
  return actions;
}

describe('the project hero', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({ user: { id: 'user-1', name: 'Jiří Brunclík' } as never });
  });

  it('the hero shows glyph, name, avatars and meta', () => {
    const hero = renderProjectHero(
      detail(project()),
      [chat('a', '2026-12-06T10:00:00Z'), chat('b', '2026-11-20T10:00:00Z')],
      callbacks(),
      { now: NOW }
    );
    expect(hero.querySelector('.project-glyph--lg')).not.toBeNull();
    expect(hero.querySelector('.project-name')?.textContent).toBe('GT Grade Indoor');
    const meta = hero.querySelector('.project-hero-meta')?.textContent ?? '';
    expect(meta).toContain('Only you');
    expect(meta).toContain('2 chats');
    expect(meta).toContain('last chat 2h ago');
    expect([...hero.querySelectorAll('.project-avatar')].map((a) => a.textContent)).toEqual(['JB']);
  });

  it('meta says 1 chat, and leaves out the last chat with none', () => {
    expect(heroMetaText([chat('a', '2026-12-06T11:59:50Z')], { now: NOW })).toEqual(['1 chat', 'last chat just now']);
    expect(heroMetaText([], { now: NOW })).toEqual([]);
  });

  it("counts every chat, not only the loaded page: the server's total when more can load", () => {
    const loaded = [chat('a', '2026-12-06T10:00:00Z'), chat('b', '2026-12-05T10:00:00Z')];
    expect(projectChatTotal(project({ chat_count: 30 }), { conversations: loaded, hasMore: true })).toBe(30);
    expect(projectChatTotal(project({ chat_count: 30 }), { conversations: loaded, hasMore: false })).toBe(2);
    expect(projectChatTotal(project({ chat_count: 1 }), { conversations: loaded, hasMore: true })).toBe(2);
    expect(heroMetaText(loaded, { now: NOW, total: 30 })[0]).toBe('30 chats');
  });

  it('avatars list every member, four at most and then +N', () => {
    const names = ['Jiří B', 'Jana B', 'Viki B', 'Ota B', 'Eva B'];
    const p = project({ shared: true, member_names: names, member_ids: names.map((_, i) => `u${i}`) });
    const hero = renderProjectHero(detail(p), [], callbacks(), { now: NOW });
    expect([...hero.querySelectorAll('.project-avatar')].map((a) => a.textContent)).toEqual(['JB', 'JB', 'VB', 'OB', '+1']);
  });

  it("the owner's members line and Share open the share sheet", () => {
    const cb = callbacks();
    const hero = renderProjectHero(detail(project()), [], cb, { now: NOW });
    hero.querySelector<HTMLButtonElement>('.project-members-btn')?.click();
    hero.querySelector<HTMLButtonElement>('.project-share')?.click();
    expect(cb.onShare).toHaveBeenCalledTimes(2);
  });

  it('the owner gets Rename and Delete in the ⋯ menu', () => {
    const cb = callbacks();
    const hero = renderProjectHero(detail(project()), [], cb, { now: NOW });
    const more = hero.querySelector<HTMLButtonElement>('.project-more');
    expect(more?.getAttribute('aria-label')).toBe('More actions');
    more?.click();
    expect(sheetActions().map((a) => [a.label, Boolean(a.danger)])).toEqual([
      ['Rename', false],
      ['Delete', true],
    ]);
    sheetActions()[1]?.onSelect();
    expect(cb.onDelete).toHaveBeenCalled();
  });

  it('the ⋯ menu is titled with the current name after a rename', () => {
    const hero = renderProjectHero(detail(project()), [], callbacks(), { now: NOW });
    useStore.setState({ projects: [project({ name: 'Indoor rig' })] });
    hero.querySelector<HTMLButtonElement>('.project-more')?.click();
    expect(sheet.show.mock.calls.at(-1)?.[0]).toBe('Indoor rig');
  });

  it('a member gets Leave in the menu and no Share', () => {
    const cb = callbacks();
    const hero = renderProjectHero(detail(project({ is_owner: false })), [], cb, { now: NOW });
    expect(hero.querySelector('.project-share')).toBeNull();
    expect(hero.querySelector('.project-members-btn')).toBeNull();
    hero.querySelector<HTMLButtonElement>('.project-more')?.click();
    expect(sheetActions().map((a) => a.label)).toEqual(['Leave']);
    sheetActions()[0]?.onSelect();
    expect(cb.onLeave).toHaveBeenCalled();
  });
});

describe('the project page layout', () => {
  beforeEach(() => {
    useStore.setState({ user: { id: 'user-1', name: 'Jiří Brunclík' } as never });
  });

  it('chats come before knowledge in the DOM, both in the layout under the hero', () => {
    const page = renderProjectPage(detail(project()), { conversations: [chat('a', '2026-12-06T10:00:00Z')], hasMore: false }, callbacks());
    const layout = page.querySelector('.project-layout');
    expect(page.firstElementChild?.classList.contains('project-hero')).toBe(true);
    expect([...(layout?.children ?? [])].map((c) => c.classList[c.classList.length - 1])).toEqual([
      'project-chats',
      'project-knowledge',
    ]);
  });

  it('no chats shows the compact empty state', () => {
    const page = renderProjectPage(detail(project()), { conversations: [], hasMore: false }, callbacks());
    expect(page.querySelector('.project-chats .empty-state__title')?.textContent).toBe('No chats yet');
    expect(page.querySelector('.project-chats .empty-state__hint')?.textContent).toBe('Start one below.');
  });
});

describe('the chat counts with more chats to load', () => {
  beforeEach(() => {
    useStore.setState({ user: { id: 'user-1', name: 'Jiří Brunclík' } as never });
  });

  it("the hero and Your chats show the server's total", () => {
    const page = renderProjectPage(
      detail(project({ chat_count: 30 })),
      { conversations: [chat('a', '2026-12-06T10:00:00Z')], hasMore: true },
      callbacks()
    );
    expect(page.querySelector('.project-hero-meta')?.textContent).toContain('30 chats');
    expect(page.querySelector('.project-chats .kv-store-section-count')?.textContent).toBe('30');
  });
});
