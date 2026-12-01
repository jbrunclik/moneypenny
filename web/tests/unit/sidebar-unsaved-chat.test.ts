/**
 * New Chat is the "no active chat" home state: the unsaved chat gets no
 * sidebar row until its first message saves it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@/state/store';
import { renderConversationsList } from '@/components/Sidebar';
import type { Conversation } from '@/types/api';

function conv(id: string): Conversation {
  return { id, title: id, model: 'm', created_at: '', updated_at: '' } as Conversation;
}

const row = (id: string) => document.querySelector(`[data-conv-id="${id}"]`);

describe('sidebar unsaved chat', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="conversations-list"></div>';
    useStore.setState({ isLoading: false });
  });

  it('does not list the unsaved new chat', () => {
    useStore.setState({ conversations: [conv('temp-1'), conv('saved')], currentConversation: conv('temp-1') });

    renderConversationsList();

    expect(row('temp-1')).toBeNull();
    expect(row('saved')).not.toBeNull();
    expect(document.querySelector('.conversation-item-wrapper.active')).toBeNull();
  });

  it('shows the empty state when the unsaved chat is the only one', () => {
    useStore.setState({ conversations: [conv('temp-1')], currentConversation: conv('temp-1') });

    renderConversationsList();

    expect(document.querySelector('.conversations-empty')).not.toBeNull();
  });

  it('keeps the loading skeleton while the list loads behind an unsaved chat', () => {
    useStore.setState({ conversations: [conv('temp-1')], currentConversation: conv('temp-1'), isLoading: true });

    renderConversationsList();

    expect(document.querySelector('.conversations-loading')).not.toBeNull();
    expect(document.querySelector('.conversations-empty')).toBeNull();
  });

  it('lists the chat once it is saved', () => {
    useStore.setState({ conversations: [conv('real-1')], currentConversation: conv('real-1') });

    renderConversationsList();

    expect(row('real-1')?.classList.contains('active')).toBe(true);
  });
});
