/**
 * Conversation and message actions: delete (one or in bulk), rename, auto-title, pin.
 */

import { useStore } from '../state/store';
import { getSyncManager } from '../sync/SyncManager';
import { createLogger } from '../utils/logger';
import { conversations, messages } from '../api/conversations';
import { toast } from '../components/Toast';
import { showConfirm, showPrompt } from '../components/Modal';
import { renderConversationsList } from '../components/Sidebar';
import { renderMessages, updateChatTitle } from '../components/messages';
import { clearConversationHash } from '../router/deeplink';
import { DEFAULT_CONVERSATION_TITLE, type Conversation } from '../types/api';
import { TRASH_RETENTION_DAYS } from '../config';
import { MS_PER_DAY } from '../constants';
import { renderChatHeader } from '../components/ChatHeader';
import { updateConversationCost } from './toolbar';
import { isTempConversation } from '../utils/conversation-id';
import { chatName, quotedName } from '../utils/conversation-title';
import { loadTrashedConversations, restoreConversation, restoreConversations } from './trash';
import { buildBulkTrashRequest, selectedLoadedIds } from '../state/slices/selection';
import { renderSelectionChrome } from '../components/SidebarSelection';

const log = createLogger('conversation');

/**
 * Remove conversations from the UI; clears the open chat if it was one of them.
 */
export function removeConversationsFromUI(ids: string[]): void {
  const store = useStore.getState();
  store.removeConversations(ids);
  store.removeSearchResults(ids);
  renderConversationsList();

  const currentId = store.currentConversation?.id;
  if (currentId && ids.includes(currentId)) {
    store.setCurrentConversation(null);
    renderMessages([]);
    updateChatTitle(DEFAULT_CONVERSATION_TITLE);
    renderChatHeader(null);
    // The mobile cost chip lives in the persistent mobile header (not the
    // re-rendered chat header) - clear it or the deleted conversation's
    // cost lingers on the welcome screen
    void updateConversationCost(null);
    // Clear the hash since conversation no longer exists
    clearConversationHash();
  }
}

/** Remove one conversation from the UI (see removeConversationsFromUI). */
function removeConversationFromUI(convId: string): void {
  removeConversationsFromUI([convId]);
}

/** The chat, from whichever list has it. */
function chatOf(convId: string): Conversation | undefined {
  const { conversations: rows, archivedConversations, currentConversation } = useStore.getState();
  return [...rows, ...archivedConversations, ...(currentConversation ? [currentConversation] : [])].find((c) => c.id === convId);
}

/**
 * Delete a conversation: moves it to the trash (restorable for
 * TRASH_RETENTION_DAYS), with an Undo toast.
 */
export async function deleteConversation(convId: string): Promise<void> {
  const until = new Date(Date.now() + TRASH_RETENTION_DAYS * MS_PER_DAY);
  const confirmed = await showConfirm({
    title: 'Move chat to trash?',
    subject: chatName(chatOf(convId)),
    message: ` can be restored from the trash until ${until.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}. After that it is deleted for good.`,
    confirmLabel: 'Move to trash',
    cancelLabel: 'Cancel',
    // Reversible, so red words, not the red button; that one is for the
    // permanent delete from the trash
    quiet: true,
  });

  if (!confirmed) return;

  // For temp conversations, just remove locally (no API call needed)
  if (isTempConversation(convId)) {
    removeConversationFromUI(convId);
    return;
  }

  // Archived rows are tracked by list membership (main-list rows carry no
  // flag). An open chat in neither loaded list (an older archived chat
  // opened from search) falls back to currentConversation, which carries it.
  const store = useStore.getState();
  const archivedConv = store.archivedConversations.find((c) => c.id === convId);
  const current = store.currentConversation?.id === convId ? store.currentConversation : undefined;
  const found = archivedConv ?? store.conversations.find((c) => c.id === convId) ?? current;
  const isArchived = archivedConv !== undefined || found?.archived === true;
  const conv = found ? { ...found, archived: isArchived } : undefined;

  const name = quotedName(chatOf(convId));

  try {
    getSyncManager()?.noteLocalChange(convId);
    await conversations.delete(convId);
    // Again once it's committed: a poll started during the request may
    // already see (or not yet see) the write - skip it either way
    getSyncManager()?.noteLocalChange(convId);

    // Into the trash store before the re-render below, so the menu badge
    // counts it. purge_at is a local estimate; opening the trash view
    // reloads the server's value.
    if (conv) {
      const deletedAt = new Date();
      const purgeAt = new Date(deletedAt.getTime() + TRASH_RETENTION_DAYS * MS_PER_DAY);
      store.addTrashedConversation({
        ...conv,
        deleted_at: deletedAt.toISOString(),
        purge_at: purgeAt.toISOString(),
      });
    }
    if (archivedConv) {
      store.removeArchivedConversation(convId);
    }
    // Also clears the open chat when it was the deleted one (archived or not)
    removeConversationFromUI(convId);
    toast.success(`${name} moved to the trash.`, {
      action: { label: 'Undo', onClick: () => void restoreConversation(convId, conv) },
    });
  } catch (error) {
    log.error('Failed to delete conversation', { error, conversationId: convId });
    toast.error('Couldn’t move the chat to the trash. Try again.');
  }
}

