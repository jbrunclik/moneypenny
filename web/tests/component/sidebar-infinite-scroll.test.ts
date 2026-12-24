/**
 * Scrolling near the bottom of the sidebar loads the next page of the list on
 * screen - chats, archive or trash - and of no other (the chat list's listener
 * used to stay on under the archive, the trash and the search results).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), listArchived: vi.fn(), listTrash: vi.fn() }));
vi.mock('@/api/conversations', () => ({ conversations: api, messages: {} }));

import { renderConversationsList } from '@/components/Sidebar';
import { INFINITE_SCROLL_DEBOUNCE_MS } from '@/config';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

function conv(id: string): Conversation {
  return { id, title: id, model: 'm', created_at: '', updated_at: '2026-01-01T00:00:00Z' };
}

const more = { next_cursor: 'c', has_more: true, total_count: 60 };

async function scrollToBottom(): Promise<void> {
  document.getElementById('conversations-list')!.dispatchEvent(new Event('scroll'));
  await vi.advanceTimersByTimeAsync(INFINITE_SCROLL_DEBOUNCE_MS + 1);
}

function loads(): Record<string, number> {
  return {
    chats: api.list.mock.calls.length,
    archive: api.listArchived.mock.calls.length,
    trash: api.listTrash.mock.calls.length,
  };
}

describe('sidebar infinite scroll', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="conversations-list"></div>';
    useStore.setState(useStore.getInitialState(), true);
    for (const call of Object.values(api)) {
      call.mockReset();
      call.mockResolvedValue({ conversations: [], pagination: more });
    }
    const store = useStore.getState();
    store.appendConversations([conv('chat')], more);
    store.appendArchivedConversations([conv('archived')], more);
    store.appendTrashedConversations([conv('trashed')], more);
    renderConversationsList();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads more chats once per scroll, however often the list re-rendered', async () => {
    renderConversationsList();
    await scrollToBottom();
    expect(loads()).toEqual({ chats: 1, archive: 0, trash: 0 });
  });

  it('loads only the archive while the archive is open', async () => {
    useStore.getState().setIsArchiveView(true);
    renderConversationsList();
    await scrollToBottom();
    expect(loads()).toEqual({ chats: 0, archive: 1, trash: 0 });
  });

  it('loads only the trash while the trash is open, and chats again after it', async () => {
    useStore.getState().setIsTrashView(true);
    renderConversationsList();
    await scrollToBottom();
    expect(loads()).toEqual({ chats: 0, archive: 0, trash: 1 });

    useStore.getState().setIsTrashView(false);
    renderConversationsList();
    await scrollToBottom();
    expect(loads()).toEqual({ chats: 1, archive: 0, trash: 1 });
  });

  it('loads nothing under the search results', async () => {
    useStore.getState().setSearchQuery('x');
    useStore.getState().activateSearch();
    renderConversationsList();
    await scrollToBottom();
    expect(loads()).toEqual({ chats: 0, archive: 0, trash: 0 });
  });
});
