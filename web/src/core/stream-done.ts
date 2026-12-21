/**
 * Completion of a streamed turn: the terminal `done` event finalizes the
 * streaming bubble, records the reply in the store and settles scroll,
 * title and cost.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import {
  appendStoppedEarlyNote,
  updateStreamingMessage,
  finalizeStreamingMessage,
  getStreamingMessageElement,
  updateUserMessageId,
} from '../components/messages';
import { getElementById } from '../utils/dom';
import type { Message, StreamDoneEvent } from '../types/api';
import { decorateArtifacts } from '../components/messages/artifacts';
import { decorateGrounding } from '../components/messages/grounding';
import { showModelFallbackNote } from '../components/messages/model-fallback-note';
import { finishResearchMessage } from '../components/messages/research-progress';
import { decorateProposals, showAnsweredProposals } from '../components/messages/proposal-card';
import { updateConversationTitle } from './conversation-actions';
import { updateConversationCost } from './toolbar';
import { clearPendingRecovery } from './stream-recovery';
import type { StreamingState } from './stream-session';
import { handleImageScrollAfterMessage, settleAnchoredReply } from './response-scroll';
import { isTurnAnchored, finishTurn } from '../components/messages/turn-anchor';

const log = createLogger('messaging');

/** The done event's notes on how the reply ended: stopped early, stopped by
 *  the user, or written by the backup model. */
function replyNotes(event: StreamDoneEvent): Pick<Message, 'stopped_early' | 'stop_reason' | 'model_fallback'> {
  return {
    ...(event.stopped_early !== undefined && { stopped_early: event.stopped_early }),
    ...(event.stop_reason !== undefined && { stop_reason: event.stop_reason }),
    ...(event.model_fallback !== undefined && { model_fallback: event.model_fallback }),
  };
}

/**
 * The store Message for a completed streamed reply - the same data the
 * finalized bubble renders. The server's saved content wins; the streamed
 * text covers a done event that carries none.
 */
export function assistantMessageFromDone(event: StreamDoneEvent, streamedContent: string): Message {
  return {
    id: event.id ?? '',
    role: 'assistant',
    content: event.content || streamedContent,
    created_at: event.created_at ?? new Date().toISOString(),
    ...(event.sources !== undefined && { sources: event.sources }),
    ...(event.generated_images !== undefined && { generated_images: event.generated_images }),
    ...(event.files !== undefined && { files: event.files }),
    ...(event.language !== undefined && { language: event.language }),
    ...replyNotes(event),
    ...(event.annotations !== undefined && { annotations: event.annotations }),
    ...(event.grounding !== undefined && { grounding: event.grounding }),
    ...(event.research !== undefined && { research: event.research }),
    ...(event.artifacts !== undefined && { artifacts: event.artifacts }),
    ...(event.proposals !== undefined && { proposals: event.proposals }),
  };
}

/** Whether a finished reply has anything to show, not just metadata-only tool calls (a stream's done event or a batch reply). */
export function hasVisibleContent(
  event: Pick<StreamDoneEvent, 'files' | 'generated_images' | 'sources' | 'artifacts' | 'proposals'> & {
    content?: string | null;
  }
): boolean {
  return Boolean(
    event.content?.trim() ||
    event.files?.length || event.generated_images?.length || event.sources?.length ||
    event.artifacts?.length || event.proposals?.length
  );
}

/**
 * The user switched away mid-stream: the turn still completed - do the
 * bookkeeping without touching the (re-rendered) DOM. Bailing before
 * messageSuccessful left every backgrounded stream looking interrupted,
 * triggering a pointless recovery round and a wrong local message count.
 */
function completeInBackground(event: StreamDoneEvent, state: StreamingState, convId: string): void {
  state.messageSuccessful = true;
  clearPendingRecovery(convId);
  useStore.getState().appendMessage(convId, assistantMessageFromDone(event, state.fullContent));
  if (event.title) {
    updateConversationTitle(convId, event.title);
  }
}

/**
 * The text to re-render from the done event, or null to keep the bubble as
 * streamed - when tokens were lost in transit and the saved text differs.
 * (Grounding no longer edits the text: it arrives as annotations.)
 */
export function doneContentToRender(eventContent: string | undefined, streamedContent: string): string | null {
  if (!eventContent) return null;
  return eventContent.trim() === streamedContent.trim() ? null : eventContent;
}

/**
 * Finalize the streaming bubble with the saved message. Returns whether the
 * user was following the stream (at the bottom) when it finished.
 */