const chatsLabel = (n: number): string => (n === 1 ? '1 chat' : `${n} chats`);

/**
 * Bulk delete: move the sidebar selection to the trash in one request, no
 * confirm (it is restorable), one Undo for the batch. Like single delete,
 * rows leave only once the server confirms; on failure the selection stays.
 */
export async function bulkDeleteConversations(): Promise<void> {
  const store = useStore.getState();
  if (store.isBulkDeleting) return;

  const body = buildBulkTrashRequest(store);
  const loadedIds = selectedLoadedIds(store);
  const tempIds = loadedIds.filter((id) => isTempConversation(id));
  const snapshot = store.conversations.filter(
    (c) => loadedIds.includes(c.id) && !isTempConversation(c.id)
  );
  const sync = getSyncManager();

  store.setBulkDeleting(true);
  renderSelectionChrome();
  try {
    let trashedIds: string[] = [];
    if (body) {
      loadedIds.forEach((id) => sync?.noteLocalChange(id));
      trashedIds = await conversations.bulkTrash(body);
      // Again once it's committed (see deleteConversation)
      trashedIds.forEach((id) => sync?.noteLocalChange(id));
    }
    store.endSelection();
    removeConversationsFromUI([...trashedIds, ...tempIds]);
    if (body) void loadTrashedConversations();

    const count = trashedIds.length + tempIds.length;
    if (count === 0) return;
    const restorable = snapshot.filter((c) => trashedIds.includes(c.id));
    const undo = { label: 'Undo', onClick: () => void restoreConversations(trashedIds, restorable) };
    toast.success(`${chatsLabel(count)} moved to the trash.`, trashedIds.length ? { action: undo } : {});
  } catch (error) {
    log.error('Failed to bulk delete conversations', { error });
    toast.error('Couldn’t move the chats to the trash. Try again.');
  } finally {
    useStore.getState().setBulkDeleting(false);
    renderSelectionChrome();
  }
}

/**
 * Delete a message.
 */
export async function deleteMessage(messageId: string): Promise<void> {
  const confirmed = await showConfirm({
    title: 'Delete message?',
    message: 'It is deleted for good.',
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel',
    danger: true,
  });

  if (!confirmed) return;

  try {
    await messages.delete(messageId);
    // Remove the message element from the DOM
    const messageEl = document.querySelector(`.message[data-message-id="${messageId}"]`);
    if (messageEl) {
      messageEl.remove();
    }
    // ...and from the store, with the sync baseline: left there, the change
    // log's echo of our own delete looked like a message vanished on another
    // device and forced a full re-render (scroll jump)
    const convId = useStore.getState().currentConversation?.id;
    if (convId) {
      useStore.getState().removeMessage(convId, messageId);
      getSyncManager()?.incrementLocalMessageCount(convId, -1);
    }
    toast.success('Message deleted.');
  } catch (error) {
    log.error('Failed to delete message', { error, messageId });
    toast.error('Couldn’t delete the message. Try again.');
  }
}

/**
 * Rename a conversation.
 */
export async function renameConversation(convId: string): Promise<void> {
  const store = useStore.getState();
  const conv = store.conversations.find(c => c.id === convId)
    || store.archivedConversations.find(c => c.id === convId);

  if (!conv) {
    log.warn('Conversation not found for rename', { conversationId: convId });
    return;
  }

  const currentTitle = conv.title || DEFAULT_CONVERSATION_TITLE;

  const newTitle = await showPrompt({
    title: 'Rename chat',
    message: 'Name',
    defaultValue: currentTitle,
    placeholder: 'Chat name',
    confirmLabel: 'Rename',
    cancelLabel: 'Cancel',
  });

  // User cancelled or entered empty string
  if (!newTitle || newTitle.trim() === '') {
    return;
  }

  await renameConversationTo(convId, newTitle);
}

