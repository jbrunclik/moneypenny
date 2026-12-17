/** A link to one message of a chat. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initReplyLinks, linkedMessageId, messageLink } from '@/core/reply-link';
import { parseHash } from '@/router/deeplink';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

afterEach(() => vi.unstubAllGlobals());

describe('reply links', () => {
  it('names the chat and the message, and the router opens the chat', () => {
    const { hash } = new URL(messageLink('c-1', 'm-1'));
    expect(linkedMessageId(hash)).toBe('m-1');
    expect(parseHash(hash)).toEqual({ type: 'conversation', conversationId: 'c-1' });
  });

  it('an ordinary chat address names no message', () => {
    expect(linkedMessageId('#/conversations/c-1')).toBeNull();
    expect(linkedMessageId('#/new?message=m-1')).toBeNull();
  });

  it("the menu's Copy link copies it", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    useStore.setState({ currentConversation: { id: 'c-1' } as Conversation });
    initReplyLinks();
    document.dispatchEvent(new CustomEvent('message:copy-link', { detail: { messageId: 'm-1' } }));
    expect(writeText).toHaveBeenCalledWith(messageLink('c-1', 'm-1'));
  });
});
