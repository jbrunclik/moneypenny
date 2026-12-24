/**
 * Opening a chat at one message (a search result, a message's link): which
 * messages load, and what happens when the user moves on before they arrive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Message } from '@/types/api';

const m = vi.hoisted(() => ({
  getMessagesAround: vi.fn(),
  selectConversation: vi.fn(),
  closeSidebar: vi.fn(),
  renderMessages: vi.fn(),
  older: vi.fn(),
  newer: vi.fn(),
  reveal: vi.fn(),
  markRead: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('@/api/conversations', () => ({ conversations: { getMessagesAround: m.getMessagesAround } }));
vi.mock('@/core/conversation', () => ({ selectConversation: m.selectConversation }));
vi.mock('@/components/SidebarDrawer', () => ({ closeSidebar: m.closeSidebar }));
vi.mock('@/components/Toast', () => ({ toast: m.toast }));
vi.mock('@/components/messages', () => ({
  renderMessages: m.renderMessages,
  setupOlderMessagesScrollListener: m.older,
  setupNewerMessagesScrollListener: m.newer,
}));
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => ({ markConversationRead: m.markRead }) }));
vi.mock('@/utils/dom', async (original) => ({
  ...(await original<typeof import('@/utils/dom')>()),
  revealInList: m.reveal,
}));

import { ApiError } from '@/api/http';
import { SEARCH_HIGHLIGHT_DURATION_MS } from '@/config';
import { handleSearchResultClick, openAtMessage } from '@/core/search';
import { useStore } from '@/state/store';

const chat = (id: string): Conversation => ({ id, title: id, model: 'm', created_at: '', updated_at: '' });
const message = (id: string): Message => ({ id, role: 'user', content: id, created_at: '2026-12-01T10:00:00' });
const around = (...ids: string[]) => ({
  messages: ids.map(message),
  pagination: { older_cursor: 'o', newer_cursor: 'n', has_older: true, has_newer: true, total_count: 90 },
});
const bubble = (id: string) => document.querySelector(`[data-message-id="${id}"]`);

/** The chat on screen: its bubbles, in the page's one messages container. */
function show(...ids: string[]): void {
  const list = document.getElementById('messages') ?? document.createElement('div');
  list.id = 'messages';
  list.replaceChildren(
    ...ids.map((id) => {
      const el = document.createElement('div');
      el.className = 'message';
      el.dataset.messageId = id;
      return el;
    })
  );
  document.body.replaceChildren(list);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    run(0);
    return 0;
  });
  m.renderMessages.mockImplementation((messages: Message[]) => show(...messages.map((x) => x.id)));
  useStore.setState({ currentConversation: chat('c1'), streamingConversationId: null });
  show('m1', 'm2');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a message already on screen', () => {
  it('is scrolled to and highlighted for a moment, with nothing loaded', async () => {
    vi.useFakeTimers();
    await openAtMessage('c1', 'm2');

    expect(m.reveal).toHaveBeenCalledWith(bubble('m2'), 'start');
    expect(bubble('m2')?.classList.contains('search-highlight')).toBe(true);
    expect(m.getMessagesAround).not.toHaveBeenCalled();
    expect(m.selectConversation).not.toHaveBeenCalled();

    vi.advanceTimersByTime(SEARCH_HIGHLIGHT_DURATION_MS);
    expect(bubble('m2')?.classList.contains('search-highlight')).toBe(false);
  });
});

describe('a message further back in the chat', () => {
  it('loads the page around it, ready to scroll both ways', async () => {
    m.getMessagesAround.mockResolvedValue(around('m40', 'm41', 'm42'));

    await openAtMessage('c1', 'm41');

    expect(m.renderMessages).toHaveBeenCalledWith(expect.anything(), { skipScrollToBottom: true });
    expect(useStore.getState().getMessages('c1').map((x) => x.id)).toEqual(['m40', 'm41', 'm42']);
    expect(m.older).toHaveBeenCalledWith('c1');
    expect(m.newer).toHaveBeenCalledWith('c1');
    // The chat's whole count, or the next sync shows the rest as unread
    expect(m.markRead).toHaveBeenCalledWith('c1', 90);
    expect(m.reveal).toHaveBeenCalledWith(bubble('m41'), 'start');
  });

  it('only the last of two quick taps moves the chat', async () => {
    let answerFirst: (page: unknown) => void = () => undefined;
    m.getMessagesAround
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(around('m60'));

    const first = openAtMessage('c1', 'm41');
    await openAtMessage('c1', 'm60');
    answerFirst(around('m41'));
    await first;

    expect(m.renderMessages).toHaveBeenCalledTimes(1);
    expect(bubble('m60')).not.toBeNull();
  });

  it('leaves another chat alone when the user has switched meanwhile', async () => {
    m.getMessagesAround.mockImplementation(() => {
      useStore.setState({ currentConversation: chat('c2') });
      return Promise.resolve(around('m41'));
    });

    await openAtMessage('c1', 'm41');

    expect(m.renderMessages).not.toHaveBeenCalled();
    expect(m.reveal).not.toHaveBeenCalled();
  });

  it('says when the message is gone, and when it could not load', async () => {
    m.getMessagesAround.mockRejectedValueOnce(new ApiError('Not found', 404));
    await openAtMessage('c1', 'gone');
    expect(m.toast.info).toHaveBeenCalledWith('That message is no longer in this chat.');

    m.getMessagesAround.mockRejectedValueOnce(new Error('offline'));
    await openAtMessage('c1', 'm41');
    expect(m.toast.error).toHaveBeenCalledTimes(1);
    expect(m.reveal).not.toHaveBeenCalled();
  });
});

describe('while a reply is streaming in the chat', () => {
  it('stays where it is and says why', async () => {
    useStore.setState({ streamingConversationId: 'c1' });

    await openAtMessage('c1', 'm41');

    expect(m.toast.info).toHaveBeenCalledWith('Wait for the reply to finish first.');
    expect(m.getMessagesAround).not.toHaveBeenCalled();
  });
});

describe('a result in another chat', () => {
  it('marks the result, closes the drawer, opens the chat, then goes to the message', async () => {
    m.selectConversation.mockImplementation((id: string) => {
      useStore.setState({ currentConversation: chat(id) });
      show('m7');
      return Promise.resolve();
    });

    await handleSearchResultClick('c2', 'm7', 3);

    expect(useStore.getState().viewedSearchResultId).toBe(3);
    expect(m.closeSidebar).toHaveBeenCalled();
    expect(m.selectConversation).toHaveBeenCalledWith('c2');
    expect(m.reveal).toHaveBeenCalledWith(bubble('m7'), 'start');
  });

  it('a title match opens the chat at its end', async () => {
    await handleSearchResultClick('c2', null, 0);

    expect(m.selectConversation).toHaveBeenCalledWith('c2');
    expect(m.reveal).not.toHaveBeenCalled();
  });
});