/**
 * The trimmed new title, or null when there is nothing to rename: empty, no
 * change, or too long (backend accepts 1-200 chars; that one is reported).
 */
function validRenameTitle(currentTitle: string, newTitle: string): string | null {
  const trimmedTitle = newTitle.trim();
  if (!trimmedTitle || trimmedTitle === currentTitle) {
    return null;
  }
  if (trimmedTitle.length > 200) {
    toast.error('That name is too long. 200 characters is the most.');
    return null;
  }
  return trimmedTitle;
}

/** Show a stored rename: the open chat's title, the sidebar, a toast. */
function showRenamedTitle(isCurrent: boolean, title: string): void {
  if (isCurrent) {
    updateChatTitle(chatName({ title }));
  }
  renderConversationsList();
  toast.success('Chat renamed.');
}

/**
 * Rename a conversation to a specific title (no prompt).
 * Used by the prompt flow above and the chat header inline rename.
 */
export async function renameConversationTo(convId: string, newTitle: string): Promise<void> {
  const store = useStore.getState();
  const conv = store.conversations.find(c => c.id === convId)
    || store.archivedConversations.find(c => c.id === convId);

  if (!conv) {
    log.warn('Conversation not found for rename', { conversationId: convId });
    return;
  }

  const isArchived = store.archivedConversations.some(c => c.id === convId);
  const trimmedTitle = validRenameTitle(conv.title || DEFAULT_CONVERSATION_TITLE, newTitle);
  if (trimmedTitle === null) {
    return;
  }

  // For temp conversations, just update locally (no API call needed)
  if (isTempConversation(convId)) {
    store.updateConversation(convId, { title: trimmedTitle });
    showRenamedTitle(store.currentConversation?.id === convId, trimmedTitle);
    return;
  }

  try {
    getSyncManager()?.noteLocalChange(convId);
    await conversations.update(convId, { title: trimmedTitle });
    // Again once it's committed: a poll started during the request may
    // already see (or not yet see) the write - skip it either way
    getSyncManager()?.noteLocalChange(convId);

    // Update local state
    if (isArchived) {
      store.updateArchivedConversation(convId, { title: trimmedTitle });
    } else {
      store.updateConversation(convId, { title: trimmedTitle });
    }

    // Read after the request: the user may have opened another one meanwhile
    showRenamedTitle(useStore.getState().currentConversation?.id === convId, trimmedTitle);
  } catch (error) {
    log.error('Failed to rename conversation', { error, conversationId: convId });
    toast.error('Couldn’t rename the chat. Try again.');
  }
}

/**
 * Update conversation title after first message (auto-generated by backend).
 * Title is included in the response from both batch and streaming endpoints.
 */
export function updateConversationTitle(convId: string, title?: string | null): void {
  if (!title) return;

  const store = useStore.getState();
  // THIS conversation's title decides (not the open one's: a background
  // turn's generated title was dropped, or written into another chat's
  // header). Only an untitled conversation is auto-titled.
  const conv =
    store.conversations.find((c) => c.id === convId) ??
    (store.currentConversation?.id === convId ? store.currentConversation : undefined);
  if (conv && conv.title !== DEFAULT_CONVERSATION_TITLE) return;
  getSyncManager()?.noteLocalChange(convId);
  store.updateConversation(convId, { title });
  if (store.currentConversation?.id === convId) updateChatTitle(chatName({ ...conv, title }));
  renderConversationsList();
}

/**
 * Pin or unpin a conversation (sidebar ordering).
 */
export async function togglePinConversation(convId: string): Promise<void> {
  if (isTempConversation(convId)) return;

  const store = useStore.getState();
  const conv = store.conversations.find((c) => c.id === convId);
  if (!conv) return;

  const nextPinned = !conv.pinned;
  try {
    if (nextPinned) {
      getSyncManager()?.noteLocalChange(convId);
      await conversations.pin(convId);
      // Again once it's committed: a poll started during the request may
      // already see (or not yet see) the write - skip it either way
      getSyncManager()?.noteLocalChange(convId);
    } else {
      getSyncManager()?.noteLocalChange(convId);
      await conversations.unpin(convId);
      // Again once it's committed: a poll started during the request may
      // already see (or not yet see) the write - skip it either way
      getSyncManager()?.noteLocalChange(convId);
    }
  } catch (error) {
    log.error('Failed to toggle pin', { error, conversationId: convId });
    toast.error(nextPinned ? 'Couldn’t pin the chat. Try again.' : 'Couldn’t unpin the chat. Try again.');
    return;
  }

  store.updateConversation(convId, { pinned: nextPinned });
  renderConversationsList();
}
