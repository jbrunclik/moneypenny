/**
 * Tests for the empty-conversation welcome message, and its project variant
 * (the new-chat screen inside a project names the project and what it knows).
 */
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import type { Conversation, Memory, Project, ProjectDetail, SavedDocument, User } from '@/types/api';

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/utils/logger', () => ({ createLogger: () => log }));
vi.mock('@/api/projects', () => ({ projects: { get: vi.fn() } }));

import { useStore } from '@/state/store';
import { projects } from '@/api/projects';
import { createWelcomeMessage, formatProjectStats } from '@/components/WelcomeMessage';

function heading(): string {
  return createWelcomeMessage().querySelector('h2')?.textContent ?? '';
}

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

function detail(memories: number, documents: number, instructions: string): ProjectDetail {
  return {
    project: project(),
    instructions,
    memories: Array.from({ length: memories }, (_, i) => ({ id: `m${i}`, content: `m${i}` }) as Memory),
    documents: Array.from({ length: documents }, (_, i) => ({ id: `d${i}` }) as SavedDocument),
    deleted_memories: [],
    deleted_documents: [],
    instructions_limit: 4000,
    memory_limit: 60,
    documents_limit: 20,
  } as unknown as ProjectDetail;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function inProjectChat(p: Project = project()): void {
  useStore.setState({
    projects: [p],
    currentConversation: { id: 'temp-1', title: 'New Chat', project_id: p.id } as Conversation,
  });
}

/** Render the welcome into the page, as the message list does. */
function mounted(): HTMLDivElement {
  const welcome = createWelcomeMessage();
  document.body.replaceChildren(welcome);
  return welcome;
}

describe('welcome message', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
    useStore.setState({
      user: null,
      projects: [],
      currentConversation: null,
    });
    (projects.get as Mock).mockResolvedValue(detail(0, 0, ''));
  });

  it('greets the user by first name', () => {
    useStore.setState({ user: { name: 'Jiří Novák' } as User });
    expect(heading()).toBe('What’s on your mind, Jiří?');
  });

  it('falls back to a nameless greeting before the user is known', () => {
    expect(heading()).toBe('What’s on your mind?');
  });

  it('keeps the name as text', () => {
    useStore.setState({ user: { name: '<b>Eve</b> & co' } as User });
    const welcome = createWelcomeMessage();
    expect(welcome.className).toBe('welcome-message');
    expect(welcome.querySelector('b')).toBeNull();
    expect(welcome.querySelector('h2')?.textContent).toBe('What’s on your mind, <b>Eve</b>?');
  });
});

describe('welcome message in a project chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
    useStore.setState({
      user: { id: 'user-1', name: 'Jiří Novák' } as User,
      projects: [],
      currentConversation: null,
    });
    (projects.get as Mock).mockResolvedValue(detail(0, 0, ''));
  });

  it('shows the project name, link and members in a project chat', () => {
    inProjectChat(project({ shared: true, member_names: ['Jiří', 'Jana'], member_ids: ['user-1', 'user-2'] }));
    const welcome = mounted();
    const name = welcome.querySelector<HTMLAnchorElement>('.welcome-project-name');
    expect(name?.textContent).toBe('GT Grade Indoor');
    expect(name?.getAttribute('href')).toBe('#/projects/p1');
    expect(welcome.querySelector('.welcome-project-members')?.textContent).toBe('Shared with Jana');
    expect(welcome.querySelector('.project-glyph')).not.toBeNull();
    expect(welcome.querySelector('h2')?.textContent).toBe('What’s on your mind, Jiří?');
  });

  it('says nothing about members in an unshared project', () => {
    inProjectChat();
    expect(mounted().querySelector('.welcome-project-members')).toBeNull();
  });

  it('fills the stats and instructions once the project loads', async () => {
    (projects.get as Mock).mockResolvedValue(detail(14, 3, '\nFirst line\nSecond'));
    inProjectChat();
    const welcome = mounted();
    await flush();
    expect(projects.get).toHaveBeenCalledWith('p1');
    expect(welcome.querySelector('.welcome-project-stats')?.textContent).toBe('14 memories · 3 documents');
    expect(welcome.querySelector('.welcome-project-instructions')?.textContent).toBe('First line');
  });

  it('omits the stats line for an empty project', async () => {
    inProjectChat();
    const welcome = mounted();
    await flush();
    expect(welcome.querySelector('.welcome-project-stats')).toBeNull();
    expect(welcome.querySelector('.welcome-project-instructions')).toBeNull();
  });

  it('ignores a late response after the welcome left the page', async () => {
    (projects.get as Mock).mockResolvedValue(detail(2, 1, 'Rules'));
    inProjectChat();
    const welcome = mounted();
    welcome.remove();
    await flush();
    expect(welcome.querySelector('.welcome-project-stats')).toBeNull();
  });

  it('shows name and greeting when the fetch fails', async () => {
    (projects.get as Mock).mockRejectedValue(new Error('500'));
    inProjectChat();
    const welcome = mounted();
    await flush();
    expect(welcome.querySelector('.welcome-project-name')?.textContent).toBe('GT Grade Indoor');
    expect(welcome.querySelector('.welcome-project-stats')).toBeNull();
    expect(log.warn).toHaveBeenCalled();
  });

  it('keeps the plain greeting outside projects', () => {
    useStore.setState({ currentConversation: { id: 'temp-1', title: 'New Chat' } as Conversation });
    const welcome = mounted();
    expect(welcome.querySelector('.welcome-project-name')).toBeNull();
    expect(projects.get).not.toHaveBeenCalled();
  });

  it('keeps the plain greeting when the project is not in the store', () => {
    useStore.setState({ currentConversation: { id: 'temp-1', title: 'New Chat', project_id: 'gone' } as Conversation });
    expect(mounted().querySelector('.welcome-project-name')).toBeNull();
    expect(projects.get).not.toHaveBeenCalled();
  });
});

describe('formatProjectStats', () => {
  it('uses singulars and drops zero parts', () => {
    expect(formatProjectStats(1, 0)).toBe('1 memory');
    expect(formatProjectStats(0, 1)).toBe('1 document');
    expect(formatProjectStats(0, 0)).toBe('');
    expect(formatProjectStats(14, 3)).toBe('14 memories · 3 documents');
  });
});
