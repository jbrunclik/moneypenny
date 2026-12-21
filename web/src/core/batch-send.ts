/**
 * Batch (non-streaming) send: one request, one complete assistant reply.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { chat } from '../api/chat';
import { conversations } from '../api/conversations';
import { ApiError } from '../api/http';
import {
  addMessageToUI,
  showLoadingIndicator,
  hideLoadingIndicator,
  revealLoadingIndicator,
  updateUserMessageId,
} from '../components/messages';
import { checkScrollButtonVisibility } from '../components/ScrollToBottom';
import { decorateProposals } from '../components/messages/proposal-card';
import { showAnsweredProposals } from '../components/messages/proposal-card';
import {
  showUploadProgress,
  hideUploadProgress,
  updateUploadProgress,
} from '../components/MessageInput';
import { getElementById, isScrolledToBottom } from '../utils/dom';
import type { ChatResponse, ClientLocation, FileUpload, Message, SendExtras } from '../types/api';
import { getSyncManager } from '../sync/SyncManager';
import { updateConversationTitle } from './conversation-actions';
import { updateConversationCost } from './toolbar';
import { notifyTurnFinished } from './attention';
import { hasTrackedRequestFor, trackRequest, untrackRequest } from './active-requests';
import { confirmDelivery, markSendFailed } from './send-delivery';
import { scrollToBatchReply, settleAnchoredReply, settleTurnFor } from './response-scroll';
import { isTurnAnchored, reserveTurnSpace } from '../components/messages/turn-anchor';
import { clearInflightBatch, persistInflightBatch } from './inflight-batches';
import { answerUnreadSteering } from './steering';
import { hasOpenProposals } from './proposal-sync';
import { mergeExternalChanges } from './remote-merge';
import { serverHasMissedMessages } from './stream-session';
import { hasVisibleContent } from './stream-done';

const log = createLogger('messaging');

function hideBatchProgress(): void {
  hideLoadingIndicator();
  hideUploadProgress();
  useStore.getState().setUploadProgress(null);
}

/**
 * Stop pressed: the sent message names the turn (the server stops it at its
 * next checkpoint, or the turn adopts the Stop when it starts) and the batch
 * response brings the stopped reply. A rerun sends no message: no Stop.
 */
function batchStopHandler(convId: string, clientMessageId: string | undefined): (() => boolean) | undefined {
  if (!clientMessageId) return undefined;
  return () => {
    conversations.stop(convId, { clientMessageId }).catch((error: unknown) => {
      log.warn('Batch stop request failed', { conversationId: convId, error });
    });
    return true;
  };
}

/** Track the request and show upload progress or the loading indicator. */
function beginBatchRequest(
  convId: string,
  requestId: string,
  hasFiles: boolean,
  clientMessageId: string | undefined
): void {
  // Like a stream: a poll mid-turn sees our own user message, which must not
  // read as an external update (deferred until the turn ends)
  getSyncManager()?.setConversationStreaming(convId, true);
  const onStop = batchStopHandler(convId, clientMessageId);
  trackRequest(requestId, { conversationId: convId, type: 'batch', ...(onStop ? { onStop } : {}) });

  // Register active request in store for UI restoration on conversation switch
  useStore.getState().setActiveRequest(convId, {
    conversationId: convId,
    type: 'batch',
    stoppable: onStop !== undefined,
  });

  // The loader anchors the turn (send-to-top) with or without files, as a
  // streamed turn's bubble does; while files upload it stays invisible and
  // the send button shows the progress
  if (hasFiles) showUploadProgress();
  showLoadingIndicator(hasFiles);
}

/** The store Message for a batch reply - the same fields a streamed done
 *  carries (only an answer-only turn lacks the reply's id and text). */
export function toAssistantMessage(response: ChatResponse): Message {
  return {
    id: response.id ?? '',
    role: 'assistant',
    content: response.content ?? '',
    sources: response.sources,
    generated_images: response.generated_images,
    files: response.files,
    language: response.language,
    created_at: response.created_at ?? new Date().toISOString(),
    stopped_early: response.stopped_early,
    stop_reason: response.stop_reason,
    annotations: response.annotations,
    grounding: response.grounding,
    research: response.research,
    artifacts: response.artifacts,
    proposals: response.proposals,
    model_fallback: response.model_fallback,
    // A saved reply was priced, so answer feedback may rate it
    ratable: Boolean(response.id),
  };
}

