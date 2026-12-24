/**
 * A chat opened by its address: at startup, and on back/forward. The chat may
 * be outside the loaded list, gone, or no longer wanted once it arrives.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@/types/api';

const m = vi.hoisted(() => ({
  get: vi.fn(),
  selectConversation: vi.fn(),
  showLoadedConversation: vi.fn(),
  pending: null as string | null,
  hideLoader: vi.fn(),
  renderMessages: vi.fn(),
  renderList: vi.fn(),
  unavailable: vi.fn(),
  goToMessage: vi.fn(),
  openAtMessage: vi.fn(),
  leave: {
    leavePlannerView: vi.fn(),
    leaveAgentsView: vi.fn(),
    leaveLibraryView: vi.fn(),
    leaveSportsView: vi.fn(),
    leaveLanguageView: vi.fn(),
    leaveArchiveView: vi.fn(),
    leaveTrashView: vi.fn(),
    leaveProjectView: vi.fn(),
  },
  go: {
    navigateToPlanner: vi.fn(() => Promise.resolve()),
    navigateToAgents: vi.fn(() => Promise.resolve()),
    navigateToLibrary: vi.fn(() => Promise.resolve()),
    navigateToSports: vi.fn(() => Promise.resolve()),
    navigateToSportsProgram: vi.fn(() => Promise.resolve()),
    navigateToLanguage: vi.fn(() => Promise.resolve()),
    navigateToLanguageProgram: vi.fn(() => Promise.resolve()),
    navigateToArchive: vi.fn(),
    navigateToTrash: vi.fn(),
    navigateToProject: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock('@/api/conversations', () => ({ conversations: { get: m.get } }));
vi.mock('@/components/ChatHeader', () => ({ renderChatHeader: vi.fn() }));
vi.mock('@/components/Sidebar', () => ({ renderConversationsList: m.renderList }));
vi.mock('@/components/SidebarNav', () => ({ setActiveConversation: vi.fn() }));
vi.mock('@/components/messages', () => ({
  renderMessages: m.renderMessages,
  showConversationLoader: vi.fn(),
  hideConversationLoader: m.hideLoader,
  updateChatTitle: vi.fn(),
}));
vi.mock('@/components/MessageInput', () => ({ focusMessageInput: vi.fn(), shouldAutoFocusInput: () => false }));
vi.mock('@/core/conversation', () => ({
  createConversation: vi.fn(),
  getPendingConversationId: () => m.pending,
  setPendingConversationId: (id: string | null) => {
    m.pending = id;
  },
  selectConversation: m.selectConversation,
  showLoadedConversation: m.showLoadedConversation,
  toConversation: (response: Conversation) => ({ ...response }),
}));
vi.mock('@/core/search', () => ({ goToMessageAfterOpen: m.goToMessage, openAtMessage: m.openAtMessage }));
vi.mock('@/core/unavailable-chat', () => ({ showUnavailableChat: m.unavailable }));
vi.mock('@/core/planner', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/agents', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/library', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/sports', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/language', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/archive', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/trash', () => ({ ...m.leave, ...m.go }));
vi.mock('@/core/projects', () => ({ ...m.leave, ...m.go }));

import { handleDeepLinkNavigation, loadDeepLinkedConversation } from '@/core/conversation-deeplink';
import { useStore } from '@/state/store';

const chat = (id: string): Conversation => ({
  id,
  title: id,
  model: 'm',
  created_at: '2026-12-01T10:00:00',
  updated_at: '2026-12-01T10:00:00',
});
const detail = (id: string, extra: object = {}) => ({
  ...chat(id),
  messages: [],
  message_pagination: { total_count: 12 },
  ...extra,
});
const listed = () => useStore.getState().conversations.map((c) => c.id);
const at = (hash: string) => window.history.replaceState(null, '', `/${hash}`);
const called = (group: Record<string, ReturnType<typeof vi.fn>>) =>
  Object.keys(group).filter((name) => group[name]?.mock.calls.length);

beforeEach(() => {
  vi.clearAllMocks();
  m.pending = null;
  at('');
  useStore.setState(useStore.getInitialState());
  useStore.setState({ conversations: [chat('known')] });
  m.showLoadedConversation.mockImplementation((id: string) => useStore.setState({ currentConversation: chat(id) }));
});

describe('opening a chat from its address', () => {
  it('shows a listed chat without adding it again', async () => {
    m.get.mockResolvedValue(detail('known'));

    await loadDeepLinkedConversation('known');

    expect(m.showLoadedConversation).toHaveBeenCalledWith('known', expect.anything());
    expect(m.hideLoader).toHaveBeenCalled();
    expect(listed()).toEqual(['known']);
  });

  it('lists a chat from beyond the first page, with its message count', async () => {
    m.get.mockResolvedValue(detail('older'));

    await loadDeepLinkedConversation('older');

    expect(listed()).toContain('older');
    // Without it the first sync calls all its messages new
    expect(useStore.getState().conversations.find((c) => c.id === 'older')?.messageCount).toBe(12);
    expect(m.showLoadedConversation).toHaveBeenCalledWith('older', expect.anything());
  });

  it.each([{ is_agent: true }, { archived: true }])('shows but does not list one with %o', async (extra) => {
    m.get.mockResolvedValue(detail('other', extra));

    await loadDeepLinkedConversation('other');

    expect(listed()).toEqual(['known']);
    expect(m.showLoadedConversation).toHaveBeenCalled();
  });

  it.each(['known', 'older'])('drops the answer when the user has gone elsewhere (%s)', async (id) => {
    m.get.mockImplementation(() => {
      m.pending = 'elsewhere';
      return Promise.resolve(detail(id));
    });

    await loadDeepLinkedConversation(id);

    expect(m.showLoadedConversation).not.toHaveBeenCalled();
    // The other opening still needs the loader
    expect(m.hideLoader).not.toHaveBeenCalled();
    expect(listed()).toEqual(['known']);
  });

  it('says a chat cannot be opened, and can try again', async () => {
    const gone = new Error('gone');
    m.get.mockRejectedValueOnce(gone).mockResolvedValueOnce(detail('older'));

    await loadDeepLinkedConversation('older');
    expect(m.unavailable).toHaveBeenCalledWith('older', gone, expect.anything());
    expect(m.hideLoader).toHaveBeenCalled();

    const { onRetry } = m.unavailable.mock.calls[0]?.[2] as { onRetry: () => void };
    onRetry();
    await vi.waitFor(() => expect(m.showLoadedConversation).toHaveBeenCalledWith('older', expect.anything()));
  });

  it('goes on to the message the address names, and leaves the plain chat address', async () => {
    at('#/conversations/known?message=m-1');
    m.get.mockResolvedValue(detail('known'));

    await loadDeepLinkedConversation('known');

    expect(m.goToMessage).toHaveBeenCalledWith('m-1');
    expect(window.location.hash).toBe('#/conversations/known');
  });
});

describe('back and forward', () => {
  it('opens a listed chat, loads an unlisted one, and leaves the open one alone', () => {
    m.get.mockReturnValue(new Promise(() => undefined));
    handleDeepLinkNavigation('known');
    expect(m.selectConversation).toHaveBeenCalledWith('known');

    handleDeepLinkNavigation('older');
    expect(m.get).toHaveBeenCalledWith('older');

    vi.clearAllMocks();
    useStore.setState({ currentConversation: chat('known') });
    handleDeepLinkNavigation('known');
    expect(m.selectConversation).not.toHaveBeenCalled();
    expect(m.get).not.toHaveBeenCalled();
  });

  it('goes to a message of a listed chat', () => {
    at('#/conversations/known?message=m-1');
    handleDeepLinkNavigation('known');
    expect(m.openAtMessage).toHaveBeenCalledWith('known', 'm-1');
    expect(m.selectConversation).not.toHaveBeenCalled();
  });

  it.each([
    ['isPlannerView', 'leavePlannerView'],
    ['isAgentsView', 'leaveAgentsView'],
    ['isStorageView', 'leaveLibraryView'],
    ['isSportsView', 'leaveSportsView'],
    ['isLanguageView', 'leaveLanguageView'],
    ['isArchiveView', 'leaveArchiveView'],
    ['isTrashView', 'leaveTrashView'],
    ['isProjectView', 'leaveProjectView'],
  ])('leaves the place it was in (%s)', (view, leaves) => {
    useStore.setState({ [view]: true });
    handleDeepLinkNavigation('known');
    expect(called(m.leave)).toEqual([leaves]);
    expect(m.selectConversation).toHaveBeenCalledWith('known');
  });

  // The flags in the order handleDeepLinkNavigation takes them
  it.each([
    [0, '#/planner', 'navigateToPlanner'],
    [1, '#/agents', 'navigateToAgents'],
    [2, '#/storage', 'navigateToLibrary'],
    [3, '#/sports', 'navigateToSports'],
    [3, '#/sports/pushups', 'navigateToSportsProgram'],
    [4, '#/language', 'navigateToLanguage'],
    [4, '#/language/spanish', 'navigateToLanguageProgram'],
    [5, '#/archive', 'navigateToArchive'],
    [6, '#/trash', 'navigateToTrash'],
  ])('flag %i with %s opens its place', (index, hash, opens) => {
    at(hash);
    const flags = Array.from({ length: 7 }, (_, i) => i === index);
    handleDeepLinkNavigation(null, ...flags);
    expect(called(m.go)).toEqual([opens]);
  });

  it('opens a project', () => {
    handleDeepLinkNavigation(null, false, false, false, false, false, false, false, 'p1');
    expect(m.go.navigateToProject).toHaveBeenCalledWith('p1');
  });

  it('home closes the open chat, unless its reply is still on the way', () => {
    useStore.setState({ currentConversation: chat('known') });
    useStore.getState().setActiveRequest('known', { conversationId: 'known' } as never);
    handleDeepLinkNavigation(null);
    expect(useStore.getState().currentConversation?.id).toBe('known');

    useStore.getState().removeActiveRequest('known');
    handleDeepLinkNavigation(null);
    expect(useStore.getState().currentConversation).toBeNull();
    expect(m.renderMessages).toHaveBeenCalledWith([]);
  });
});
