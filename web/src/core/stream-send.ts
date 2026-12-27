/**
 * Streaming send: runs one turn over SSE, from the request through the
 * event loop to resume/recovery when the reader dies.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { chat } from '../api/chat';
import { ApiError } from '../api/http';
import { toast } from '../components/Toast';
import { hideUploadProgress } from '../components/MessageInput';
import type { ClientLocation, FileUpload, SendExtras, StreamEvent } from '../types/api';
import { setStopHandler } from './active-requests';
import { clearInflightStream } from './inflight-streams';
import { confirmDelivery, markSendFailed } from './send-delivery';
import { markStreamForRecovery, clearPendingRecovery, attemptRecovery } from './stream-recovery';
import { handleStreamDone } from './stream-done';
import { processStreamEvent } from './stream-events';
import { mergeExternalChanges } from './remote-merge';
import { hasOpenProposals } from './proposal-sync';
import { answerUnreadSteering } from './steering';
import { dropDeadTurn, handleMissingDoneEvent, offerReplyRetry, tryResumeStream } from './stream-resume';
import {
  cleanupStreamingRequest,
  initStreamingRequest,
  requestServerStop,
  setupStreamLifecycleListeners,
  type StreamingState,
} from './stream-session';

const log = createLogger('messaging');

/** Everything one streaming send needs, threaded through the helpers below. */
interface StreamSend {
  convId: string;
  tempUserMessageId: string;
  hasFiles: boolean;
  state: StreamingState;
}

/**
 * Toggle the uploading state on the optimistic user message so its
 * attachment chips can indicate the in-flight upload.
 */
function setUserMessageUploading(tempUserMessageId: string, uploading: boolean): void {
  const el = document.querySelector(`.message.user[data-message-id="${tempUserMessageId}"]`);
  el?.classList.toggle('uploading', uploading);
}

/**
 * Hide upload progress, reveal the assistant bubble, clear the user
 * bubble's upload state.
 */
function revealAfterUpload(send: StreamSend): void {
  if (!send.hasFiles || send.state.uploadProgressHidden) return;
  hideUploadProgress();
  useStore.getState().setUploadProgress(null);
  send.state.uploadProgressHidden = true;
  send.state.messageEl.classList.remove('awaiting-upload');
  setUserMessageUploading(send.tempUserMessageId, false);
}

/** Drain the live stream, dispatching each event. */
async function consumeStream(send: StreamSend, events: AsyncGenerator<StreamEvent>): Promise<void> {
  const { convId, tempUserMessageId, state } = send;
  let deliveryConfirmed = false;

  for await (const event of events) {
    // First event = server has the message: the send can no longer fail
    if (!deliveryConfirmed) {
      deliveryConfirmed = true;
      confirmDelivery(convId, tempUserMessageId);
    }

    revealAfterUpload(send);

    // Track the journal seq so an interrupted stream can resume from offset
    if (typeof event.seq === 'number') {
      state.lastSeq = event.seq;
    }

    // Handle done event specially (async)
    if (event.type === 'done') {
      state.unansweredSteeringId = event.unanswered_steering_id;
      await handleStreamDone(event, state, convId, tempUserMessageId);
      continue;
    }

    // Another device's turn was running: the server saved this send as
    // steering for it - no reply of our own; follow that one instead
    if (event.type === 'interjected') {
      state.interjectedInto = event.message_id;
      state.serverMessageCount = event.message_count;
      state.messageEl.remove();
      return;
    }

    // Server-side CHAT_TIMEOUT_SECONDS: partial content was saved; let the loop
    // drain and the missing-done path recover the saved message
    if (event.type === 'timeout') {
      log.warn('Stream timed out server-side', { conversationId: convId });
      toast.warning('The reply took too long. Getting what was saved…');
      continue;
    }

    // Process other events
    const result = processStreamEvent(event, state, convId, tempUserMessageId);
    if (result.error) {
      throw result.error;
    }
  }
}

/** The user stopped the stream (initial reader or a resume): terminal. */
function handleUserStop(send: StreamSend, logMessage: string): void {
  log.info(logMessage, { conversationId: send.convId });
  send.state.messageEl.remove();
  toast.info('Reply stopped.');
  // Clear any pending recovery since this was user-initiated
  clearPendingRecovery(send.convId);
}