/** Render the reply and scroll to it if the user was following. */
function renderBatchReply(assistantMessage: Message): void {
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (!messagesContainer) return;
  // Re-opening the chat mid-turn reloads its history; once the server has
  // saved the reply, that history already shows it - don't add it twice
  if (messagesContainer.querySelector(`:scope > [data-message-id="${assistantMessage.id}"]`)) return;

  const hasImagesToLoad = assistantMessage.files?.some(
    (f) => f.type.startsWith('image/') && !f.previewUrl
  ) ?? false;

  // Send-to-top: the reply takes over the loader's reserved space in this
  // same task (before any layout read would clamp the position) and the
  // view stays on the turn
  if (isTurnAnchored()) {
    addMessageToUI(assistantMessage, messagesContainer, { animate: true });
    const replyEl = messagesContainer.querySelector<HTMLElement>(`[data-message-id="${assistantMessage.id}"]`);
    if (replyEl) {
      reserveTurnSpace(messagesContainer, replyEl);
      decorateProposals(replyEl, assistantMessage, { live: true });
      settleAnchoredReply(messagesContainer, replyEl);
    }
    return;
  }

  const wasAtBottom = isScrolledToBottom(messagesContainer);
  // Note: We intentionally don't call enableScrollOnImageLoad() here because
  // we're using scroll-to-top-of-message behavior, not scroll-to-bottom.
  // The scroll-on-image-load system is designed for bottom-scrolling.
  addMessageToUI(assistantMessage, messagesContainer, { animate: true });
  // A reply that just arrived: an explicitly requested research run counts down
  const messageEl = messagesContainer.querySelector<HTMLElement>(`[data-message-id="${assistantMessage.id}"]`);
  if (messageEl) decorateProposals(messageEl, assistantMessage, { live: true });

  // Only scroll if user was following (at bottom) - don't hijack scroll if user is browsing history
  if (wasAtBottom) {
    scrollToBatchReply(messagesContainer, assistantMessage.id, hasImagesToLoad);
  } else {
    // User is browsing history - just update scroll button visibility
    requestAnimationFrame(() => {
      checkScrollButtonVisibility();
    });
  }
}

/** A reply arrived: record it, render it (if visible) and settle bookkeeping. */
async function completeBatchTurn(
  convId: string,
  tempUserMessageId: string,
  response: ChatResponse
): Promise<void> {
  // Response received = the user message is persisted server-side
  confirmDelivery(convId, tempUserMessageId);

  // Update user message ID from temp to real ID (for file fetching in lightbox)
  if (response.user_message_id) {
    updateUserMessageId(tempUserMessageId, response.user_message_id);
  }

  // The sync baseline first (the server's exact count), even if the user
  // switched away - returning before it left our own turn as "unread 2"
  const sync = getSyncManager();
  if (response.message_count !== null) {
    sync?.setLocalMessageCount(convId, response.message_count);
  } else {
    sync?.incrementLocalMessageCount(convId, 2);
  }
  sync?.setConversationStreaming(convId, false);

  // A typed answer to a run's card: no reply of its own - the cards turn
  // answered, and the resumed run's report arrives through the agent sync
  if (response.answer_only) {
    hideBatchProgress();
    showAnsweredProposals(response.answered_proposals ?? []);
    notifyTurnFinished();
    return;
  }

  // Nothing to show (e.g. only metadata tool calls): no empty bubble, as streaming
  if (!hasVisibleContent(response)) {
    hideBatchProgress();
    if (useStore.getState().currentConversation?.id === convId) await updateConversationCost(convId);
    notifyTurnFinished();
    return;
  }

  const assistantMessage = toAssistantMessage(response);
  // The store is authoritative for the conversation's messages - record
  // the reply whether or not it gets rendered below
  useStore.getState().appendMessage(convId, assistantMessage);
  // The generated title even if the user switched away (as streaming's
  // completeInBackground): the chat kept "New chat" in the sidebar
  updateConversationTitle(convId, response.title);

  hideBatchProgress();
  // Check if conversation is still current before updating UI
  if (useStore.getState().currentConversation?.id !== convId) {
    // User switched conversations - message is saved to DB, just hide loading
    return;
  }

  renderBatchReply(assistantMessage);

  // Update conversation cost
  await updateConversationCost(convId);

  notifyTurnFinished();
}

