/**
 * What a finished reply shows besides its text and files. Every way a reply
 * reaches the screen (history, a stream's end, a recovered stream) goes through
 * here, so none of them forgets a part.
 */
import type { Message } from '../../types/api';
import { decorateArtifacts } from './artifacts';
import { decorateGrounding } from './grounding';
import { appendModelFallbackNote } from './model-fallback-note';
import { showNoteChanges } from './note-changes';
import { decorateProposals } from './proposal-card';
import { finishResearchMessage } from './research-progress';
import { appendStoppedEarlyNote } from './stopped-early';

type ReplyExtras = Pick<
  Message,
  | 'id'
  | 'annotations'
  | 'grounding'
  | 'artifacts'
  | 'research'
  | 'proposals'
  | 'model_fallback'
  | 'note_changes'
  | 'stop_reason'
  | 'stopped_early'
>;

/** Add a reply's parts to its element (idempotent). `live`: it just arrived. */
export function decorateReply(messageEl: HTMLElement, reply: ReplyExtras, options: { live?: boolean } = {}): void {
  // Underlines, source numbers and the footer (replaces "checking")
  decorateGrounding(messageEl, reply);
  // Keeps frames placed during the stream; adds any it missed
  decorateArtifacts(messageEl, reply);
  // The progress panel becomes the report chip (an offer is one of the cards below)
  finishResearchMessage(messageEl, reply, options);
  // Cards for what the reply proposes (a reminder, a new agent, a change)
  decorateProposals(messageEl, reply, options);
  const wrapper = messageEl.querySelector<HTMLElement>('.message-content-wrapper');
  if (!wrapper) return;
  showNoteChanges(wrapper, reply.note_changes);
  const reason = reply.stop_reason === 'user' ? 'user' : reply.stopped_early ? 'budget' : null;
  if (reason) appendStoppedEarlyNote(wrapper, reply.id, reason);
  // Shown live when the fallback happened; a resumed or followed stream learns it here
  if (reply.model_fallback) appendModelFallbackNote(wrapper, reply.model_fallback);
}
