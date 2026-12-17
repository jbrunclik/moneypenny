/**
 * Chat header for regular (non-agent) conversations: inline rename and the
 * More button, which opens the same menu as the chat's sidebar row.
 */

import { useStore } from '../state/store';
import type { Conversation } from '../types/api';
import { renderChatHeader } from '../components/ChatHeader';
import { createIconButton, MORE_ICON } from '../utils/icons';
import { renameConversationTo } from './conversation-actions';
import { isTempConversation } from '../utils/conversation-id';
import { chatName } from '../utils/conversation-title';

// UI-local (F2): injected by startup (F1: the menu's actions sit above this module)
let openChatMenu: ((conversationId: string) => void) | null = null;

export function setChatMenuOpener(open: (conversationId: string) => void): void {
  openChatMenu = open;
}

function moreButton(convId: string): HTMLElement {
  const button = createIconButton(
    {
      type: 'button',
      class: 'btn-icon chat-header-more',
      'aria-label': 'More chat actions',
      title: 'More chat actions',
      'aria-haspopup': 'menu',
    },
    MORE_ICON
  );
  button.addEventListener('click', () => openChatMenu?.(convId));
  return button;
}

/**
 * Render the chat header for a regular (non-agent) conversation.
 * Temp conversations get a plain header (no rename/actions until persisted).
 */
export function renderChatHeaderForConversation(conv: Conversation): void {
  const project = projectLink(conv);
  if (isTempConversation(conv.id)) {
    renderChatHeader({ title: chatName(conv), project });
    return;
  }
  renderChatHeader({
    title: chatName(conv),
    onRenameCommit: (newTitle) => void renameConversationTo(conv.id, newTitle),
    actions: [moreButton(conv.id)],
    project,
  });
}

/** A link to the chat's project page (the hash route opens it). */
function projectLink(conv: Conversation): { name: string; href: string } | undefined {
  const projectId =
    conv.project_id ?? useStore.getState().conversations.find((c) => c.id === conv.id)?.project_id;
  const project = projectId ? useStore.getState().projects.find((p) => p.id === projectId) : undefined;
  return project ? { name: project.name, href: `#/projects/${project.id}` } : undefined;
}
