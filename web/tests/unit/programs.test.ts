/**
 * Sports and Language (core/programs.ts, through the language area): the
 * programs list (served from the cache while it is fresh, refetched when
 * stale or forced, an error with Retry on failure, dropped when the user
 * navigated away meanwhile), creating and deleting, a program's chat
 * (messages, quick actions, an empty one started by the tutor) and leaving
 * back to the start page.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { LanguageProgram, Message } from '@/types/api';

interface PageHandlers {
  onCreate: () => void;
  onDelete: (id: string) => void;
  onOpen: (id: string) => void;
}

const h = vi.hoisted(() => ({
  sync: { markConversationRead: vi.fn() },
  api: {
    getPrograms: vi.fn(),
    createProgram: vi.fn(),
    deleteProgram: vi.fn(),
    getConversation: vi.fn(),
    reset: vi.fn(),
    updateQuickActions: vi.fn(),
  },
  toast: { success: vi.fn(), error: vi.fn() },
  sidebar: { setActiveConversation: vi.fn(), closeSidebar: vi.fn(), setLanguageActive: vi.fn(), setSportsActive: vi.fn() },
  messages: {
    renderMessages: vi.fn(),
    updateChatTitle: vi.fn(),
    hasActiveStreamingContext: vi.fn(() => false),
    cleanupStreamingContext: vi.fn(),
    cleanupNewerMessagesScrollListener: vi.fn(),
    cleanupOlderMessagesScrollListener: vi.fn(),
    setupOlderMessagesScrollListener: vi.fn(),
    getStreamingContextConversationId: vi.fn(() => null),
  },
  hash: { clearConversationHash: vi.fn(), setLanguageHash: vi.fn() },
  quick: { mountQuickActionsBar: vi.fn(), unmountQuickActionsBar: vi.fn(), openQuickActionsEditor: vi.fn() },
  page: { handlers: null as PageHandlers | null, createProgramsPage: vi.fn() },
  showNewProgramDialog: vi.fn(),
  header: { renderProgramHeader: vi.fn(), renderProgramsHeader: vi.fn() },
  input: {
    ensureInputAreaVisible: vi.fn(),
    hideInputArea: vi.fn(),
    focusMessageInput: vi.fn(),
    refocusMessageInputAfterSend: vi.fn(),
    shouldAutoFocusInput: vi.fn(() => false),
    flushComposerDraft: vi.fn(),
    restoreDraftForConversation: vi.fn(),
  },
  sendMessage: vi.fn(() => Promise.resolve()),
  renderChatHeader: vi.fn(),
  toolbar: { updateConversationCost: vi.fn(() => Promise.resolve()), updateAnonymousButtonState: vi.fn(), adoptAnonymousMode: vi.fn() },
}));

vi.mock('@/api/programs', () => ({ language: h.api }));
vi.mock('@/components/Toast', () => ({ toast: h.toast }));
vi.mock('@/components/SidebarDrawer', () => h.sidebar);
vi.mock('@/components/SidebarNav', () => h.sidebar);
vi.mock('@/components/messages', () => h.messages);
vi.mock('@/components/ModelSelector', () => ({ renderModelDropdown: vi.fn() }));
vi.mock('@/components/ScrollToBottom', () => ({ checkScrollButtonVisibility: vi.fn() }));
vi.mock('@/components/messages/turn-anchor', () => ({ resetTurnAnchor: vi.fn() }));
vi.mock('@/router/deeplink', () => h.hash);
vi.mock('@/core/quick-actions', () => h.quick);
vi.mock('@/components/ProgramsPage', () => h.page);
vi.mock('@/components/NewProgramDialog', () => ({ showNewProgramDialog: h.showNewProgramDialog }));
vi.mock('@/core/program-header', () => h.header);
vi.mock('@/utils/thumbnail-blob-urls', () => ({ setCurrentConversationForBlobs: vi.fn() }));
vi.mock('@/components/MessageInput', () => h.input);
vi.mock('@/core/messaging', () => ({ sendMessage: h.sendMessage }));
vi.mock('@/components/ChatHeader', () => ({ renderChatHeader: h.renderChatHeader }));
vi.mock('@/components/WelcomeMessage', () => ({
  createWelcomeMessage: () => {
    const el = document.createElement('div');
    el.className = 'welcome';
    return el;
  },
}));
vi.mock('@/core/toolbar', () => h.toolbar);
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => h.sync }));

import { createProgramArea } from '@/core/programs';
import { leaveLanguageView, navigateToLanguage, navigateToLanguageProgram } from '@/core/language';
import { PROGRAMS_CACHE_MS } from '@/config';
import { DEFAULT_CONVERSATION_TITLE } from '@/types/api';
import { useStore } from '@/state/store';

function program(id: string, extra: Partial<LanguageProgram> = {}): LanguageProgram {
  return { id, name: `Program ${id}`, emoji: '🇩🇪', quick_actions: [], ...extra } as LanguageProgram;
}

function message(id: string): Message {
  return { id, role: 'assistant', content: id, created_at: '' } as Message;
}

function conversationResponse(messages: Message[] = []) {
  return {
    id: 'lang-conv',
    model: 'm',
    created_at: 'c',
    updated_at: 'u',
    messages,
    anonymous_mode: false,
    message_pagination: { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: messages.length },
  };
}

const container = () => document.getElementById('messages') as HTMLElement;

/** The handlers given to the page on its last render. */
function handlers(): PageHandlers {
  if (!h.page.handlers) throw new Error('programs page not rendered');
  return h.page.handlers;
}

