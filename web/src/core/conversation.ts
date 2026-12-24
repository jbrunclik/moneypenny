/**
 * Conversation selection: temp IDs, the pending-load race guard, and
 * selecting/creating conversations. Rendering a switch lives in
 * conversation-switch.ts, CRUD actions in conversation-actions.ts, archive
 * in archive.ts, deep links in conversation-deeplink.ts, the chat header
 * in conversation-header.ts.
 */

import { renderChatHeader } from '../components/ChatHeader';
import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { jobs } from '../api/jobs';
import { conversations } from '../api/conversations';
import { toast } from '../components/Toast';
import { reconcileOutboxWithServer } from './outbox';
import { renderConversationsList } from '../components/Sidebar';
import { setActiveConversation, setPlannerActive } from '../components/SidebarNav';
import { closeSidebar } from '../components/SidebarDrawer';
import {
  renderMessages,
  showConversationLoader,
  hideConversationLoader,
  updateChatTitle,
  cleanupOlderMessagesScrollListener,
  cleanupNewerMessagesScrollListener,
} from '../components/messages';
import {
  beginDraftForLoadingConversation,
  endDraftForLoadingConversation,
  flushComposerDraft,
  focusMessageInput,
  ensureInputAreaVisible,
  restoreDraftForConversation,
  shouldAutoFocusInput,
  updateSendButtonState,
} from '../components/MessageInput';
import { renderModelDropdown } from '../components/ModelSelector';
import { getElementById } from '../utils/dom';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import { pushEmptyHash } from '../router/deeplink';
import { DEFAULT_CONVERSATION_TITLE } from '../types/api';
import type { Conversation, ConversationDetailResponse, Message } from '../types/api';
import { renderChatHeaderForConversation } from './conversation-header';
import { switchToConversation } from './conversation-switch';
import { showUnavailableChat } from './unavailable-chat';
import { updateConversationCost, updateAnonymousButtonState } from './toolbar';
import { leaveLibraryView } from './library';
import { isTempConversation, projectDraftKey } from '../utils/conversation-id';
import { chatName } from '../utils/conversation-title';

const log = createLogger('conversation');

// Track the most recently requested conversation ID to handle race conditions
// When user clicks a conversation, we store its ID. If they click another
// conversation before the first loads, we update this. When an API call completes,
// we check if it matches - if not, the user navigated away and we should cancel.
// UI-local (F2): a request-race token for the latest switch
let pendingConversationId: string | null = null;

/**
 * Get the pending conversation ID (for race condition checks).
 */
export function getPendingConversationId(): string | null {
  return pendingConversationId;
}

/**
 * Set the pending conversation ID.
 */
export function setPendingConversationId(id: string | null): void {
  pendingConversationId = id;
}

/**
 * Find an existing empty, untitled, non-archived, non-agent conversation
 * that New Chat can reuse instead of creating another one - in the same
 * place (the main list, or that project). The unsaved chat comes first: it
 * has no row, so New Chat is the only way back to a draft typed there.
 */
export function findReusableEmptyConversation(
  conversationList: Conversation[],
  projectId: string | null = null,
): Conversation | null {
  const empty = conversationList.filter((c) => {
    if (c.title !== DEFAULT_CONVERSATION_TITLE || c.archived || c.is_agent) return false;
    if ((c.project_id ?? null) !== projectId) return false;
    return c.messageCount === 0 || (c.messageCount === undefined && c.messages?.length === 0);
  });
  return empty.find((c) => isTempConversation(c.id)) ?? empty[0] ?? null;
}

/**
 * Build the store's Conversation from a detail response, with the
 * outbox-reconciled message list.
 */
export function toConversation(
  response: ConversationDetailResponse,
  mergedMessages: Message[],
): Conversation {
  return {
    id: response.id,
    title: response.title,
    model: response.model,
    created_at: response.created_at,
    updated_at: response.updated_at,
    messages: mergedMessages,
    is_agent: response.is_agent,
    job_id: response.job_id,
    is_whats_new: response.is_whats_new,
    has_pending_approval: response.has_pending_approval,
    archived: response.archived,
    project_id: response.project_id,
    streaming_message_id: response.streaming_message_id,
    lost_reply: response.lost_reply,
  };
}

/**
 * Mark an agent's messages as viewed on the server and refresh the
 * command center so unread badges clear. Fire-and-forget: reading the
 * conversation must never block on this.
 */
export function markAgentViewedAndRefresh(agentId: string): void {
  jobs.markViewed(agentId)
    .then(() => jobs.overview())
    .then((data) => {
      useStore.getState().setCommandCenterData(data);
    })
    .catch((err) => {
      log.warn('Failed to mark agent as viewed', { agentId, error: err });
    });
}

