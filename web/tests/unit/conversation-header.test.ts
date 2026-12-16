/**
 * Chat header for regular conversations: a temp (unsaved) conversation gets
 * only its title; a saved one gets inline rename and the More menu.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Conversation } from '@/types/api';

type HeaderOptions = { title: string; onRenameCommit?: (title: string) => void; actions?: HTMLElement[] };

const m = vi.hoisted(() => ({
  renderChatHeader: vi.fn<(options: HeaderOptions | null) => void>(),
  renameConversationTo: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/components/ChatHeader', () => ({ renderChatHeader: m.renderChatHeader }));
vi.mock('@/core/conversation-actions', () => ({
  renameConversationTo: m.renameConversationTo,
}));

import { useStore } from '@/state/store';
import { renderChatHeaderForConversation, setChatMenuOpener } from '@/core/conversation-header';

function conv(overrides: Partial<Conversation> = {}): Conversation {
  return { id: 'c1', title: 'Chat', model: 'm', created_at: '', updated_at: '', ...overrides };
}

const lastOptions = (): HeaderOptions => {
  const options = m.renderChatHeader.mock.lastCall?.[0];
  if (!options) throw new Error('header not rendered');
  return options;
};

describe('renderChatHeaderForConversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState(useStore.getInitialState(), true);
  });

  it('gives a temp conversation a plain title without rename or actions', () => {
    renderChatHeaderForConversation(conv({ id: 'temp-1', title: 'New chat' }));
    expect(m.renderChatHeader).toHaveBeenCalledWith({ title: 'New chat' });
  });

  it('gives a saved conversation one More button that opens its menu', () => {
    const open = vi.fn();
    setChatMenuOpener(open);
    renderChatHeaderForConversation(conv());
    expect(lastOptions().title).toBe('Chat');
    expect(lastOptions().actions).toHaveLength(1);
    const more = lastOptions().actions![0]!;
    expect(more.getAttribute('aria-label')).toBe('More chat actions');
    more.click();
    expect(open).toHaveBeenCalledWith('c1');
  });

  it('renames through the inline rename commit', () => {
    renderChatHeaderForConversation(conv());
    lastOptions().onRenameCommit?.('Better title');
    expect(m.renameConversationTo).toHaveBeenCalledWith('c1', 'Better title');
  });
});