/** Create a program through the page's button and its dialog. */
function create(data: { name: string; emoji: string }): void {
  handlers().onCreate();
  (h.showNewProgramDialog.mock.lastCall?.[2] as (data: object) => void)(data);
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = `
    <button id="anonymous-btn"></button>
    <div id="messages"></div>
    <textarea id="message-input"></textarea>`;
  h.page.handlers = null;
  h.page.createProgramsPage.mockImplementation((_ns: string, programs: LanguageProgram[], given: PageHandlers) => {
    h.page.handlers = given;
    const el = document.createElement('div');
    el.className = 'programs';
    el.textContent = programs.map((p) => p.id).join(',');
    return el;
  });
  h.api.getPrograms.mockResolvedValue([program('de')]);
  h.api.createProgram.mockResolvedValue(program('fr'));
  h.api.deleteProgram.mockResolvedValue(undefined);
  h.api.getConversation.mockResolvedValue(conversationResponse([message('m1')]));
  h.api.reset.mockResolvedValue({});
  useStore.getState().clearLanguageState();
  useStore.setState({ currentConversation: null, pendingAnonymousMode: false });
});

describe('programs list', () => {
  it('fetches the programs, caches them and renders the list', async () => {
    await navigateToLanguage();

    expect(h.api.getPrograms).toHaveBeenCalledTimes(1);
    expect(useStore.getState().languagePrograms?.map((p) => p.id)).toEqual(['de']);
    expect(container().querySelector('.programs')?.textContent).toBe('de');
    expect(useStore.getState().isLanguageView).toBe(true);
    expect(h.hash.setLanguageHash).toHaveBeenCalledWith();
    expect(h.input.hideInputArea).toHaveBeenCalled();
    expect(h.sidebar.setLanguageActive).toHaveBeenCalledWith(true);
  });

  it('serves a fresh cache without fetching', async () => {
    useStore.getState().setLanguagePrograms([program('cached')]);
    await navigateToLanguage();
    expect(h.api.getPrograms).not.toHaveBeenCalled();
    expect(container().querySelector('.programs')?.textContent).toBe('cached');
  });

  it('refetches a stale cache', async () => {
    useStore.getState().setLanguagePrograms([program('cached')]);
    useStore.setState({ languageProgramsLastFetch: Date.now() - PROGRAMS_CACHE_MS - 1 });
    await navigateToLanguage();
    expect(h.api.getPrograms).toHaveBeenCalledTimes(1);
    expect(container().querySelector('.programs')?.textContent).toBe('de');
  });

  it('refetches when forced', async () => {
    useStore.getState().setLanguagePrograms([program('cached')]);
    await navigateToLanguage(true);
    expect(h.api.getPrograms).toHaveBeenCalledTimes(1);
  });

  it('shows an error with Retry when loading fails', async () => {
    h.api.getPrograms.mockRejectedValue(new Error('boom'));
    await navigateToLanguage();
    expect(container().querySelector('[role=alert]')?.textContent).toContain('Programs unavailable');

    h.api.getPrograms.mockResolvedValue([program('de')]);
    container().querySelector('button')?.click();
    await vi.waitFor(() => expect(container().querySelector('.programs')?.textContent).toBe('de'));
  });

  it('does not render over a view the user navigated to meanwhile', async () => {
    let resolve: (p: LanguageProgram[]) => void = () => undefined;
    h.api.getPrograms.mockReturnValue(new Promise((r) => (resolve = r)));
    const pending = navigateToLanguage();
    useStore.getState().startNavigation();
    resolve([program('de')]);
    await pending;
    expect(container().querySelector('.programs')).toBeNull();
    expect(useStore.getState().languagePrograms).toBeNull();
  });

  it('adding a program refetches the list', async () => {
    await navigateToLanguage();
    h.api.getPrograms.mockResolvedValue([program('de'), program('fr')]);
    create({ name: 'French', emoji: '🇫🇷' });
    await vi.waitFor(() => expect(container().querySelector('.programs')?.textContent).toBe('de,fr'));
    expect(h.api.createProgram).toHaveBeenCalledWith({ name: 'French', emoji: '🇫🇷' });
  });

  it('reports a failed add', async () => {
    h.api.createProgram.mockRejectedValue(new Error('boom'));
    await navigateToLanguage();
    create({ name: 'French', emoji: '🇫🇷' });
    await vi.waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Couldn’t save this program. Try again.'));
  });

  it('deleting a program refetches the list', async () => {
    await navigateToLanguage();
    h.api.getPrograms.mockResolvedValue([]);
    handlers().onDelete('de');
    await vi.waitFor(() => expect(container().querySelector('.programs')?.textContent).toBe(''));
    expect(h.api.deleteProgram).toHaveBeenCalledWith('de');
    expect(h.toast.success).toHaveBeenCalledWith('Program deleted.');
  });

  it('reports a failed delete', async () => {
    h.api.deleteProgram.mockRejectedValue(new Error('boom'));
    await navigateToLanguage();
    handlers().onDelete('de');
    await vi.waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Couldn’t delete this program. Try again.'));
  });

  it('selecting a program opens its chat', async () => {
    await navigateToLanguage();
    handlers().onOpen('de');
    await vi.waitFor(() => expect(h.api.getConversation).toHaveBeenCalledWith('de'));
  });
});

