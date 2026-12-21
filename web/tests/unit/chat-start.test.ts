/**
 * Unit tests for returnToChat: the steps every page's leaver shares.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  updateChatTitle: vi.fn(),
  renderChatHeader: vi.fn(),
  renderModelDropdown: vi.fn(),
  updateConversationCost: vi.fn(() => Promise.resolve()),
  updateAnonymousButtonState: vi.fn(),
  clearConversationHash: vi.fn(),
  ensureInputAreaVisible: vi.fn(),
  focusMessageInput: vi.fn(),
}));

vi.mock('@/components/ChatHeader', () => ({ renderChatHeader: h.renderChatHeader }));
vi.mock('@/components/messages', () => ({ updateChatTitle: h.updateChatTitle }));
vi.mock('@/components/MessageInput', () => ({
  ensureInputAreaVisible: h.ensureInputAreaVisible,
  focusMessageInput: h.focusMessageInput,
  shouldAutoFocusInput: () => true,
}));
vi.mock('@/components/ModelSelector', () => ({ renderModelDropdown: h.renderModelDropdown }));
vi.mock('@/components/WelcomeMessage', () => ({
  createWelcomeMessage: () => {
    const el = document.createElement('div');
    el.className = 'welcome';
    return el;
  },
}));
vi.mock('@/router/deeplink', () => ({ clearConversationHash: h.clearConversationHash }));
vi.mock('@/core/toolbar', () => ({
  updateAnonymousButtonState: h.updateAnonymousButtonState,
  updateConversationCost: h.updateConversationCost,
}));

import { returnToChat } from '@/core/chat-start';
import { useStore } from '@/state/store';
import { DEFAULT_CONVERSATION_TITLE } from '@/types/api';
import type { Conversation } from '@/types/api';

const messages = () => document.getElementById('messages') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<button id="anonymous-btn"></button><div id="messages"><p>old page</p></div>';
  useStore.getState().setActiveView('agents');
  useStore.setState({ pendingAnonymousMode: true });
  useStore.getState().setCurrentConversation({ id: 'c1', title: 'A chat' } as Conversation);
});

describe('returnToChat', () => {
  it('to the start page: the chat view, cleared to the welcome page', () => {
    returnToChat(true);

    const state = useStore.getState();
    expect(state.isAgentsView).toBe(false);
    expect(state.currentConversation).toBeNull();
    expect(h.ensureInputAreaVisible).toHaveBeenCalled();
    expect(h.updateAnonymousButtonState).toHaveBeenCalledWith(document.getElementById('anonymous-btn'), true);
    expect(h.clearConversationHash).toHaveBeenCalled();
    expect(h.updateChatTitle).toHaveBeenCalledWith(DEFAULT_CONVERSATION_TITLE);
    expect(h.renderChatHeader).toHaveBeenCalledWith(null);
    expect(h.updateConversationCost).toHaveBeenCalledWith(null);
    expect(messages().querySelector('.welcome')).not.toBeNull();
    expect(h.focusMessageInput).toHaveBeenCalled();
  });

  it('with a chat opening next: the chat view, and the page left for that chat to draw', () => {
    returnToChat(false);

    const state = useStore.getState();
    expect(state.isAgentsView).toBe(false);
    expect(state.currentConversation?.id).toBe('c1');
    expect(h.ensureInputAreaVisible).toHaveBeenCalled();
    expect(h.clearConversationHash).not.toHaveBeenCalled();
    expect(messages().textContent).toBe('old page');
  });
});
