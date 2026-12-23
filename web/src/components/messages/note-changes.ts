/**
 * The quiet "Note updated: ..." lines under a reply that saved, updated or
 * deleted topic notes, like the memory line. A click opens the note over the
 * chat (delegated in core/events.ts).
 */
import type { Message } from '../../types/api';
import { createElement } from '../../utils/dom';
import { FILE_ICON, createIconElement } from '../../utils/icons';

type NoteChanges = NonNullable<Message['note_changes']>;

const LIST_CLASS = 'message-note-changes';
const VERBS: Record<NoteChanges[number]['action'], string> = {
  created: 'Note saved',
  updated: 'Note updated',
  deleted: 'Note deleted',
};

/** Show the changes under a reply's text (idempotent). */
export function showNoteChanges(contentWrapper: Element, changes: NoteChanges | null | undefined): void {
  if (!changes?.length || contentWrapper.querySelector(`:scope > .${LIST_CLASS}`)) return;
  const lines = changes.map((change) =>
    createElement(
      'button',
      {
        type: 'button',
        class: 'message-note-change',
        title: change.action === 'deleted' ? 'Open the Library' : 'Open the note',
        'data-note-id': change.id,
      },
      [
        createIconElement('message-memory-note-icon', FILE_ICON),
        createElement('span', { class: 'message-memory-note-text' }, [`${VERBS[change.action]}: ${change.title}`]),
      ]
    )
  );
  const list = createElement('div', { class: LIST_CLASS }, lines);
  const content = contentWrapper.querySelector(':scope > .message-content');
  if (content) content.after(list);
  else contentWrapper.appendChild(list);
}
