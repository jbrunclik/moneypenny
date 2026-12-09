/**
 * Answer feedback: a thumbs-down next to Copy on a reply a model wrote, the
 * reason picked in the action sheet, an "Other" note in the prompt modal.
 * Recording only - the agent never sees it; the review reads it
 * (docs/superpowers/specs/2026-12-09-answer-feedback-design.md).
 */
import { feedback as feedbackApi } from '../../api/feedback';
import { FEEDBACK_NOTE_MAX_CHARS } from '../../config';
import { useStore } from '../../state/store';
import type { FeedbackReason, Message, MessageFeedback } from '../../types/api';
import {
  DELETE_ICON,
  EDIT_ICON,
  THUMBS_DOWN_FILLED_ICON,
  THUMBS_DOWN_ICON,
  createIconButton,
  setIcon,
} from '../../utils/icons';
import { showActionSheet } from '../ActionSheet';
import { showPrompt } from '../Modal';
import { toast } from '../Toast';

const BUTTON_CLASS = 'message-feedback-btn';

const FEEDBACK_REASON_LABELS: Record<FeedbackReason, string> = {
  wrong: 'Wrong or made up',
  not_asked: "Didn't do what I asked",
  too_long: 'Too long',
  other: 'Other...',
};

/** The current chat takes feedback: not anonymous, not the What's new posts. */
function ratableChat(): string | null {
  const state = useStore.getState();
  const conv = state.currentConversation;
  if (!conv || conv.is_whats_new) return null;
  return state.anonymousModeByConversation.get(conv.id) ? null : conv.id;
}

function paint(button: HTMLButtonElement, given: MessageFeedback | null): void {
  setIcon(button, given ? THUMBS_DOWN_FILLED_ICON : THUMBS_DOWN_ICON);
  button.setAttribute('aria-pressed', String(Boolean(given)));
  const label = given ? `Feedback given: ${FEEDBACK_REASON_LABELS[given.reason].replace('...', '')}` : 'Bad answer';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.classList.toggle('given', Boolean(given));
}

async function save(button: HTMLButtonElement, convId: string, messageId: string, next: MessageFeedback | null) {
  try {
    if (next) {
      const stored = await feedbackApi.give(messageId, next.reason, next.note ?? undefined);
      useStore.getState().updateMessage(convId, messageId, { feedback: stored });
      paint(button, stored);
      toast.success('Thanks - noted.');
    } else {
      await feedbackApi.clear(messageId);
      useStore.getState().updateMessage(convId, messageId, { feedback: null });
      paint(button, null);
    }
  } catch {
    toast.error("Couldn't save your feedback - try again.");
  }
}

function askReason(button: HTMLButtonElement, convId: string, messageId: string): void {
  const reasons = Object.entries(FEEDBACK_REASON_LABELS) as [FeedbackReason, string][];
  showActionSheet(
    'What was wrong?',
    reasons.map(([reason, label]) => ({
      label,
      icon: THUMBS_DOWN_ICON,
      onSelect: () => {
        if (reason !== 'other') {
          void save(button, convId, messageId, { reason, note: null });
          return;
        }
        void showPrompt({ title: 'What was wrong?', message: 'In a few words (optional)', confirmLabel: 'Send' }).then(
          (note) => {
            if (note === null) return; // cancelled
            const trimmed = note.trim().slice(0, FEEDBACK_NOTE_MAX_CHARS);
            void save(button, convId, messageId, { reason, note: trimmed || null });
          }
        );
      },
    }))
  );
}

function currentFeedback(convId: string, messageId: string): MessageFeedback | null {
  return useStore.getState().getMessages(convId).find((m) => m.id === messageId)?.feedback ?? null;
}

/** Add the thumb after Copy in a reply's action row (none where it can't be given). */
export function renderFeedbackButton(actions: HTMLElement, messageId: string, given: MessageFeedback | null): void {
  if (!ratableChat() || actions.querySelector(`.${BUTTON_CLASS}`)) return;
  const button = createIconButton({ class: BUTTON_CLASS, title: 'Bad answer' }, THUMBS_DOWN_ICON);
  paint(button, given);
  button.addEventListener('click', () => {
    const convId = ratableChat();
    if (!convId) return;
    if (!currentFeedback(convId, messageId) && button.getAttribute('aria-pressed') !== 'true') {
      askReason(button, convId, messageId);
      return;
    }
    showActionSheet('Your feedback', [
      { label: 'Change reason', icon: EDIT_ICON, onSelect: () => askReason(button, convId, messageId) },
      { label: 'Remove feedback', icon: DELETE_ICON, onSelect: () => void save(button, convId, messageId, null) },
    ]);
  });
  const copy = actions.querySelector('.message-copy-btn');
  if (copy) copy.after(button);
  else actions.prepend(button);
}

/** The thumb on a rendered message: replies a model wrote (`ratable` - not a
 *  reminder delivery or a note), with their stored feedback. */
export function decorateFeedback(actions: HTMLElement, message: Message): void {
  if (message.role === 'assistant' && message.ratable) {
    renderFeedbackButton(actions, message.id, message.feedback ?? null);
  }
}

/** Repaint a rendered reply's thumb (another device changed it). */
export function repaintFeedback(messageEl: HTMLElement, given: MessageFeedback | null): void {
  const button = messageEl.querySelector<HTMLButtonElement>(`.${BUTTON_CLASS}`);
  if (button) paint(button, given);
}