/**
 * Agent bookkeeping shared by every path that opens a conversation
 * (selectConversation AND the deep-link loader used by push-notification
 * taps): reset the server-side unread state.
 * Skipping this on any open path leaves last_viewed_at stale, so the
 * unread badge persists on every device.
 */
function trackViewedAgentConversation(
  response: { is_agent?: boolean; job_id?: string | null }
): void {
  if (response.is_agent && response.job_id) markAgentViewedAndRefresh(response.job_id);
}

/**
 * How to leave the feature views that open conversations themselves, set at
 * startup (core/startup/navigation.ts): they sit above this module and
 * cannot be imported here (F1). Each leaves its view for a conversation.
 */
interface ViewLeavers {
  agents: () => void;
  sports: () => void;
  language: () => void;
  project: () => void;
}
// UI-local (F2): injected by startup (F1)
let viewLeavers: ViewLeavers | null = null;

export function setViewLeavers(leavers: ViewLeavers): void {
  viewLeavers = leavers;
}

function leaveView(view: keyof ViewLeavers): void {
  if (!viewLeavers) {
    log.debug('View leavers not set', { view });
    return;
  }
  viewLeavers[view]();
}

/**
 * Re-opens the screen that shows the open chat inside a page of its own (a
 * program, the planner), set at startup like the leavers. Returns false
 * when an ordinary chat is open. A reload there must re-open that page:
 * the ordinary path swapped it for the plain chat view and its address
 * (Dec 2026, once program chats got other devices' edits merged).
 */
// UI-local (F2): injected by startup (F1)
let reopenOwnScreen: (() => boolean) | null = null;

export function setScreenReopener(reopen: () => boolean): void {
  reopenOwnScreen = reopen;
}

/**
 * Leave any special view (planner, agents, storage, sports, language) before a
 * conversation takes over the main area.
 */
function leaveSpecialViewsForChat(): void {
  const store = useStore.getState();
  if (store.isPlannerView) {
    setPlannerActive(false);
  }
  if (store.isAgentsView) {
    leaveView('agents');
  }
  if (store.isStorageView) {
    leaveLibraryView(false);
  }
  if (store.isSportsView) {
    leaveView('sports');
  }
  if (store.isLanguageView) {
    leaveView('language');
  }
  if (store.isProjectView) {
    leaveView('project');
  }
  store.setActiveView('chat');
}

/**
 * Select a conversation.
 *
 * Uses the navigation token pattern for race condition prevention:
 * 1. Call startNavigation() to get a token before async operations
 * 2. After async completes, check isNavigationValid(token) before rendering
 * 3. If invalid, another navigation started - abort without rendering
 */
export async function selectConversation(convId: string): Promise<void> {
  const store = useStore.getState();

  // Get navigation token to detect if user navigates to planner/agents during load
  // This supplements pendingConversationId which only tracks conversation-to-conversation
  // See docs/features/agents.md section "Routing Race Condition Prevention"
  const navToken = store.startNavigation();

  // Leave any special view before switching to a conversation
  leaveSpecialViewsForChat();

  // For temp conversations, just switch to them locally (no API call needed)
  if (isTempConversation(convId)) {
    const conv = store.conversations.find((c) => c.id === convId);
    if (conv) {
      pendingConversationId = convId;
      switchToConversation(conv);
      pendingConversationId = null;
    }
    return;
  }

  // Track that we're trying to load this conversation
  // If user clicks another conversation before this loads, pendingConversationId will change
  pendingConversationId = convId;

  store.setLoading(true);
  showConversationLoader();
  // The tapped row is the open chat from the tap on, not once it arrives
  setActiveConversation(convId);
  renderChatHeader({ title: chatName(store.conversations.find((c) => c.id === convId)) });
  beginDraftForLoadingConversation(convId);

  try {
    const response = await conversations.get(convId);

    // IMPORTANT: Check if the user is still trying to view this conversation
    // During the API call, the user might have clicked "New Chat" or selected
    // a different conversation. If so, we should NOT switch to this conversation
    // as it would overwrite the current view with stale data.
    //
    // We check two things:
    // 1. pendingConversationId - detects conversation-to-conversation navigation
    // 2. navigation token - detects navigation to planner/agents (generic pattern)
    //
    // The navigation token pattern works for any new screens:
    // - Each navigation call increments the token
    // - If token changed, another navigation started → cancel
    if (pendingConversationId !== convId || !useStore.getState().isNavigationValid(navToken)) {
      log.debug('Conversation selection cancelled - user navigated away', {
        requestedId: convId,
        pendingId: pendingConversationId,
        navToken,
      });
      // Don't hide loader - another navigation may need it
      return;
    }

    // Safe to hide loader now - this navigation will proceed
    hideConversationLoader();
    showLoadedConversation(convId, response);
  } catch (error) {
    log.error('Failed to load conversation', { error, conversationId: convId });
    hideConversationLoader();
    // The user may be elsewhere by now
    if (pendingConversationId !== convId || !useStore.getState().isNavigationValid(navToken)) return;
    showUnavailableChat(convId, error, {
      onRetry: () => void selectConversation(convId),
      onNewChat: () => createConversation(),
    });
  } finally {
    store.setLoading(false);
    endDraftForLoadingConversation(convId);
    // Text typed during the load set the button while isLoading was true
    updateSendButtonState();
  }
}

