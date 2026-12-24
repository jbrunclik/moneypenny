/**
 * Loading the signed-in user's data (core/startup/initial-data.ts): the
 * store, the first render, the initial route and only then sync.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    calls: [] as string[],
    listError: null as Error | null,
    /** Runs while the list is loading (the user acting before the route opens) */
    duringList: undefined as (() => void) | undefined,
    /** startSync's callback for "the first full sync is done" */
    onSyncStarted: undefined as (() => void) | undefined,
    /** A mock that records its name in `calls` */
    rec: (name: string) => vi.fn(() => void state.calls.push(name)),
  };
  return state;
});

vi.mock('@/api/conversations', () => ({
  conversations: {
    list: vi.fn(async () => {
      if (h.listError) throw h.listError;
      h.duringList?.();
      return {
        conversations: [{ id: 'c1', title: 'One', model: 'm', created_at: '', updated_at: '' }],
        pagination: { next_cursor: null, has_more: false, total_count: 1 },
      };
    }),
  },
}));
vi.mock('@/api/app', () => ({
  models: { list: vi.fn(async () => ({ models: [{ id: 'm', name: 'M' }], default: 'm' })) },
  config: { getUploadConfig: vi.fn(async () => ({ max_file_size: 1 })) },
}));
vi.mock('@/api/integrations', () => ({
  todoist: { getStatus: vi.fn(async () => ({ connected: false })) },
  calendar: { getStatus: vi.fn(async () => ({ connected: false })) },
}));
vi.mock('@/components/MessageInput', () => ({ updateSendButtonState: h.rec('updateSendButtonState') }));
vi.mock('@/components/ModelSelector', () => ({ renderModelDropdown: h.rec('renderModelDropdown') }));
vi.mock('@/components/Sidebar', () => ({
  renderConversationsList: h.rec('renderConversationsList'),
  initSidebarTimeRefresh: h.rec('initSidebarTimeRefresh'),
}));
vi.mock('@/components/ArchiveView', () => ({
  loadArchivedConversations: vi.fn(async () => {
    h.calls.push('loadArchivedConversations');
    throw new Error('archive is optional');
  }),
}));
vi.mock('@/components/UserMenu', () => ({ renderUserInfo: h.rec('renderUserInfo') }));
vi.mock('@/components/SpendBanner', () => ({ refreshSpendWarning: vi.fn(async () => undefined) }));
vi.mock('@/components/Toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/core/push', () => ({ resyncPushSubscription: vi.fn(async () => undefined) }));
vi.mock('@/core/trash', () => ({ loadTrashedConversations: h.rec('loadTrashedConversations') }));
vi.mock('@/core/startup/initial-route', () => ({
  openInitialRoute: vi.fn(async () => {
    h.calls.push(`openInitialRoute loading=${String(useStore.getState().isLoading)}`);
  }),
}));
vi.mock('@/core/startup/boot-timing', () => ({
  markBootStage: vi.fn(),
  markListReady: vi.fn(),
  reportBootTiming: vi.fn(),
}));
vi.mock('@/core/startup/sync', () => ({
  startSync: vi.fn((onStarted?: () => void) => {
    h.calls.push('startSync');
    h.onSyncStarted = onStarted;
  }),
}));

import { _resetListCacheWriter, loadInitialData, rememberStartupHash } from '@/core/startup/initial-data';
import { openInitialRoute } from '@/core/startup/initial-route';
import { toast } from '@/components/Toast';
import { calendar, todoist } from '@/api/integrations';
import { markListReady } from '@/core/startup/boot-timing';
import { STORAGE_KEY_CONVERSATION_LIST } from '@/config';
import type { InitialRoute } from '@/router/deeplink';
import { useStore } from '@/state/store';
import type { Conversation, User } from '@/types/api';

const USER = {
  id: 'u1',
  email: 'a@example.com',
  name: 'A',
  todoist_connected: true,
  calendar_connected: false,
} as User;

beforeEach(() => {
  h.calls = [];
  h.listError = null;
  h.duringList = undefined;
  _resetListCacheWriter();
  window.location.hash = '';
  localStorage.clear();
  h.onSyncStarted = undefined;
  vi.clearAllMocks();
  useStore.setState({ user: USER, currentConversation: null, conversations: [], isLoading: false });
});

