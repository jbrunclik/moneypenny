/**
 * Opening a conversation from a feature view: selectConversation and
 * createConversation leave the agents view (keeping the main area for the
 * conversation) or the sports view first, then make 'chat' the active view.
 * From a chat nothing is left. The leavers are wired at startup
 * (core/startup/navigation.ts); unwired, leaving logs instead of throwing.
 * Real store; the views' leave functions are mocked to record the call.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { DEFAULT_CONVERSATION_TITLE, type ConversationDetailResponse } from '@/types/api';

const m = vi.hoisted(() => ({
  flushDraft: vi.fn(),
  renderMessages: vi.fn(),
  leaveAgentsView: vi.fn(),
  leaveSportsView: vi.fn(),
  navigateToSportsProgram: vi.fn(),
  navigateToLanguageProgram: vi.fn(),
  leaveLanguageView: vi.fn(),
  navigateToPlanner: vi.fn(),
  leaveProjectView: vi.fn(),
  getConversation: vi.fn(),
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/utils/logger', () => ({ createLogger: () => m.log }));
vi.mock('@/core/agents', () => ({
  leaveAgentsView: m.leaveAgentsView,
  navigateToAgents: vi.fn(() => Promise.resolve()),
  handleAgentEditById: vi.fn(() => Promise.resolve()),
  handleStandingRun: vi.fn(() => Promise.resolve()),
  openSettings: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/core/sports', () => ({ leaveSportsView: m.leaveSportsView, navigateToSportsProgram: m.navigateToSportsProgram }));
vi.mock('@/core/language', () => ({ navigateToLanguageProgram: m.navigateToLanguageProgram, leaveLanguageView: m.leaveLanguageView }));
vi.mock('@/core/planner', () => ({ navigateToPlanner: m.navigateToPlanner }));
vi.mock('@/core/projects', () => ({ leaveProjectView: m.leaveProjectView, moveChatFromMenu: vi.fn() }));
vi.mock('@/core/conversation-switch', () => ({
  switchToConversation: vi.fn(),
  setAgentHeaderActions: vi.fn(),
}));
vi.mock('@/core/library', () => ({ leaveLibraryView: vi.fn() }));
vi.mock('@/core/toolbar', () => ({
  updateConversationCost: vi.fn(() => Promise.resolve()),
  updateAnonymousButtonState: vi.fn(),
}));
vi.mock('@/core/conversation-header', () => ({
  renderChatHeaderForConversation: vi.fn(),
}));
vi.mock('@/core/outbox', () => ({
  reconcileOutboxWithServer: (_id: string, messages: unknown[]) => messages,
}));
vi.mock('@/api/conversations', () => ({ conversations: { get: m.getConversation } }));
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => null }));
vi.mock('@/router/deeplink', () => ({ pushEmptyHash: vi.fn() }));
vi.mock('@/components/Sidebar', () => ({ renderConversationsList: vi.fn() }));
vi.mock('@/components/SidebarDrawer', () => ({ closeSidebar: vi.fn() }));
vi.mock('@/components/SidebarNav', () => ({ setActiveConversation: vi.fn(), setPlannerActive: vi.fn() }));
vi.mock('@/components/messages', () => ({
  renderMessages: m.renderMessages,
  showConversationLoader: vi.fn(),
  hideConversationLoader: vi.fn(),
  updateChatTitle: vi.fn(),
  cleanupOlderMessagesScrollListener: vi.fn(),
  cleanupNewerMessagesScrollListener: vi.fn(),
}));
vi.mock('@/components/MessageInput', () => ({
  beginDraftForLoadingConversation: vi.fn(),
  flushComposerDraft: m.flushDraft,
  endDraftForLoadingConversation: vi.fn(),
  focusMessageInput: vi.fn(),
  ensureInputAreaVisible: vi.fn(),
  restoreDraftForConversation: vi.fn(),
  shouldAutoFocusInput: vi.fn(() => false),
  updateSendButtonState: vi.fn(),
}));
vi.mock('@/components/ModelSelector', () => ({ renderModelDropdown: vi.fn() }));

import { useStore } from '@/state/store';
import { createConversation, reloadCurrentConversation, selectConversation } from '@/core/conversation';
import { initNavigation } from '@/core/startup/navigation';
import { setActiveConversation } from '@/components/SidebarNav';

function detail(id: string): ConversationDetailResponse {
  return {
    id,
    title: 'Chat',
    model: 'm',
    created_at: '',
    updated_at: '',
    messages: [],
    message_pagination: { total_count: 0, has_more: false },
  } as unknown as ConversationDetailResponse;
}

function expectChatView(): void {
  const { isAgentsView, isSportsView, isPlannerView, isStorageView } = useStore.getState();
  expect({ isAgentsView, isSportsView, isPlannerView, isStorageView }).toEqual({
    isAgentsView: false,
    isSportsView: false,
    isPlannerView: false,
    isStorageView: false,
  });
}

describe('opening a conversation from a feature view', () => {
  beforeAll(() => {
    initNavigation();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({ conversations: [], currentConversation: null });
    useStore.getState().setActiveView('chat');
    m.getConversation.mockImplementation((id: string) => Promise.resolve(detail(id)));
  });

  it('selecting one leaves the language view, as it does the sports view', async () => {
    useStore.getState().setActiveView('language');

    await selectConversation('c1');

    expect(m.leaveLanguageView).toHaveBeenCalled();
    expectChatView();
  });

  it('selecting one leaves the agents view without clearing the main area', async () => {
    useStore.getState().setActiveView('agents');

    await selectConversation('c1');

    expect(m.leaveAgentsView).toHaveBeenCalledWith(false);
    expect(m.leaveSportsView).not.toHaveBeenCalled();
    expectChatView();
  });

  it("marks the chat's row as soon as it starts loading, not when it arrives", () => {
    m.getConversation.mockImplementation(() => new Promise(() => {}));

    void selectConversation('c1');

    expect(setActiveConversation).toHaveBeenCalledWith('c1');
  });

  it('selecting one leaves the sports view', async () => {
    useStore.getState().setActiveView('sports');

    await selectConversation('c1');

    expect(m.leaveSportsView).toHaveBeenCalledTimes(1);
    expect(m.leaveAgentsView).not.toHaveBeenCalled();
    expectChatView();
  });

  it('a new chat leaves the sports view', () => {
    useStore.getState().setActiveView('sports');

    createConversation();

    expect(m.leaveSportsView).toHaveBeenCalledTimes(1);
    expectChatView();
  });

  it('a new chat leaves the agents view', () => {
    useStore.getState().setActiveView('agents');

    createConversation();

    expect(m.leaveAgentsView).toHaveBeenCalledWith(false);
    expectChatView();
  });

  it('a new chat in a project leaves the project page and carries the project', () => {
    useStore.getState().setActiveView('project');

    createConversation('p1');

    expect(m.leaveProjectView).toHaveBeenCalledWith(false);
    expect(useStore.getState().currentConversation?.project_id).toBe('p1');
    expectChatView();
  });

  it('a pending anonymous toggle does not carry into a chat in a project', () => {
    useStore.getState().setPendingAnonymousMode(true);
    createConversation('p1');
    const conv = useStore.getState().currentConversation;
    expect(conv?.project_id).toBe('p1');
    expect(useStore.getState().getAnonymousMode(conv?.id ?? '')).toBe(false);
  });

  it('a plain new chat carries no project', () => {
    createConversation();
    expect(useStore.getState().currentConversation?.project_id).toBeNull();
  });

  it('leaves nothing from a chat', async () => {
    await selectConversation('c1');

    expect(m.leaveAgentsView).not.toHaveBeenCalled();
    expect(m.leaveSportsView).not.toHaveBeenCalled();
  });
});

describe('the project page draft follows a new chat in the project', () => {
  beforeAll(() => {
    initNavigation();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({ conversations: [], currentConversation: null, conversationDrafts: {} });
    useStore.getState().setActiveView('project');
    useStore.getState().setActiveProjectId('p1');
    m.getConversation.mockImplementation((id: string) => Promise.resolve(detail(id)));
  });

  it("New Chat saves the page's pending draft before leaving it", () => {
    let viewAtFlush: boolean | undefined;
    m.flushDraft.mockImplementation(() => {
      viewAtFlush = useStore.getState().isProjectView;
    });

    createConversation('p1');

    expect(viewAtFlush).toBe(true);
    m.flushDraft.mockReset();
  });

  it('New Chat carries the project draft into the chat', () => {
    useStore.getState().setConversationDraft('project:p1', 'plan the fit');

    createConversation('p1');

    const conv = useStore.getState().currentConversation;
    expect(conv?.project_id).toBe('p1');
    expect(useStore.getState().getConversationDraft(conv?.id ?? '')).toBe('plan the fit');
    expect(useStore.getState().getConversationDraft('project:p1')).toBe('');
  });

  it("a carried draft wins over a reused chat's stale draft", () => {
    useStore.setState({
      conversations: [
        { id: 'temp-old', title: DEFAULT_CONVERSATION_TITLE, model: 'm', created_at: '', updated_at: '', messageCount: 0, project_id: 'p1' },
      ],
    });
    useStore.getState().setConversationDraft('temp-old', 'old');
    useStore.getState().setConversationDraft('project:p1', 'new');

    createConversation('p1');

    expect(useStore.getState().getConversationDraft('temp-old')).toBe('new');
    expect(useStore.getState().getConversationDraft('project:p1')).toBe('');
  });

  it('no slot, no change', () => {
    useStore.setState({
      conversations: [
        { id: 'temp-old', title: DEFAULT_CONVERSATION_TITLE, model: 'm', created_at: '', updated_at: '', messageCount: 0, project_id: 'p1' },
      ],
    });
    useStore.getState().setConversationDraft('temp-old', 'old');

    createConversation('p1');

    expect(useStore.getState().getConversationDraft('temp-old')).toBe('old');
  });
});

describe('a fresh chat for a send from the project page', () => {
  beforeAll(() => {
    initNavigation();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({ conversations: [], currentConversation: null, conversationDrafts: {}, pendingFiles: [] });
    useStore.getState().setActiveView('project');
    useStore.getState().setActiveProjectId('p1');
  });

  it('sending keeps the files and replaces the unsaved project chat', () => {
    useStore.setState({
      conversations: [
        { id: 'temp-old', title: DEFAULT_CONVERSATION_TITLE, model: 'm', created_at: '', updated_at: '', messageCount: 0, project_id: 'p1' },
      ],
      pendingFiles: [{ name: 'fit.pdf', type: 'application/pdf', data: 'x' }] as never,
    });

    createConversation('p1', { forSend: true });

    const chats = useStore.getState().conversations.filter((c) => c.project_id === 'p1');
    expect(chats).toHaveLength(1);
    expect(chats[0]?.id).not.toBe('temp-old');
    expect(useStore.getState().currentConversation?.id).toBe(chats[0]?.id);
    expect(useStore.getState().pendingFiles).toHaveLength(1);
    expect(m.getConversation).not.toHaveBeenCalled();
  });

  it('keeps an unsaved project chat that holds a draft (New Chat brings it back)', () => {
    useStore.setState({
      conversations: [
        { id: 'temp-old', title: DEFAULT_CONVERSATION_TITLE, model: 'm', created_at: '', updated_at: '', messageCount: 0, project_id: 'p1' },
      ],
    });
    useStore.getState().setConversationDraft('temp-old', 'typed earlier');

    createConversation('p1', { forSend: true });

    expect(useStore.getState().conversations.map((c) => c.id)).toContain('temp-old');
    expect(useStore.getState().getConversationDraft('temp-old')).toBe('typed earlier');
  });

  it('a chat made for a send renders no welcome (no project fetch for a screen that never shows)', () => {
    createConversation('p1', { forSend: true });

    expect(m.renderMessages).toHaveBeenCalledWith([], { welcome: false });
  });

  it("keeps a saved empty chat: only the project's unsaved chat is dropped", () => {
    useStore.setState({
      conversations: [
        { id: 'saved-1', title: DEFAULT_CONVERSATION_TITLE, model: 'm', created_at: '', updated_at: '', messageCount: 0, project_id: 'p1' },
      ],
    });

    createConversation('p1', { forSend: true });

    expect(useStore.getState().conversations.map((c) => c.id)).toContain('saved-1');
    expect(useStore.getState().currentConversation?.id).toMatch(/^temp-/);
  });
});

describe('leaving a feature view before startup wired the leavers', () => {
  it('logs at debug and still switches to the chat view', async () => {
    vi.resetModules();
    const fresh = await import('@/core/conversation');
    const { useStore: freshStore } = await import('@/state/store');
    freshStore.getState().setActiveView('sports');
    vi.clearAllMocks();

    expect(() => fresh.createConversation()).not.toThrow();

    expect(m.leaveSportsView).not.toHaveBeenCalled();
    expect(m.log.debug).toHaveBeenCalledWith('View leavers not set', { view: 'sports' });
    expect(freshStore.getState().isSportsView).toBe(false);
  });
});

describe('reloading the open chat of a page of its own', () => {
  beforeAll(() => {
    initNavigation();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useStore.getState().setActiveView('chat');
    useStore.setState({ currentConversation: { id: 'prog', title: 'Push-ups', model: 'm', created_at: '', updated_at: '' } });
    m.getConversation.mockImplementation((id: string) => Promise.resolve(detail(id)));
  });

  it("re-opens the program's page instead of the plain chat view", async () => {
    useStore.getState().setActiveView('sports');
    useStore.getState().setSportsCurrentProgram('pushups');

    await reloadCurrentConversation('prog');

    expect(m.navigateToSportsProgram).toHaveBeenCalledWith('pushups');
    expect(m.getConversation).not.toHaveBeenCalled();
  });

  it("re-opens the planner's page", async () => {
    useStore.getState().setActiveView('planner');

    await reloadCurrentConversation('prog');

    expect(m.navigateToPlanner).toHaveBeenCalled();
    expect(m.getConversation).not.toHaveBeenCalled();
  });

  it('reloads an ordinary chat as before', async () => {
    await reloadCurrentConversation('prog');

    expect(m.getConversation).toHaveBeenCalledWith('prog');
    expect(m.navigateToSportsProgram).not.toHaveBeenCalled();
    expect(m.navigateToPlanner).not.toHaveBeenCalled();
  });
});
