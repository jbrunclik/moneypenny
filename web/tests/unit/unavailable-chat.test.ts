/**
 * A chat that can't be opened says so in its own place.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/http';
import { showUnavailableChat } from '@/core/unavailable-chat';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

vi.mock('@/core/toolbar', () => ({ updateConversationCost: vi.fn() }));
vi.mock('@/core/conversation-switch', () => ({ cleanupPreviousConversation: vi.fn() }));

const actions = { onRetry: vi.fn(), onNewChat: vi.fn() };
const list = (): HTMLElement => document.getElementById('messages')!;

beforeEach(() => {
  document.body.innerHTML = '<div id="messages"><p>the chat before</p></div><div class="input-area"></div>';
  useStore.setState({ currentConversation: { id: 'other' } as Conversation });
  vi.clearAllMocks();
});

describe('showUnavailableChat', () => {
  it('a missing chat: says so, offers a new one, and leaves nothing to type into', () => {
    showUnavailableChat('gone', new ApiError('Not found', 404), actions);
    expect(list().textContent).toContain('This chat isn’t here');
    expect(list().textContent).not.toContain('the chat before');
    expect(document.querySelector('.input-area')!.classList.contains('hidden')).toBe(true);
    expect(useStore.getState().currentConversation).toBeNull();
    expect(location.hash).toBe('#/conversations/gone');
    list().querySelector('button')!.click();
    expect(actions.onNewChat).toHaveBeenCalledTimes(1);
  });

  it('any other failure offers Retry', () => {
    showUnavailableChat('c1', new TypeError('Failed to fetch'), actions);
    expect(list().textContent).toContain('Couldn’t open this chat');
    list().querySelector('button')!.click();
    expect(actions.onRetry).toHaveBeenCalledTimes(1);
  });
});
