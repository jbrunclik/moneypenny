/**
 * Tests for the empty-conversation welcome message, and its project variant
 * (the new-chat screen inside a project names the project and what it knows).
 */
import { afterEach, describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import type { Conversation, Memory, PlannerDashboard, Project, ProjectDetail, SavedDocument, User } from '@/types/api';

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/utils/logger', () => ({ createLogger: () => log }));
vi.mock('@/api/projects', () => ({ projects: { get: vi.fn() } }));
vi.mock('@/api/planner', () => ({ planner: { getDashboard: vi.fn() } }));

import { useStore } from '@/state/store';
import { planner } from '@/api/planner';
import { projects } from '@/api/projects';
import { createWelcomeMessage, formatProjectStats, initWelcome } from '@/components/WelcomeMessage';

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

/** Set the clock (dates only: timers and promises stay real). */
function at(time: string): void {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`2026-12-16T${time}:00`) });
}

function dashboard(...events: [summary: string, start: string, end: string][]): PlannerDashboard {
  return {
    days: [
      {
        events: events.map(([summary, start, end]) => ({
          summary,
          start: `2026-12-16T${start}:00`,
          end: `2026-12-16T${end}:00`,
          is_all_day: false,
        })),
      },
    ],
  } as unknown as PlannerDashboard;
}

const chat = (id: string, title: string, updated: string, extra: Partial<Conversation> = {}): Conversation =>
  ({ id, title, updated_at: updated, ...extra }) as Conversation;

afterEach(() => {
  vi.useRealTimers();
});

describe('welcome message', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    at('09:00');
    document.body.replaceChildren();
    useStore.setState({
      user: null,
      projects: [],
      conversations: [],
      currentConversation: null,
      plannerDashboard: null,
      plannerDashboardLastFetch: null,
    });
    (projects.get as Mock).mockResolvedValue(detail(0, 0, ''));
    (planner.getDashboard as Mock).mockResolvedValue(dashboard());
  });

  it.each([
    ['04:59', 'Good evening, Jiří.'],
    ['05:00', 'Good morning, Jiří.'],
    ['12:00', 'Good afternoon, Jiří.'],
    ['18:00', 'Good evening, Jiří.'],
  ])('greets the user by first name and the time of day (%s)', (time, expected) => {
    at(time);
    useStore.setState({ user: { name: 'Jiří Novák' } as User });
    expect(heading()).toBe(expected);
  });

  it('falls back to a nameless greeting before the user is known', () => {
    expect(heading()).toBe('Good morning.');
  });

  it('keeps the name as text', () => {
    useStore.setState({ user: { name: '<b>Eve</b> & co' } as User });
    const welcome = createWelcomeMessage();
    expect(welcome.className).toBe('welcome-message');
    expect(welcome.querySelector('b')).toBeNull();
    expect(welcome.querySelector('h2')?.textContent).toBe('Good morning, <b>Eve</b>.');
  });

  it('names the day, as plain text without a planner', () => {
    useStore.setState({ user: { name: 'Jana' } as User });
    const date = createWelcomeMessage().querySelector('.welcome-date');
    expect(date?.textContent).toBe('Wednesday, 16 December');
    expect(date?.tagName).toBe('P');
    expect(planner.getDashboard).not.toHaveBeenCalled();
  });

  it('says what is on now or next, and opens the planner', async () => {
    useStore.setState({ user: { name: 'Jana', calendar_connected: true } as User });
    (planner.getDashboard as Mock).mockResolvedValue(dashboard(['Swimming', '08:30', '09:30'], ['Dentist', '17:00', '18:00']));
    initWelcome();
    mounted();
    const text = (): string | null | undefined => document.querySelector('.welcome-date')?.textContent;
    await vi.waitFor(() => expect(text()).toContain('Now: Swimming until 09:30'));
    expect(document.querySelector('.welcome-date')?.getAttribute('href')).toBe('#/planner');

    expect(planner.getDashboard).toHaveBeenCalledTimes(1);

    at('10:00');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(text()).toContain('Next at 17:00');
  });

  it('offers the last chat, skipping drafts, agents and the archive', () => {
    useStore.setState({
      conversations: [
        chat('old', 'Boiler', '2026-12-14T10:00:00Z'),
        chat('last', 'Lisbon', '2026-12-15T10:00:00Z'),
        chat('temp-1', 'New Conversation', '2026-12-16T09:00:00Z'),
        chat('agent', 'Briefing', '2026-12-16T08:00:00Z', { is_agent: true }),
        chat('gone', 'Filed', '2026-12-16T07:00:00Z', { archived: true }),
      ],
    });
    const link = createWelcomeMessage().querySelector('.welcome-continue');
    expect(link?.textContent?.trim()).toBe('Continue · Lisbon');
    expect(link?.getAttribute('href')).toBe('#/conversations/last');
  });

  it('offers nothing to continue on an empty account', () => {
    expect(createWelcomeMessage().querySelector('.welcome-continue')).toBeNull();
  });
});

describe('welcome message in a project chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    at('09:00');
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
    expect(welcome.querySelector('h2')?.textContent).toBe('Good morning, Jiří.');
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
