/**
 * A chat that can't be opened says so in its own place: its address and its
 * row in the sidebar stay, and nothing typed can end up in another chat.
 */
import { ApiError } from '../api/http';
import { renderChatHeader } from '../components/ChatHeader';
import { createEmptyState } from '../components/EmptyState';
import { hideInputArea } from '../components/MessageInput';
import { createErrorLine, createPage } from '../components/PageParts';
import { setActiveConversation } from '../components/SidebarNav';
import { setConversationHash } from '../router/deeplink';
import { useStore } from '../state/store';
import { createElement, getElementById } from '../utils/dom';
import { CHAT_ICON } from '../utils/icons';
import { cleanupPreviousConversation } from './conversation-switch';
import { updateConversationCost } from './toolbar';
import { chatName } from '../utils/conversation-title';

/** Gone for good, or someone else's: the server answers both the same. */
const isMissing = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

export function showUnavailableChat(
  conversationId: string,
  error: unknown,
  { onRetry, onNewChat }: { onRetry: () => void; onNewChat: () => void }
): void {
  const list = getElementById<HTMLDivElement>('messages');
  if (!list) return;
  const store = useStore.getState();
  const conv = store.conversations.find((c) => c.id === conversationId);
  const title = conv ? chatName(conv) : 'Chat';

  cleanupPreviousConversation(conversationId);
  store.setCurrentConversation(null);
  setActiveConversation(conversationId);
  setConversationHash(conversationId);
  void updateConversationCost(null);
  renderChatHeader({ title });
  hideInputArea();

  const newChat = createElement('button', { type: 'button', class: 'btn btn-primary btn-sm' }, ['New chat']);
  newChat.addEventListener('click', onNewChat);
  const content = isMissing(error)
    ? createEmptyState({
        icon: CHAT_ICON,
        title: 'This chat isn’t here',
        hint: 'It was deleted, or it belongs to someone else.',
        cta: newChat,
      })
    : createErrorLine('Couldn’t open this chat', 'Check the connection and try again.', onRetry);
  list.replaceChildren(createPage('unavailable-chat', [content]));
}