describe('loadInitialData', () => {
  it('stores the data', async () => {
    await loadInitialData(null);
    const state = useStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['c1']);
    expect(state.models.map((m) => m.id)).toEqual(['m']);
    expect(state.isLoading).toBe(false);
  });

  it('checks no integration status: the flags come with the signed-in user', async () => {
    await loadInitialData(null);
    expect(todoist.getStatus).not.toHaveBeenCalled();
    expect(calendar.getStatus).not.toHaveBeenCalled();
    expect(useStore.getState().user).toMatchObject({ todoist_connected: true, calendar_connected: false });
  });

  it('marks the chat list ready from the server once drawn', async () => {
    await loadInitialData(null);
    expect(markListReady).toHaveBeenCalledWith(false);
  });

  it("keeps the user's list on the device for the next open", async () => {
    await loadInitialData(null);
    const kept = JSON.parse(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST) ?? 'null') as {
      userId: string;
      conversations: Array<{ id: string }>;
      nav: { planner: boolean };
    };
    expect(kept.userId).toBe('u1');
    expect(kept.conversations.map((c) => c.id)).toEqual(['c1']);
    expect(kept.nav).toEqual({ planner: true });
  });

  it('a chat the user opened while loading wins over the initial route', async () => {
    window.location.hash = '#/planner';
    h.duringList = () => {
      window.location.hash = '#/conversation/c9';
    };
    await loadInitialData({ isPlanner: true } as unknown as InitialRoute);
    expect(openInitialRoute).not.toHaveBeenCalled();
    expect(h.calls).toContain('startSync');
  });

  it('a chat opened during the sign-in check (before data loads) also wins', async () => {
    // The device copy is drawn before the sign-in check, which can take long
    // (retrying offline): the boot hash is noted then, not when data loads
    window.location.hash = '#/planner';
    rememberStartupHash();
    window.location.hash = '#/conversation/c9'; // tapped while /auth/me was in flight
    await loadInitialData({ isPlanner: true } as unknown as InitialRoute);
    expect(openInitialRoute).not.toHaveBeenCalled();
  });

  it('a sign-in later in the session compares against its own start', async () => {
    window.location.hash = '#/planner';
    rememberStartupHash();
    await loadInitialData({ isPlanner: true } as unknown as InitialRoute); // boot load
    vi.mocked(openInitialRoute).mockClear();
    window.location.hash = '#/conversation/c9';
    await loadInitialData({ type: 'conversation' } as unknown as InitialRoute); // auth:login
    expect(openInitialRoute).toHaveBeenCalledTimes(1);
  });

  it('opens the initial route while loading, and starts sync only after it', async () => {
    const route = { type: 'conversation', conversationId: 'c1' } as unknown as InitialRoute;
    await loadInitialData(route);
    expect(openInitialRoute).toHaveBeenCalledWith(route);
    const opened = h.calls.indexOf('openInitialRoute loading=true');
    expect(opened).toBeGreaterThan(-1);
    expect(h.calls.indexOf('startSync')).toBeGreaterThan(opened);
  });

  it('keeps a new chat started while the list was loading', async () => {
    const draft = { id: 'temp-1', title: 'New Conversation', model: 'm', created_at: '', updated_at: '' } as Conversation;
    useStore.setState({ currentConversation: draft });
    await loadInitialData(null);
    expect(useStore.getState().conversations.map((c) => c.id)).toContain('temp-1');
  });

  it('loads the trash count, except when the trash view itself is the route', async () => {
    await loadInitialData(null);
    h.onSyncStarted?.();
    expect(h.calls).toContain('loadTrashedConversations');
    h.calls = [];
    await loadInitialData({ isTrash: true } as unknown as InitialRoute);
    h.onSyncStarted?.();
    expect(h.calls).not.toContain('loadTrashedConversations');
  });

  it('loads the archive and trash lists only once the first sync has its cursor', async () => {
    // A chat trashed elsewhere between an earlier list load and the sync's
    // cursor was in neither, so the badge stayed stale (Oct 2026)
    await loadInitialData(null);
    expect(h.calls).not.toContain('loadTrashedConversations');
    expect(h.calls).not.toContain('loadArchivedConversations');
    h.onSyncStarted?.();
    expect(h.calls).toContain('loadTrashedConversations');
    expect(h.calls).toContain('loadArchivedConversations');
  });

  it('marks the app ready once the lists have loaded after the first sync', async () => {
    delete document.documentElement.dataset.appReady;
    await loadInitialData(null);
    expect(document.documentElement.dataset.appReady).toBeUndefined();
    h.onSyncStarted?.();
    await vi.waitFor(() => expect(document.documentElement.dataset.appReady).toBe(''));
  });

  it('marks the app ready when loading fails (the error is what it shows)', async () => {
    delete document.documentElement.dataset.appReady;
    h.listError = new Error('down');
    await loadInitialData(null);
    expect(document.documentElement.dataset.appReady).toBe('');
  });

  it('offers a refresh on failure, and still ends loading and re-renders', async () => {
    h.listError = new Error('offline');
    await loadInitialData(null);
    expect(toast.error).toHaveBeenCalledWith(
      'Couldn’t load your chats. Reload the page.',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Refresh' }) })
    );
    expect(h.calls).not.toContain('startSync');
    expect(useStore.getState().isLoading).toBe(false);
    // Text typed during boot gets its send button back; skeletons go
    expect(h.calls).toEqual(['updateSendButtonState', 'renderConversationsList']);
  });
});
