/**
 * A link to one message of a chat: `#/conversations/<id>?message=<id>` opens
 * the chat at that message. Only its owner can open it, like the chat.
 */
import { toast } from '../components/Toast';
import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';

const log = createLogger('reply-link');

const LINKED_MESSAGE = /^#\/conversations\/[^/?]+\?message=([a-zA-Z0-9-]+)$/;

/** The message the address points at, or null. */
export function linkedMessageId(hash: string = window.location.hash): string | null {
  return hash.match(LINKED_MESSAGE)?.[1] ?? null;
}

export function messageLink(conversationId: string, messageId: string): string {
  return `${window.location.origin}${window.location.pathname}#/conversations/${conversationId}?message=${messageId}`;
}

async function copyMessageLink(messageId: string): Promise<void> {
  const conversationId = useStore.getState().currentConversation?.id;
  if (!conversationId) return;
  try {
    await navigator.clipboard.writeText(messageLink(conversationId, messageId));
    toast.success('Link copied.');
  } catch (error) {
    log.error('Failed to copy a message link', { error });
    toast.error('Couldn’t copy the link.');
  }
}

/** The message menu's Copy link (components/messages/actions.ts). */
export function initReplyLinks(): void {
  document.addEventListener('message:copy-link', (event) => {
    void copyMessageLink((event as CustomEvent<{ messageId: string }>).detail.messageId);
  });
}