/** Store a freshly fetched conversation and switch to it (a selection, a deep link). */
export function showLoadedConversation(convId: string, response: ConversationDetailResponse): void {
  const store = useStore.getState();

  // Merge in unconfirmed outbox sends (pending/failed) before storing:
  // this is what makes a lost send reappear with a retry affordance
  const mergedMessages = reconcileOutboxWithServer(convId, response.messages);

  // Store messages and pagination in the per-conversation Maps
  store.setMessages(convId, mergedMessages, response.message_pagination);

  // Anonymous mode is persisted server-side; adopt it so a reload does not
  // silently drop the conversation back to memory-enabled.
  // Adopted both ways: only ever setting it true left a mode turned off on
  // another device "on" here, and the next send re-enabled it server-side
  store.setAnonymousMode(convId, Boolean(response.anonymous_mode));

  // Mark agent conversation as viewed to reset unread count
  // Also track the agent for sync purposes
  trackViewedAgentConversation(response);

  // Pass total message count from pagination for correct sync behavior
  switchToConversation(toConversation(response, mergedMessages), response.message_pagination.total_count);
}

/**
 * Reuse an existing empty conversation instead of piling up untitled ones.
 * Returns true when one was found (and selected unless already shown).
 */
function reuseEmptyConversation(projectId: string | null, carryFrom: string | null): boolean {
  const store = useStore.getState();
  const reusable = findReusableEmptyConversation(store.conversations, projectId);
  if (!reusable) return false;
  if (carryFrom) carryProjectDraft(carryFrom, reusable.id);
  const inSpecialView =
    store.isPlannerView ||
    store.isAgentsView ||
    store.isStorageView ||
    store.isSportsView ||
    store.isLanguageView ||
    store.isProjectView;
  const alreadyViewingIt = store.currentConversation?.id === reusable.id && !inSpecialView;
  if (alreadyViewingIt) {
    // Already home: still close the mobile sidebar, or New Chat looks dead
    closeSidebar();
  } else {
    void selectConversation(reusable.id);
  }
  return true;
}

/**
 * Text typed on a project's page moves into the chat New Chat opens there,
 * replacing that chat's own (stale) draft; the page's slot is emptied.
 */
function carryProjectDraft(projectId: string, toConvId: string): void {
  const store = useStore.getState();
  const slot = projectDraftKey(projectId);
  const text = store.getConversationDraft(slot);
  if (!text) return;
  store.setConversationDraft(toConvId, text);
  store.setConversationDraft(slot, '');
}

/**
 * Remove the place's empty unsaved (temp) chats: a fresh one replaces them.
 * One holding a draft stays - New Chat is the way back to that text.
 */
function dropUnsavedChats(projectId: string | null): void {
  const store = useStore.getState();
  for (const conv of store.conversations) {
    const empty = (conv.messageCount ?? conv.messages?.length ?? 0) === 0;
    const hasDraft = store.getConversationDraft(conv.id) !== '';
    if (isTempConversation(conv.id) && empty && !hasDraft && (conv.project_id ?? null) === projectId) {
      store.removeConversation(conv.id);
    }
  }
}

/** Add a local-only conversation with a temp ID and make it current. */
function addTempConversation(projectId: string | null): { conv: Conversation; pendingAnonymous: boolean } {
  const store = useStore.getState();
  const tempId = `temp-${Date.now()}`;
  const now = new Date().toISOString();

  // Use pending model if set, otherwise default model
  const model = store.pendingModel || store.defaultModel;

  // Clear cost display for new conversation
  void updateConversationCost(null);
  const conv = {
    id: tempId,
    title: DEFAULT_CONVERSATION_TITLE,
    model,
    created_at: now,
    updated_at: now,
    messages: [],
    // Saved into this project with its first message
    project_id: projectId,
  };

  store.addConversation(conv);
  store.setCurrentConversation(conv);
  // Clear pending model since it's now used
  store.setPendingModel(null);

  // Apply pending anonymous mode to the new conversation, then clear it (not
  // to a chat in a project: an anonymous chat is never in one)
  const pendingAnonymous = store.pendingAnonymousMode && projectId === null;
  if (pendingAnonymous) {
    store.setAnonymousMode(tempId, true);
  }
  store.setPendingAnonymousMode(false);
  return { conv, pendingAnonymous };
}

