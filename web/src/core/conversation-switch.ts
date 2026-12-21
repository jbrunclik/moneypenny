/**
 * Switching the main area to a conversation: tear down the previous
 * conversation's listeners/streaming UI, render the new one, restore any
 * in-flight request, and refresh composer/toolbar/sidebar state.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { followRemoteStream, offerLostReplyRetry, resumeInflightStreamIfAny } from './stream-resume';
import { readInflightStream } from './inflight-streams';
import { resumeInflightBatchIfAny } from './batch-resume';
import { renderConversationsList, setActiveConversation, closeSidebar } from '../components/Sidebar';
import {
  renderMessages,
  updateChatTitle,
  setupOlderMessagesScrollListener,
  cleanupNewerMessagesScrollListener,
  cleanupOlderMessagesScrollListener,
  showLoadingIndicator,
  restoreStreamingMessage,
  hasActiveStreamingContext,
  getStreamingContextConversationId,
  cleanupStreamingContext,
  getStreamingMessageElement,
} from '../components/messages';
import { addLiveArtifact } from '../components/messages/artifacts';
import {
  focusMessageInput,
  ensureInputAreaVisible,
  flushComposerDraft,
  hideInputArea,
  restoreDraftForConversation,
  shouldAutoFocusInput,
} from '../components/MessageInput';
import { renderModelDropdown } from '../components/ModelSelector';
import { getElementById } from '../utils/dom';
import { enableScrollOnImageLoad } from '../components/messages/image-load-scroll';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import { setConversationHash } from '../router/deeplink';
import type { Conversation } from '../types/api';
import { getSyncManager } from '../sync/SyncManager';
import { renderChatHeader } from '../components/ChatHeader';
import { isTempConversation } from '../utils/conversation-id';
import { renderAgentHeader } from './agent-header';
import { renderChatHeaderForConversation } from './conversation-header';
import { updateConversationCost, updateAnonymousButtonState } from './toolbar';
import { chatName } from '../utils/conversation-title';

const log = createLogger('conversation');

/**
 * What the agent chat's header does, set at startup
 * (core/startup/navigation.ts): the agents view opens conversations, so it
 * sits above this module and cannot be imported here (F1).
 */
interface AgentHeaderActions {
  openAgents: () => Promise<void>;
  editAgent: (agentId: string) => Promise<void>;
  runAgent: (agentId: string) => Promise<void>;
  /** Where a built-in agent is set up */
  openSettings: () => Promise<void>;
}
// UI-local (F2): injected by startup (F1)
let agentHeaderActions: AgentHeaderActions | null = null;

export function setAgentHeaderActions(actions: AgentHeaderActions): void {
  agentHeaderActions = actions;
}

function headerActions(): AgentHeaderActions | null {
  if (!agentHeaderActions) log.debug('Agent header actions not set');
  return agentHeaderActions;
}

/**
 * Clean up per-conversation listeners and streaming UI left over from the
 * previously shown conversation. Every chat screen calls it before showing
 * the next chat (`convId`: that chat, or the screen's loading stand-in).
 */
export function cleanupPreviousConversation(convId: string): void {
  // A draft still waiting on its debounce belongs to the chat being left
  flushComposerDraft();

  // Clean up blob URLs from the previous conversation to prevent memory leaks
  // This must happen before we set the new conversation ID
  setCurrentConversationForBlobs(convId);

  // Clean up newer messages scroll listener from previous conversation
  // This must happen before setting up listeners for the new conversation
  cleanupNewerMessagesScrollListener();
  cleanupOlderMessagesScrollListener();

  // Clean up streaming context only if switching to a DIFFERENT conversation
  // If switching back to the streaming conversation, we want to restore the UI state instead
  const streamingConvId = getStreamingContextConversationId();
  if (hasActiveStreamingContext() && streamingConvId !== convId) {
    log.debug('Cleaning up streaming context from different conversation', {
      streamingConvId,
      targetConvId: convId
    });
    cleanupStreamingContext();
  }
}

/**
 * An agent's chat has its own header: back to Agents, Run now, and Edit in its
 * menu. Its name and whether it can be edited come from the job list.
 */
function renderAgentHeaderIfAgent(conv: Conversation): void {
  const jobId = conv.job_id;
  if (!conv.is_agent || !jobId) return;
  const job = useStore.getState().commandCenterData?.jobs.find((j) => j.id === jobId);
  const edit = async (): Promise<void> => {
    const actions = headerActions();
    if (job?.system_type) return actions?.openSettings();
    await actions?.editAgent(jobId);
    // It may have a new name now
    if (useStore.getState().currentConversation?.id === conv.id) renderAgentHeaderIfAgent(conv);
  };
  renderAgentHeader(job?.title ?? conv.title.replace(/^Agent: /, ''), {
    onBack: () => {
      void headerActions()
        ?.openAgents()
        .catch((error: unknown) => log.error('Failed to open agents', { error }));
    },
    onRun: () => void headerActions()?.runAgent(jobId),
    onEdit: () => void edit(),
    builtIn: !!job?.system_type,
  });
}

/**
 * Check if there's an active request for this conversation and restore UI state
 */
