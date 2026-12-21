/**
 * Back to the chat from a page of its own (agents, library, a project, the
 * planner, a program): the steps every page's leaver shares. Each leaver
 * does its own first (its active flag, watchers, quick actions), then this.
 */

import { renderChatHeader } from '../components/ChatHeader';
import { updateChatTitle } from '../components/messages';
import { ensureInputAreaVisible, focusMessageInput, shouldAutoFocusInput } from '../components/MessageInput';
import { renderModelDropdown } from '../components/ModelSelector';
import { createWelcomeMessage } from '../components/WelcomeMessage';
import { clearConversationHash } from '../router/deeplink';
import { useStore } from '../state/store';
import { DEFAULT_CONVERSATION_TITLE } from '../types/api';
import { getElementById } from '../utils/dom';
import { updateAnonymousButtonState, updateConversationCost } from './toolbar';

/**
 * The chat view again, the composer shown and the anonymous button at the
 * next chat's setting. With `toStartPage` (not when a chat opens next, which
 * draws its own) the open chat is cleared to the welcome page.
 */
export function returnToChat(toStartPage: boolean): void {
  const store = useStore.getState();
  store.setActiveView('chat');
  ensureInputAreaVisible();
  const anonymousButton = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousButton) updateAnonymousButtonState(anonymousButton, store.pendingAnonymousMode);
  if (!toStartPage) return;
  clearConversationHash();
  store.setCurrentConversation(null);
  updateChatTitle(DEFAULT_CONVERSATION_TITLE);
  renderModelDropdown();
  void updateConversationCost(null);
  renderChatHeader(null);
  getElementById<HTMLDivElement>('messages')?.replaceChildren(createWelcomeMessage());
  if (shouldAutoFocusInput()) focusMessageInput();
}
