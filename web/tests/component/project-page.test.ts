/**
 * The project page: the bar (name, who has access, how many chats, Share and
 * the More menu), the user's chats beside what Moneypenny knows, the note in a
 * shared project, and the Chats | Knowledge switch on phones.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Conversation, Project, ProjectDetail } from '@/types/api';

const sheet = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/components/ActionSheet', () => ({ showActionSheet: sheet.show }));
vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn() }));
vi.mock('@/components/SidebarRows', () => ({
  projectConversationRows: (convs: Array<{ id: string }>) =>
    convs.map((c) => {
      const row = document.createElement('div');
      row.dataset.convId = c.id;
      return row;
    }),
}));

import { useStore } from '@/state/store';
import { membersText } from '@/components/project-glyph';
import { projectChatTotal, projectMeta, renderProjectPage, type ProjectChats, type ProjectPageActions } from '@/components/ProjectPage';
import { renderProjectHeader, updateProjectChatCount, type ProjectHeaderActions } from '@/core/project-header';
import type { SheetAction } from '@/components/ActionSheet';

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

function pageActions(): ProjectPageActions {
  return { memory: {}, document: {}, onLoadMoreChats: vi.fn(), onSaveInstructions: vi.fn(() => Promise.resolve()) } as unknown as ProjectPageActions;
}

function headerActions(): ProjectHeaderActions {
  return { onRename: vi.fn(), onShare: vi.fn(), onDelete: vi.fn(), onLeave: vi.fn() };
}

function sheetActions(): SheetAction[] {
  const [, actions] = sheet.show.mock.calls.at(-1) as [string, SheetAction[]];
  return actions;
}

const loaded = (...ids: string[]): ProjectChats => ({ conversations: ids.map((id) => chat(id, '2026-12-06T10:00:00Z')), hasMore: false });

let bar: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<header id="chat-header"><div class="chat-header-content"></div></header><div id="messages"></div>';
  bar = document.getElementById('chat-header') as HTMLElement;
  useStore.setState({ user: { id: 'user-1', name: 'Jiří Brunclík' } as never, projects: [] });
});

describe("the project's bar", () => {
  it('shows the name, who has access and how many chats', () => {
    renderProjectHeader(project(), 2, headerActions());
    expect(bar.querySelector('.chat-header-title')?.textContent).toBe('GT Grade Indoor');
    expect(bar.querySelector('.project-meta-members')?.textContent).toBe('Only you');
    expect(bar.querySelector('.project-meta-chats')?.textContent).toBe('2 chats');
  });

  it('the chat count follows, with 1 chat in the singular', () => {
    renderProjectHeader(project(), 2, headerActions());
    updateProjectChatCount(project(), 1);
    expect(bar.querySelector('.project-meta-chats')?.textContent).toBe('1 chat');
  });

  it("counts every chat, not only the loaded page: the server's total when more can load", () => {
    const two = loaded('a', 'b');
    expect(projectChatTotal(project({ chat_count: 30 }), { ...two, hasMore: true })).toBe(30);
    expect(projectChatTotal(project({ chat_count: 30 }), two)).toBe(2);
    expect(projectChatTotal(project({ chat_count: 1 }), { ...two, hasMore: true })).toBe(2);
  });

  it('a shared project names the other members', () => {
    const p = project({ shared: true, member_names: ['Jiří', 'Jana', 'Viktor'], member_ids: ['user-1', 'user-2', 'user-3'] });
    expect(projectMeta(p, membersText(p, 'user-1'), 0).textContent).toContain('Shared with Jana, Viktor');
  });

  it('the owner gets Share in the bar, Rename and Delete in the menu; phones have Share there too', () => {
    const actions = headerActions();
    renderProjectHeader(project(), 0, actions);
    bar.querySelector<HTMLButtonElement>('.project-share')?.click();
    expect(actions.onShare).toHaveBeenCalledTimes(1);

    bar.querySelector<HTMLButtonElement>('.chat-header-more')?.click();
    expect(sheetActions().map((a) => [a.label, Boolean(a.danger)])).toEqual([
      ['Rename', false],
      ['Delete project', true],
    ]);
    sheetActions()[1]?.onSelect();
    expect(actions.onDelete).toHaveBeenCalled();

    vi.stubGlobal('innerWidth', 390);
    bar.querySelector<HTMLButtonElement>('.chat-header-more')?.click();
    expect(sheetActions()[0]?.label).toBe('Share');
    vi.unstubAllGlobals();
  });

  it('the menu is titled with the current name after a rename', () => {
    renderProjectHeader(project(), 0, headerActions());
    useStore.setState({ projects: [project({ name: 'Indoor rig' })] });
    bar.querySelector<HTMLButtonElement>('.chat-header-more')?.click();
    expect(sheet.show.mock.calls.at(-1)?.[0]).toBe('Indoor rig');
  });

  it('a member gets Leave in the menu and no Share', () => {
    const actions = headerActions();
    renderProjectHeader(project({ is_owner: false }), 0, actions);
    expect(bar.querySelector('.project-share')).toBeNull();
    bar.querySelector<HTMLButtonElement>('.chat-header-more')?.click();
    expect(sheetActions().map((a) => a.label)).toEqual(['Leave project']);
    sheetActions()[0]?.onSelect();
    expect(actions.onLeave).toHaveBeenCalled();
  });
});

describe('the project page', () => {
  const render = (p: Project, chats: ProjectChats, actions = pageActions()): HTMLElement => {
    const el = renderProjectPage(detail(p), chats, actions);
    document.getElementById('messages')?.replaceChildren(el);
    return el;
  };

  it('chats come before knowledge', () => {
    const el = render(project(), loaded('a'));
    expect([...(el.querySelector('.project-layout')?.children ?? [])].map((c) => c.className)).toEqual(['project-chats', 'project-knowledge']);
  });

  it('without chats, it says how to start one or bring one in', () => {
    const el = render(project(), loaded());
    expect(el.querySelector('.project-chats .page-section-title')?.textContent).toBe('Start your first chat');
    expect(el.querySelector('.project-chats')?.textContent).toContain('choose Move to project');
  });

  it('Show more loads the next page of chats', () => {
    const actions = pageActions();
    render(project(), { ...loaded('a'), hasMore: true }, actions).querySelector<HTMLButtonElement>('.project-more-chats')?.click();
    expect(actions.onLoadMoreChats).toHaveBeenCalled();
  });

  it('only a shared project says what the others see', () => {
    expect(render(project(), loaded()).querySelector('.project-scope')).toBeNull();
    expect(render(project({ shared: true }), loaded()).querySelector('.project-scope')?.textContent).toContain('Chats are not.');
  });

  it('the phone switch shows one part at a time and keeps the place in each', () => {
    const el = render(project(), loaded('a'));
    const scroller = document.getElementById('messages') as HTMLElement;
    const [chats, knowledge] = [...el.querySelectorAll<HTMLButtonElement>('.segment')];
    expect(el.dataset.view).toBe('chats');
    scroller.scrollTop = 80;
    knowledge?.click();
    expect([el.dataset.view, knowledge?.getAttribute('aria-pressed'), chats?.getAttribute('aria-pressed')]).toEqual(['knowledge', 'true', 'false']);
    expect(scroller.scrollTop).toBe(0);
    chats?.click();
    expect(scroller.scrollTop).toBe(80);
  });
});