function restoreActiveRequestUi(conv: Conversation): void {
  const convId = conv.id;
  const activeRequest = useStore.getState().getActiveRequest(convId);
  if (!activeRequest) return;
  log.debug('Restoring active request UI', { conversationId: convId, type: activeRequest.type });
  // Switched back as the stream ended: the server saved the reply (the history
  // just rendered shows it) before this client handled done. A restored bubble
  // would show it twice; done finalizes the detached original instead.
  const replyId = activeRequest.assistantMessageId;
  if (replyId && conv.messages?.some((m) => m.id === replyId)) {
    log.debug('Reply already in the history - not restoring the bubble', { conversationId: convId });
    return;
  }
  if (activeRequest.type === 'stream') {
    // Restore streaming message UI with accumulated content
    // The element is tracked in Messages.ts via currentStreamingContext
    restoreStreamingMessage(
      convId,
      activeRequest.content || '',
      activeRequest.thinkingState
    );
    // Artifacts the turn made while this conversation was not shown
    const streamingEl = getStreamingMessageElement(convId);
    if (streamingEl) {
      for (const ref of activeRequest.artifacts ?? []) addLiveArtifact(streamingEl, ref);
    }
  } else if (activeRequest.type === 'batch') {
    // Show loading indicator for batch requests
    showLoadingIndicator();
  }
}

/**
 * Composer, toolbar and sidebar state after the conversation is shown.
 */
function refreshChromeAfterSwitch(conv: Conversation, totalMessageCount?: number): void {
  renderModelDropdown();
  closeSidebar();

  // The What's new chat is read-only: no composer. Elsewhere the input is
  // shown (defensive fix for races when navigating between views)
  // read-only-chat also hides Regenerate and Continue (messages.css)
  document.body.classList.toggle('read-only-chat', !!conv.is_whats_new);
  if (conv.is_whats_new) {
    hideInputArea();
  } else {
    ensureInputAreaVisible();
    if (shouldAutoFocusInput()) focusMessageInput();
  }

  // Update anonymous button state for the new conversation
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, useStore.getState().getAnonymousMode(conv.id));
  }

  // Update conversation cost
  void updateConversationCost(conv.id);

  // Mark conversation as read in sync manager and re-render sidebar to clear badge
  // Use totalMessageCount if provided (from pagination), otherwise fall back to messages.length
  // This is critical for correct sync behavior: using messages.length when pagination is active
  // would set localMessageCount too low, causing false "new messages available" banners
  const messageCount = totalMessageCount ?? conv.messages?.length ?? 0;
  getSyncManager()?.markConversationRead(conv.id, messageCount);
  renderConversationsList();
}

/**
 * Opening a conversation another device is streaming into: follow its reply
 * live (the server reports it - the empty placeholder itself is filtered
 * from responses), unless this device owns that turn (a reload resumes it
 * via resumeInflightStreamIfAny).
 */
function followRemoteStreamOnOpen(conv: Conversation): void {
  if (!conv.streaming_message_id || readInflightStream(conv.id)) return;
  // Opening the chat: anchor the turn like a send (the open's own scroll to
  // the bottom hasn't landed yet, so "is the reader at the bottom" is moot)
  void followRemoteStream(conv.id, conv.streaming_message_id, { anchor: true });
}

/**
 * Show the turn still running in a chat just opened - this tab's own, one a
 * reload cut off, another device's - or offer to retry a dead one.
 */
function showTurnInFlight(conv: Conversation): void {
  restoreActiveRequestUi(conv);
  // If the page died mid-stream in this conversation, resume from the journal.
  // MUST run after the active-request restore above: the resume registers an
  // active request of its own, and running first would make the restore path
  // immediately re-create a competing bubble for it (the resume bails out when
  // an active request already exists, so the two paths are mutually exclusive).
  void resumeInflightStreamIfAny(conv.id, conv.streaming_message_id);
  followRemoteStreamOnOpen(conv);
  // A turn that died before this open (past the resume window): offer the retry
  offerLostReplyRetry(conv);
  // Same for a batch turn: wait for its reply instead of showing none
  void resumeInflightBatchIfAny(conv.id, conv.messages || []);
}

/**
 * What opening any chat does once its history is rendered, on every screen
 * (a plain chat, a program, the planner - each draws its own page around
 * the chat, see chat-screens.spec.ts): its draft back in the composer, the
 * turn still running in it, its failed sends going again, older messages
 * paged in on scroll (from the store's pagination). `conv` carries
 * the load's messages, already through reconcileOutboxWithServer, and the
 * open response's `streaming_message_id` / `lost_reply` (LiveTurnFields).
 */
export function completeChatOpen(conv: Conversation): void {
  restoreDraftForConversation(conv.id);
  showTurnInFlight(conv);
  if (isTempConversation(conv.id)) return;
  setupOlderMessagesScrollListener(conv.id);
  // Its failed sends go again (outbox-resend.ts listens; an event, not an
  // import: the send pipeline imports this module)
  document.dispatchEvent(new CustomEvent('conversation:opened', { detail: { convId: conv.id } }));
}

/**
 * Switch to a conversation and update UI.
 */
export function switchToConversation(conv: Conversation, totalMessageCount?: number): void {
  log.debug('Switching to conversation', { conversationId: conv.id, title: conv.title, totalMessageCount });
  cleanupPreviousConversation(conv.id);

  useStore.getState().setCurrentConversation(conv);
  setActiveConversation(conv.id);
  updateChatTitle(chatName(conv));

  // Regular conversations get the shared chat header; agent conversations
  // keep their sticky in-messages header (hide the regular one)
  if (conv.is_agent) {
    renderChatHeader(null);
  } else {
    renderChatHeaderForConversation(conv);
  }

  // Update URL hash for deep linking (skips temp conversations automatically)
  setConversationHash(conv.id);

  // Enable scroll-to-bottom for images that load after initial render
  enableScrollOnImageLoad();

  renderMessages(conv.messages || []);

  renderAgentHeaderIfAgent(conv);

  completeChatOpen(conv);

  refreshChromeAfterSwitch(conv, totalMessageCount);
}