describe('program chat', () => {
  beforeEach(() => {
    useStore.getState().setLanguagePrograms([program('de', { name: 'German' })]);
  });

  it('renders the conversation with the program header and quick actions', async () => {
    await navigateToLanguageProgram('de');

    expect(useStore.getState().currentConversation).toMatchObject({ id: 'lang-conv', title: 'German' });
    expect(useStore.getState().languageCurrentProgram).toBe('de');
    expect(h.hash.setLanguageHash).toHaveBeenCalledWith('de');
    // Drawn as any chat's history; an empty one shows no welcome (the coach speaks first)
    expect(h.messages.renderMessages).toHaveBeenCalledWith([expect.objectContaining({ id: 'm1' })], { welcome: false });
    expect(h.messages.updateChatTitle).toHaveBeenCalledWith('German');
    expect(h.header.renderProgramHeader).toHaveBeenCalledWith('language', expect.objectContaining({ id: 'de' }), expect.anything());
    expect(h.quick.mountQuickActionsBar).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'language', programId: 'de' })
    );
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('fetches the programs when none are cached (page reload)', async () => {
    useStore.getState().clearLanguageState();
    h.api.getPrograms.mockResolvedValue([program('de', { name: 'Deutsch' })]);
    await navigateToLanguageProgram('de');
    expect(h.api.getPrograms).toHaveBeenCalledTimes(1);
    expect(h.messages.updateChatTitle).toHaveBeenCalledWith('Deutsch');
  });

  it('falls back to a plain header for an unknown program', async () => {
    await navigateToLanguageProgram('xx');
    expect(h.messages.updateChatTitle).toHaveBeenCalledWith('Language');
    expect(h.renderChatHeader).toHaveBeenCalledWith(null);
    expect(h.quick.unmountQuickActionsBar).toHaveBeenCalled();
  });

  it('starts an empty conversation with the session-start message', async () => {
    h.api.getConversation.mockResolvedValue(conversationResponse([]));
    h.sendMessage.mockImplementation(() => {
      expect((document.getElementById('message-input') as HTMLTextAreaElement).value).toBe(
        '[System: session-start]'
      );
      return Promise.resolve();
    });
    await navigateToLanguageProgram('de');
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('saving quick actions updates the cached program', async () => {
    await navigateToLanguageProgram('de');
    const updated = program('de', {
      name: 'German',
      quick_actions: [{ id: 'q1', emoji: '🧠', label: 'Quiz', body: 'Quiz me', fields: [] }],
    });
    h.api.updateQuickActions.mockResolvedValue(updated);
    const options = h.quick.mountQuickActionsBar.mock.calls[0]?.[0] as {
      save: (actions: unknown[]) => Promise<unknown>;
    };
    expect(await options.save(updated.quick_actions)).toEqual(updated.quick_actions);
    expect(useStore.getState().languagePrograms?.[0]).toBe(updated);
  });

  it('reports the opened chat read, as opening any chat does (the app-icon badge counts it)', async () => {
    await navigateToLanguageProgram('de');

    await vi.waitFor(() => expect(h.sync.markConversationRead).toHaveBeenCalledWith('lang-conv', 1));
  });

  it('shows the chat incognito when it was left incognito, as opening any chat does', async () => {
    h.api.getConversation.mockResolvedValue({ ...conversationResponse([message('m1')]), anonymous_mode: true });

    await navigateToLanguageProgram('de');

    await vi.waitFor(() => expect(h.toolbar.adoptAnonymousMode).toHaveBeenCalledWith('lang-conv', true));
  });

  it('resetting clears the conversation and reloads it', async () => {
    await navigateToLanguageProgram('de');
    (h.header.renderProgramHeader.mock.calls[0]?.[2] as { onRestart: () => void }).onRestart();
    await vi.waitFor(() => expect(h.api.getConversation).toHaveBeenCalledTimes(2));
    expect(h.api.reset).toHaveBeenCalledWith('de');
  });

  it('reports a failed load', async () => {
    h.api.getConversation.mockRejectedValue(new Error('boom'));
    await navigateToLanguageProgram('de');
    expect(container().querySelector('[role=alert]')?.textContent).toContain('Program unavailable');
  });

  it('drops a load the user navigated away from', async () => {
    let resolve: (c: unknown) => void = () => undefined;
    h.api.getConversation.mockReturnValue(new Promise((r) => (resolve = r)));
    const pending = navigateToLanguageProgram('de');
    useStore.getState().startNavigation();
    resolve(conversationResponse([message('m1')]));
    await pending;
    expect(h.messages.renderMessages).not.toHaveBeenCalled();
    // Only its loading placeholder was ever current, never the late chat
    expect(useStore.getState().currentConversation?.id).toBe('language-loading');
  });

  it('a send while the chat loads is refused: its placeholder is current, not the chat shown before', () => {
    useStore.getState().setCurrentConversation({ id: 'before', title: 'Before', model: 'm', created_at: '', updated_at: '' });
    h.api.getConversation.mockReturnValue(new Promise(() => undefined));
    void navigateToLanguageProgram('de');
    expect(useStore.getState().currentConversation?.id).toBe('language-loading');
  });
});

describe('the bar of the list', () => {
  it('offers New program once there are programs; an empty page has its own button', async () => {
    await navigateToLanguage();
    expect(h.header.renderProgramsHeader).toHaveBeenLastCalledWith('Language', expect.any(Function));
    h.api.getPrograms.mockResolvedValue([]);
    await navigateToLanguage(true);
    expect(h.header.renderProgramsHeader).toHaveBeenLastCalledWith('Language', null);
  });
});

describe('leaving the view', () => {
  it('returns to the chat view with the welcome screen', async () => {
    await navigateToLanguage();
    useStore.setState({ pendingAnonymousMode: true });
    leaveLanguageView();

    const state = useStore.getState();
    expect(state.isLanguageView).toBe(false);
    expect(state.languageCurrentProgram).toBeNull();
    expect(state.currentConversation).toBeNull();
    expect(h.sidebar.setLanguageActive).toHaveBeenLastCalledWith(false);
    expect(h.hash.clearConversationHash).toHaveBeenCalled();
    expect(h.messages.updateChatTitle).toHaveBeenLastCalledWith(DEFAULT_CONVERSATION_TITLE);
    expect(h.toolbar.updateAnonymousButtonState).toHaveBeenLastCalledWith(expect.anything(), true);
    expect(container().querySelector('.welcome')).not.toBeNull();
    expect(h.input.ensureInputAreaVisible).toHaveBeenCalled();
  });
});

it('each area keeps to its own part of the store', async () => {
  const setPrograms = vi.fn();
  const area = createProgramArea({
    namespace: 'sports',
    title: 'Sports',
    api: h.api,
    setHash: vi.fn(),
    setActive: vi.fn(),
    cached: () => ({ programs: null, fetchedAt: null }),
    setPrograms,
    setCurrentProgram: vi.fn(),
    invalidate: vi.fn(),
  });
  await area.openList();
  expect(setPrograms).toHaveBeenCalledOnce();
  expect(useStore.getState().isSportsView).toBe(true);
  expect(useStore.getState().languagePrograms).toBeNull();
});