/** A server-side Stop whose done event never arrived in time. */
function settleUnansweredStop({ convId, tempUserMessageId, state }: StreamSend): void {
  if (state.expectedAssistantMessageId) {
    // The partial is (or will be) saved - keep the bubble; sync replaces it later
    state.messageEl.classList.add('message-incomplete');
  } else {
    // The server never confirmed the message: without Retry and Discard it
    // stayed "sending" for good (a merge confirms it if it landed after all)
    state.messageEl.remove();
    markSendFailed(convId, tempUserMessageId);
  }
  toast.info('Reply stopped.');
  clearPendingRecovery(convId);
}

/**
 * Attempt resume/recovery for network/timeout errors if we have an expected
 * message ID. Returns 'delivered' when the reply was recovered, 'ended'
 * when nothing is left to do (the user stopped it meanwhile, or the turn is
 * dead and Retry was offered), 'failed' otherwise.
 */
async function recoverAfterStreamError(
  send: StreamSend,
  error: unknown
): Promise<'delivered' | 'ended' | 'failed'> {
  const { convId, tempUserMessageId, state } = send;
  if (!state.expectedAssistantMessageId) return 'failed';

  // Resume from the journal first: replays missed events and continues live
  // (resumeViaAbort stays set on a proactive abort: tryResumeStream uses it
  // to tell the aborted main reader apart from a user stop)
  let resumed: boolean | 'dead';
  try {
    resumed = await tryResumeStream(state, convId, tempUserMessageId);
  } catch (resumeError) {
    if (resumeError instanceof Error && resumeError.name === 'AbortError') {
      // User stopped the stream while a resume was in flight
      handleUserStop(send, 'Resume aborted by user');
      return 'ended';
    }
    throw resumeError;
  }
  if (resumed === true) return 'delivered';
  // Nothing was saved and nothing will be: polling for it only kept
  // "The reply is still being written…" up for two minutes (Dec 16 2026)
  if (resumed === 'dead') {
    // The message itself was delivered: re-run the reply, don't fail the send
    dropDeadTurn(state, convId);
    return 'ended';
  }

  const reason = (error instanceof ApiError && error.isTimeout) ? 'timeout' : 'network';
  markStreamForRecovery(convId, state.expectedAssistantMessageId, state.fullContent, reason);

  // Attempt recovery immediately for non-visibility errors. Success means
  // no error shown and nothing thrown (messageSuccessful keeps the local
  // message count in sync - R11)
  const recovered = await attemptRecovery(convId);
  return recovered ? 'delivered' : 'failed';
}

/**
 * The stream failed: stop, resume/recover, or surface the error. Throws when
 * the dispatch level must decide (409 reconcile, auto-retry, failed state).
 */
async function handleStreamFailure(send: StreamSend, error: unknown): Promise<void> {
  const { convId, tempUserMessageId, state } = send;
  if (error instanceof Error && error.name === 'AbortError' && !state.resumeViaAbort) {
    if (state.stopRequested) {
      settleUnansweredStop(send);
      return;
    }
    // Stopped before the server confirmed receipt: surface as a failed
    // send (retry-able); reconciliation resolves it if it actually landed
    markSendFailed(convId, tempUserMessageId);
    handleUserStop(send, 'Stream aborted by user');
    return;
  }
  log.error('Streaming failed', { error, conversationId: convId });

  // The server said the turn failed and nothing streamed: there is nothing
  // to resume or recover (it deleted the empty reply). Running the
  // network-drop path anyway meant ~15s of a Stop button and no bubble,
  // then two toasts - and no way to retry, the chat ending on the user's
  // message. Offer the re-run right away.
  if (state.serverError && !state.fullContent.trim()) {
    state.messageEl.remove();
    clearPendingRecovery(convId);
    offerReplyRetry(convId, error instanceof ApiError ? error.message : undefined);
    return;
  }

  const recovery = await recoverAfterStreamError(send, error);
  if (recovery === 'ended') return;
  if (recovery === 'delivered') {
    state.messageSuccessful = true;
    return;
  }

  // Recovery failed or not possible - show error state
  if (state.fullContent.trim()) {
    state.messageEl.classList.add('message-incomplete');
  } else {
    state.messageEl.remove();
  }

  // 409 means the message actually landed on a previous attempt - always
  // propagate so the dispatch level reconciles instead of marking failed
  if (error instanceof ApiError && error.status === 409) {
    throw error;
  }

  const isCurrentConversation = useStore.getState().currentConversation?.id === convId;
  if (isCurrentConversation) {
    // Propagate: handleSendFailure decides between a silent auto-retry and
    // the failed state. Marking failed HERE flashed the retry/discard
    // buttons for the 2s auto-retry window.
    throw error;
  }

  // Swallowed (user switched away): record the failure so the outbox
  // doesn't lose track of it
  markSendFailed(convId, tempUserMessageId);
}