/**
 * A failed batch send: rethrows when the caller must act (409 reconciliation,
 * auto-retry or the failed state); returns when the user has switched away
 * and the failure is only recorded.
 */
function handleBatchSendError(error: unknown, convId: string, tempUserMessageId: string): void {
  hideBatchProgress();
  // A dropped connection may be the page going away (reload, iOS killing
  // the PWA) - the fetch rejects before unload. Keep the entry for the next
  // load; it reconciles against the server either way.
  const dropped = error instanceof ApiError && (error.isNetworkError || error.isTimeout);
  if (!dropped) clearInflightBatch(convId, tempUserMessageId);

  // 409 = delivered by a previous attempt; propagate for reconciliation
  if (error instanceof ApiError && error.status === 409) {
    throw error;
  }

  // Check if conversation is still current before showing errors
  if (useStore.getState().currentConversation?.id !== convId) {
    // User switched conversations - swallow the error but record the
    // failure so the outbox doesn't lose track of it
    markSendFailed(convId, tempUserMessageId);
    return;
  }

  // Propagate: handleSendFailure decides between auto-retry and failed state
  throw error;
}

/** Release the conversation's per-turn state; a failed turn ends here too (no-op after completeBatchTurn). */
function endBatchTurn(convId: string): void {
  getSyncManager()?.setConversationStreaming(convId, false);
  settleTurnFor(convId);
  useStore.getState().removeActiveRequest(convId);
  // Ensure upload progress is hidden (safety net)
  hideUploadProgress();
  useStore.getState().setUploadProgress(null);
}

/**
 * Send message with batch response.
 */
export async function sendBatchMessage(
  convId: string,
  message: string,
  files: FileUpload[],
  forceTools: string[],
  tempUserMessageId: string,
  anonymousMode: boolean,
  clientLocation: ClientLocation | null | Promise<ClientLocation | null> = null,
  rerunMode?: 'regenerate',
  extras: SendExtras = {}
): Promise<void> {
  const requestId = `batch-${convId}-${Date.now()}`;
  const hasFiles = files && files.length > 0;
  beginBatchRequest(convId, requestId, hasFiles, rerunMode ? undefined : tempUserMessageId);
  // Survives the page: a reload mid-turn waits for this message's reply
  if (!rerunMode) persistInflightBatch(convId, tempUserMessageId);

  try {
    // Pass progress callback for requests with files
    const onUploadProgress = hasFiles ? (progress: number) => {
      updateUploadProgress(progress);
      useStore.getState().setUploadProgress(progress);
      if (progress >= 100) revealLoadingIndicator();
    } : undefined;

    // Awaited after the loading indicator is up (beginBatchRequest)
    const location = await clientLocation;
    const response = await chat.sendBatch(convId, message, files, forceTools, onUploadProgress, anonymousMode, location, rerunMode ? undefined : tempUserMessageId, rerunMode, extras);
    log.info('Batch response received', { conversationId: convId, messageId: response.id });

    // The turn is over the moment the response is in: release the active
    // request NOW, not in the finally after the cost/title bookkeeping below.
    // While it stayed set, a message sent in that window (a fast follow-up,
    // or an E2E loop) was routed to /chat/interject - queued into a turn that
    // had already finished, so it was stored but never answered.
    untrackRequest(requestId);
    useStore.getState().removeActiveRequest(convId);
    clearInflightBatch(convId, tempUserMessageId);

    // Before completeBatchTurn takes the server's count as the baseline: another
    // device's question the server folded into this turn as steering (as streaming)
    const missed = serverHasMissedMessages(convId, true, response.message_count ?? undefined);
    await completeBatchTurn(convId, tempUserMessageId, response);
    if (response.unanswered_steering_id) answerUnreadSteering(convId, response.unanswered_steering_id);
    // Cards a typed yes answered on the server re-render (proposal-sync.ts)
    if (missed || hasOpenProposals(convId)) void mergeExternalChanges(convId);
  } catch (error) {
    handleBatchSendError(error, convId, tempUserMessageId);
  } finally {
    untrackRequest(requestId);
    // A newer turn already started in this conversation (a follow-up sent
    // during the cost fetch above): the per-conversation state is its now
    if (!hasTrackedRequestFor(convId)) {
      endBatchTurn(convId);
    }
  }
}