/**
 * Re-fetch the currently open conversation and re-render it.
 * Used by the remote merge (history rewritten elsewhere) and by notification taps
 * that target the already-open conversation.
 */
export async function reloadCurrentConversation(conversationId: string): Promise<void> {
  if (isTempConversation(conversationId)) return;
  if (useStore.getState().currentConversation?.id === conversationId && reopenOwnScreen?.()) return;

  try {
    const response = await conversations.get(conversationId);

    // Check if user switched away during API call
    const currentConv = useStore.getState().currentConversation;
    if (currentConv?.id !== conversationId) {
      log.debug('Reload cancelled - user switched away', {
        requestedId: conversationId,
        currentId: currentConv?.id,
      });
      return;
    }

    // The same path as opening it: merges unconfirmed outbox sends (a
    // separate copy here dropped pending/failed bubbles), adopts anonymous
    // mode, and keeps archived / agent context and the id of a reply still
    // streaming elsewhere (followed live)
    showLoadedConversation(conversationId, response);

    // The newly arrived messages are now on screen - mark them viewed so
    // the unread badge clears (daily briefing reuses one conversation)
    if (response.is_agent && response.job_id) {
      markAgentViewedAndRefresh(response.job_id);
    }
  } catch (error) {
    log.error('Failed to reload conversation', { error, conversationId });
    toast.error('Couldn’t reload the chat.');
  }
}

/**
 * Create a new conversation (local only - saved to DB on first message).
 * `forSend`: a send needs a chat right now - always a fresh one, made
 * synchronously (reuse switches in asynchronously), and no welcome, which
 * the message being sent would replace at once.
 */
export function createConversation(
  projectId: string | null = null,
  options: { forSend?: boolean } = {}
): void {
  const { forSend = false } = options;
  log.debug('Creating new conversation', { projectId, forSend });

  // A navigation of its own, like a switch: a view still loading (planner,
  // agents, sports...) checks its token and must not render over the new chat
  useStore.getState().startNavigation();

  // Save the outgoing owner's pending keystrokes before anything changes owner
  flushComposerDraft();

  // Text typed on the project's page goes with the chat it starts
  const carryFrom = useStore.getState().isProjectView ? projectId : null;

  // An empty chat in the same place (main list or this project) is reused;
  // a send that needs a chat now replaces the place's unsaved one instead
  if (forSend) {
    dropUnsavedChats(projectId);
  } else if (reuseEmptyConversation(projectId, carryFrom)) {
    return;
  }

  // Leave any special view before creating new conversation
  leaveSpecialViewsForChat();

  // Clear any pending conversation load - user clicked "New Chat"
  pendingConversationId = null;

  // Clean up scroll listeners from previous conversation to prevent them from
  // loading messages after we switch to the new conversation
  cleanupOlderMessagesScrollListener();
  cleanupNewerMessagesScrollListener();

  // Clean up blob URLs from the previous conversation to prevent memory leaks
  setCurrentConversationForBlobs(null);

  const { conv, pendingAnonymous } = addTempConversation(projectId);
  if (carryFrom) carryProjectDraft(carryFrom, conv.id);

  renderConversationsList();
  setActiveConversation(conv.id);
  updateChatTitle(chatName(conv));
  renderChatHeaderForConversation(conv);
  renderMessages([], { welcome: !forSend });
  renderModelDropdown();
  closeSidebar();

  // Fresh conversation, fresh (empty) composer draft
  restoreDraftForConversation(conv.id);

  // Ensure input area is visible (defensive fix for race conditions
  // when navigating between agents/planner/conversation views); a new chat
  // is never read-only
  document.body.classList.remove('read-only-chat');
  ensureInputAreaVisible();

  if (shouldAutoFocusInput()) {
    focusMessageInput();
  }

  // Update anonymous button state (reflects pending state that was just applied)
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, pendingAnonymous);
  }

  // Push empty hash to history so back button works (navigates to previous conversation)
  // The real hash will be set when the conversation is persisted
  pushEmptyHash();
}