/** A new send's message id names its turn for a Stop before the server's
 * first event; a re-run sends none. */
function sentMessageId(tempUserMessageId: string, rerunMode?: 'regenerate'): string | undefined {
  return rerunMode ? undefined : tempUserMessageId;
}

/**
 * Send message with streaming response.
 */
export async function sendStreamingMessage(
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
  const hasFiles = files && files.length > 0;
  // The thinking bar goes up before anything is awaited (the location fix)
  const { state, requestId, abortController } = initStreamingRequest(convId, hasFiles);
  if (hasFiles) {
    setUserMessageUploading(tempUserMessageId, true);
    state.uploading = true;
  }
  state.clientMessageId = sentMessageId(tempUserMessageId, rerunMode);
  const send: StreamSend = { convId, tempUserMessageId, hasFiles, state };
  setStopHandler(convId, () => requestServerStop(convId, state));

  // Mark for recovery on mobile background/lock; proactively resume on return
  const cleanupLifecycleListeners = setupStreamLifecycleListeners(state, convId);
  let missed: boolean;

  try {
    const location = await clientLocation;
    const onUploaded = (): void => {
      state.uploading = false;
    };
    await consumeStream(send, chat.stream(convId, message, files, forceTools, abortController, anonymousMode, location, rerunMode ? undefined : tempUserMessageId, rerunMode, extras, onUploaded));

    // Handle stream ending without done event (connection dropped mid-stream)
    // The message may have been saved server-side, so try to recover it
    if (!state.messageSuccessful && !state.interjectedInto) {
      log.warn('Stream ended without done event', {
        conversationId: convId,
        hadContent: state.fullContent.trim() !== '',
      });
      await handleMissingDoneEvent(state, convId, tempUserMessageId);
    }
  } catch (error) {
    await handleStreamFailure(send, error);
  } finally {
    if (state.stopTimer) clearTimeout(state.stopTimer);
    cleanupLifecycleListeners();
    // Safety net: never leave the user bubble pulsing or the assistant
    // bubble hidden if the request died before the first event
    if (hasFiles) {
      setUserMessageUploading(tempUserMessageId, false);
      state.messageEl.classList.remove('awaiting-upload');
    }
    // The turn finished (or its failure was surfaced) in this page - only a
    // page that died mid-stream should resume after reload. Per-conversation:
    // other concurrent streams keep their entries.
    // (only this turn's entry: a newer turn may have registered its own)
    if (state.expectedAssistantMessageId) clearInflightStream(convId, state.expectedAssistantMessageId);
    missed = cleanupStreamingRequest(requestId, convId, state.messageSuccessful, state.serverMessageCount);
  }
  await afterTurn(convId, state, missed);
}

/**
 * After the cleanup (a merge skips a conversation with a turn of its own):
 * render the other device's question in place and follow its reply live -
 * also when it was folded into OUR turn as steering (missed) - re-render
 * cards a typed yes answered on the server, and answer unread steering.
 */
async function afterTurn(convId: string, state: StreamSend['state'], missed: boolean): Promise<void> {
  if (state.interjectedInto || missed || hasOpenProposals(convId)) await mergeExternalChanges(convId);
  if (state.unansweredSteeringId) answerUnreadSteering(convId, state.unansweredSteeringId);
}
