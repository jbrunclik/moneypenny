/**
 * core/library.ts: opening the Library loads every part, one that fails
 * doesn't take the others down, Refresh keeps the place, and a page the user
 * left meanwhile is not drawn.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/api/kv-store', () => ({ kvStore: { getNamespaces: vi.fn(), getKeys: vi.fn(), deleteKey: vi.fn(), clearNamespace: vi.fn() } }));
vi.mock('@/api/memories', () => ({ memories: { listWithLimit: vi.fn(), listDeleted: vi.fn() } }));
vi.mock('@/api/documents', () => ({ documents: { list: vi.fn() } }));
vi.mock('@/api/notes', () => ({ notes: { list: vi.fn() } }));
vi.mock('@/api/projects', () => ({ projects: { deleted: vi.fn(), restore: vi.fn() } }));
vi.mock('@/core/file-actions', () => ({ downloadDocument: vi.fn() }));
vi.mock('@/components/SidebarDrawer', () => ({ closeSidebar: vi.fn() }));
vi.mock('@/components/SidebarNav', () => ({ setActiveConversation: vi.fn() }));
vi.mock('@/components/messages', () => ({
  updateChatTitle: vi.fn(),
  hasActiveStreamingContext: vi.fn(() => false),
  cleanupStreamingContext: vi.fn(),
  cleanupNewerMessagesScrollListener: vi.fn(),
}));
vi.mock('@/components/ModelSelector', () => ({ renderModelDropdown: vi.fn() }));
vi.mock('@/components/WelcomeMessage', () => ({ createWelcomeMessage: vi.fn(() => document.createElement('div')) }));
vi.mock('@/components/MessageInput', () => ({
  ensureInputAreaVisible: vi.fn(),
  hideInputArea: vi.fn(),
  focusMessageInput: vi.fn(),
  shouldAutoFocusInput: vi.fn(() => false),
}));
vi.mock('@/core/toolbar', () => ({ updateConversationCost: vi.fn(), updateAnonymousButtonState: vi.fn() }));
vi.mock('@/router/deeplink', () => ({ clearConversationHash: vi.fn(), setStorageHash: vi.fn() }));
vi.mock('@/utils/thumbnail-blob-urls', () => ({ setCurrentConversationForBlobs: vi.fn() }));

import { documents } from '@/api/documents';
import { notes } from '@/api/notes';
import { kvStore } from '@/api/kv-store';
import { memories } from '@/api/memories';
import { projects } from '@/api/projects';
import { ensureInputAreaVisible, hideInputArea } from '@/components/MessageInput';
import { leaveLibraryView, navigateToLibrary } from '@/core/library';
import { setStorageHash } from '@/router/deeplink';
import { useStore } from '@/state/store';

const MEMORY = { id: 'm1', content: 'likes tea', category: 'fact', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z' };

let messages: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<header id="chat-header"><div class="chat-header-content"></div></header><div id="messages"></div>';
  messages = document.getElementById('messages') as HTMLElement;
  useStore.getState().setActiveView('chat');
  (memories.listWithLimit as Mock).mockResolvedValue({ memories: [MEMORY], limit: 200 });
  (memories.listDeleted as Mock).mockResolvedValue([]);
  (notes.list as Mock).mockResolvedValue({ notes: [], deleted: [], limit: 300 });
  (documents.list as Mock).mockResolvedValue({ documents: [], deleted: [], limit: 50, bytes_used: 0, bytes_limit: 1 });
  (projects.deleted as Mock).mockResolvedValue([]);
  (kvStore.getNamespaces as Mock).mockResolvedValue({ namespaces: [{ namespace: 'fitness', key_count: 1 }] });
});

describe('navigateToLibrary', () => {
  it('shows every part under the Library bar, without a composer', async () => {
    await navigateToLibrary();
    expect(useStore.getState().isStorageView).toBe(true);
    expect(setStorageHash).toHaveBeenCalled();
    expect(hideInputArea).toHaveBeenCalled();
    expect(messages.textContent).toContain('likes tea');
    expect(messages.textContent).toContain('fitness');
    expect(document.querySelectorAll('#chat-header .chat-header-tab')).toHaveLength(4);
  });

  it('a part that fails says so; the others show', async () => {
    (memories.listWithLimit as Mock).mockRejectedValue(new Error('down'));
    await navigateToLibrary();
    expect(messages.textContent).toContain('Memories unavailable');
    expect(messages.textContent).toContain('fitness');
  });

  it('Refresh loads it again and keeps the place', async () => {
    await navigateToLibrary();
    messages.scrollTop = 120;
    (memories.listWithLimit as Mock).mockResolvedValue({ memories: [{ ...MEMORY, content: 'likes coffee' }], limit: 200 });
    document.querySelector<HTMLButtonElement>('.library-refresh')?.click();
    await vi.waitFor(() => expect(messages.textContent).toContain('likes coffee'));
    expect(messages.scrollTop).toBe(120);
  });

  it('is not drawn when the user went elsewhere while it loaded', async () => {
    (memories.listWithLimit as Mock).mockImplementation(() => {
      useStore.getState().startNavigation();
      return Promise.resolve({ memories: [MEMORY], limit: 200 });
    });
    await navigateToLibrary();
    expect(messages.textContent).not.toContain('likes tea');
  });

  it('leaving brings the composer back', async () => {
    await navigateToLibrary();
    leaveLibraryView();
    expect(useStore.getState().isStorageView).toBe(false);
    expect(ensureInputAreaVisible).toHaveBeenCalled();
  });
});
