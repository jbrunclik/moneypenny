/**
 * The note under a question whose reply failed with nothing saved: what
 * happened and Retry, where the answer would have been. It is not a message:
 * the next one added to the list takes it away.
 */
import { createElement, getElementById } from '../../utils/dom';
import { createIconElement, WARNING_ICON } from '../../utils/icons';
import { programmaticScrollToBottom } from '../../utils/programmatic-scroll';
import { isTurnAnchored, reserveTurnSpace } from './turn-anchor';

const NOTE_CLASS = 'reply-failed';

export function clearReplyFailed(container: ParentNode | null = getElementById('messages')): void {
  container?.querySelector(`.${NOTE_CLASS}`)?.remove();
}

/** Put the note at the end of the open chat; false when there is no list to put it in. */
export function showReplyFailed(text: string, onRetry: () => void): boolean {
  const container = getElementById('messages');
  if (!container) return false;
  clearReplyFailed(container);
  const retry = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, ['Retry']);
  retry.addEventListener('click', () => {
    clearReplyFailed(container);
    onRetry();
  });
  const note = createElement('div', { class: NOTE_CLASS, role: 'alert' }, [
    createIconElement('reply-failed-icon', WARNING_ICON),
    createElement('span', { class: 'reply-failed-text' }, [text]),
    retry,
  ]);
  container.append(note);
  if (isTurnAnchored()) {
    // The question stays where it was read: the note takes the reply's room
    reserveTurnSpace(container, note);
  } else {
    programmaticScrollToBottom(container);
  }
  return true;
}
