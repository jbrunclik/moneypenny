/**
 * Active request tracking: the abort handles of in-flight sends, per request.
 *
 * The store's activeRequests map holds the UI-facing snapshot (content,
 * thinking trace) for restoring a conversation; this module owns the
 * AbortControllers the stop button and logout act on.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { clearAllInflightStreams } from './inflight-streams';
import { clearAllInflightBatches } from './inflight-batches';

const log = createLogger('messaging');

// Track active requests per conversation to allow continuation when switching
export interface ActiveRequest {
  conversationId: string;
  type: 'stream' | 'batch';
  abortController?: AbortController;
  /** Graceful stop (server-side); returns false when it cannot, so Stop aborts instead */
  onStop?: () => boolean;
}

const activeRequests = new Map<string, ActiveRequest>();

export function trackRequest(requestId: string, request: ActiveRequest): void {
  activeRequests.set(requestId, request);
}

export function untrackRequest(requestId: string): void {
  activeRequests.delete(requestId);
}

/** Whether any request for this conversation is still in flight. */
export function hasTrackedRequestFor(convId: string): boolean {
  return [...activeRequests.values()].some((r) => r.conversationId === convId);
}

/**
 * Abort a streaming request for a conversation.
 * Called when user clicks the stop button.
 * Returns true if a request was found and aborted.
 */
export function abortStreamingRequest(convId: string): boolean {
  for (const [requestId, request] of activeRequests.entries()) {
    if (request.conversationId === convId && request.type === 'stream' && request.abortController) {
      log.info('Aborting streaming request', { conversationId: convId, requestId });
      request.abortController.abort();
      return true;
    }
  }
  return false;
}

/**
 * Abort every in-flight request and drop the persisted resume entries.
 * Called on logout: readers must not keep writing into a logged-out UI,
 * and a different account on this browser must not try to resume the
 * previous user's turns.
 */
export function abortAllStreamingRequests(): void {
  for (const [requestId, request] of activeRequests.entries()) {
    request.abortController?.abort();
    activeRequests.delete(requestId);
  }
  clearAllInflightStreams();
  clearAllInflightBatches();
}

/**
 * Handle stop button click - stop the current turn on the server (a stream's
 * or a batch turn's), or abort the stream's reader when the server cannot.
 * This is passed to MessageInput as the onStop callback.
 */
export function handleStopStreaming(): void {
  const currentConvId = useStore.getState().currentConversation?.id;
  if (currentConvId) {
    const live = [...activeRequests.values()].find(
      (r) => r.conversationId === currentConvId && (r.type === 'stream' || r.onStop)
    );
    if (live?.onStop?.()) {
      // Until the done event clears the request, Stop shows "Stopping…"
      const request = useStore.getState().getActiveRequest(currentConvId);
      if (request) useStore.getState().setActiveRequest(currentConvId, { ...request, stopping: true });
      return;
    }
    const aborted = abortStreamingRequest(currentConvId);
    if (!aborted) {
      log.warn('No streaming request found to abort', { conversationId: currentConvId });
    }
  }
}

/** Give the conversation's live stream a graceful-stop handler (server-side stop). */
export function setStopHandler(convId: string, handler: () => boolean): void {
  for (const request of activeRequests.values()) {
    if (request.conversationId === convId && request.type === 'stream') {
      request.onStop = handler;
    }
  }
}

/**
 * Point the conversation's tracked stream request at a new controller so the
 * stop button (handleStopStreaming) aborts the reader that is actually live.
 */
export function swapAbortController(convId: string, controller: AbortController): void {
  for (const request of activeRequests.values()) {
    if (request.conversationId === convId && request.type === 'stream') {
      request.abortController = controller;
    }
  }
}