function finalizeDoneBubble(
  event: StreamDoneEvent,
  state: StreamingState,
  convId: string,
  messageEl: HTMLElement
): boolean {
  // Render the saved text when it differs from what streamed: lost SSE token
  // events (connection issues, iOS Safari quirks)
  const content = doneContentToRender(event.content, state.fullContent);
  if (content !== null) {
    if (!state.fullContent.trim()) {
      log.warn('Recovering content from done event - tokens were not streamed', {
        conversationId: convId,
        contentLength: content.length,
      });
    }
    updateStreamingMessage(messageEl, content);
  }

  const wasFollowing = finalizeStreamingMessage(
    messageEl,
    event.id ?? '',
    event.created_at ?? new Date().toISOString(),
    event.sources,
    event.generated_images,
    event.files,
    'assistant',
    event.language
  );
  useStore.getState().appendMessage(convId, assistantMessageFromDone(event, state.fullContent));
  // A reply (answer-only turns returned before): it has its id
  const reply = { ...event, id: event.id ?? '' };
  // Underlines, source numbers and the footer (replaces "checking")
  decorateGrounding(messageEl, reply);
  // Keeps frames placed during the stream; adds any it missed
  decorateArtifacts(messageEl, reply);
  // The progress panel becomes the report chip (an offer is one of the cards below)
  finishResearchMessage(messageEl, reply, { live: true });
  // Cards for what the reply proposes (a reminder, a new agent, a change)
  decorateProposals(messageEl, reply, { live: true });
  // Shown live when the fallback happened; a resumed or followed stream learns it here
  if (event.model_fallback) showModelFallbackNote(messageEl, event.model_fallback);
  const reason = event.stop_reason === 'user' ? 'user' : event.stopped_early ? 'budget' : null;
  if (reason) {
    const wrapper = messageEl.querySelector<HTMLElement>('.message-content-wrapper');
    if (wrapper) appendStoppedEarlyNote(wrapper, reply.id, reason);
  }
  return wasFollowing;
}

/**
 * Settle the scroll once the stream is done. An anchored (send-to-top) turn
 * stays where it is - no jump at the end; a stream the user followed to the
 * bottom stays at the bottom.
 */
function scrollAfterDone(event: StreamDoneEvent, messageEl: HTMLElement, wasFollowing: boolean): void {
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (!messagesContainer) return;
  log.info('Streaming done scroll decision', { wasFollowing, anchored: isTurnAnchored() });

  if (!wasFollowing && isTurnAnchored()) {
    settleAnchoredReply(messagesContainer, messageEl);
  } else {
    // Followed to the bottom (stays pinned), or the user scrolled away
    finishTurn(messagesContainer);
    handleImageScrollAfterMessage(messageEl, event.files);
  }
}

/**
 * Handle stream done event.
 */
export async function handleStreamDone(
  event: StreamDoneEvent,
  state: StreamingState,
  convId: string,
  tempUserMessageId: string
): Promise<void> {
  if (event.message_count != null) state.serverMessageCount = event.message_count;
  log.info('Streaming complete', {
    conversationId: convId,
    messageId: event.id,
    answerOnly: event.answer_only,
    hasContent: !!event.content,
    streamedContentLength: state.fullContent.length,
  });

  if (event.user_message_id) {
    updateUserMessageId(tempUserMessageId, event.user_message_id);
  }

  const isCurrentConversation = useStore.getState().currentConversation?.id === convId;
  if (!isCurrentConversation) {
    completeInBackground(event, state, convId);
    return;
  }

  // Get the current streaming element from context, which may have been restored
  // when switching back to this conversation. If the context doesn't exist or
  // doesn't match this conversation, fall back to the original element.
  const messageEl = getStreamingMessageElement(convId) ?? state.messageEl;

  // A typed answer to a run's card: no reply of its own - the cards turn
  // answered, and the resumed run's report arrives through the agent sync
  if (event.answer_only) {
    messageEl.remove();
    clearPendingRecovery(convId);
    state.messageSuccessful = true;
    showAnsweredProposals(event.answered_proposals ?? []);
    await updateConversationCost(convId);
    return;
  }

  // If the done event has no visible content (e.g. metadata-only tool calls),
  // remove the empty message element instead of leaving an empty bubble
  if (!hasVisibleContent(event)) {
    messageEl.remove();
    clearPendingRecovery(convId);
    state.messageSuccessful = true;
    await updateConversationCost(convId);
    return;
  }

  const wasFollowing = finalizeDoneBubble(event, state, convId, messageEl);
  scrollAfterDone(event, messageEl, wasFollowing);

  updateConversationTitle(convId, event.title);
  // Same window as the batch path: the stream is done, so a follow-up sent
  // while the cost fetch is in flight must start a new turn, not interject
  useStore.getState().removeActiveRequest(convId);
  await updateConversationCost(convId);

  // Clear any pending recovery since stream completed successfully
  clearPendingRecovery(convId);

  state.messageSuccessful = true;
}
