/**
 * The topic notes Moneypenny keeps: where a topic stands and its dated
 * decisions, read in a dialog; the user can correct the text there and
 * remove a wrong decision.
 */
import { ApiError } from '../api/http';
import { createElement, setSanitizedHtml } from '../utils/dom';
import { DELETE_ICON, EDIT_ICON, HISTORY_ICON, createIconButton } from '../utils/icons';
import { renderMarkdown } from '../utils/markdown';
import { formatAgo, formatCalendarDay } from '../utils/relative-time';
import type { Note, NoteChange } from '../types/api';
import { openDialog, type Dialog } from './Dialog';
import { createKnowledgeSection, type KnowledgeKind, type SectionView } from './KnowledgeSection';
import { showConfirm } from './Modal';
import { toast } from './Toast';

export interface NoteActions {
  remove: (id: string) => Promise<unknown>;
  restore: (id: string) => Promise<unknown>;
  save: (id: string, change: NoteChange) => Promise<Note>;
  removeDecision: (id: string) => Promise<unknown>;
}

const DIALOG_ID = 'note-details';
// The server's caps (NOTE_TITLE_MAX_CHARS, NOTE_BODY_MAX_CHARS)
const TITLE_MAX = 80;
const BODY_MAX = 4000;

type Replace = (next: Note) => void;

/** 409: the note changed since it was shown, and the message says what to do */
function saveFailed(error: unknown, fallback: string): void {
  toast.error(error instanceof ApiError && error.status === 409 ? error.message : fallback);
}

function decisionRow(decision: Note['decisions'][number], onRemove: () => void): HTMLElement {
  const remove = createIconButton(
    { type: 'button', class: 'btn-icon', title: 'Remove', 'aria-label': `Remove the decision: ${decision.text}` },
    DELETE_ICON
  );
  remove.addEventListener('click', onRemove);
  const parts = [formatCalendarDay(decision.decided_on), decision.why, decision.revisit && `Would change it: ${decision.revisit}`];
  return createElement('li', { class: 'page-row knowledge-row' }, [
    createElement('div', { class: 'knowledge-body' }, [
      createElement('p', { class: 'knowledge-statement' }, [decision.text]),
      createElement('div', { class: 'knowledge-meta' }, parts.filter(Boolean).map((part) => createElement('span', {}, [part]))),
    ]),
    remove,
  ]);
}

/** The note in a dialog; `replace` hears of each change made there. */
export function showNote(note: Note, actions: NoteActions, replace: Replace = () => {}, shown?: Dialog): void {
  const text = createElement('div', { class: 'knowledge-note' });
  setSanitizedHtml(text, renderMarkdown(note.body));
  const edit = createElement('button', { type: 'button', class: 'btn btn-secondary' }, ['Edit']);
  const previous = createElement('button', { type: 'button', class: 'btn btn-secondary' }, ['Previous version']);
  const removeDecision = async (id: string): Promise<void> => {
    if (!(await showConfirm({ title: 'Remove this decision?', message: 'It can’t be restored.', confirmLabel: 'Remove', danger: true }))) return;
    try {
      await actions.removeDecision(id);
    } catch {
      toast.error('Couldn’t remove this decision. Try again.');
      return;
    }
    const next = { ...note, decisions: note.decisions.filter((decision) => decision.id !== id) };
    replace(next);
    showNote(next, actions, replace, dialog);
  };
  const decisions = note.decisions.map((decision) => decisionRow(decision, () => void removeDecision(decision.id)));
  const content = {
    title: note.title,
    body: [
      text,
      ...(decisions.length > 0
        ? [createElement('h4', { class: 'knowledge-decisions-title' }, ['Decisions']), createElement('ul', { class: 'page-list' }, decisions)]
        : []),
    ],
    footer: note.previous_body ? [previous, edit] : [edit],
  };
  const dialog = shown ?? openDialog({ id: DIALOG_ID, ...content });
  if (shown) {
    shown.show(content);
    // The changed row took the focus, behind the dialog
    edit.focus();
  }
  edit.addEventListener('click', () => editNote(note, actions, replace, dialog));
  previous.addEventListener('click', () => showPrevious(note, actions, replace, dialog));
}

function editNote(note: Note, actions: NoteActions, replace: Replace, shown?: Dialog): void {
  const title = createElement('input', { type: 'text', class: 'field-input', name: 'title', maxlength: String(TITLE_MAX), autocomplete: 'off' });
  title.value = note.title;
  const body = createElement('textarea', { class: 'field-input knowledge-note-text', name: 'body', maxlength: String(BODY_MAX) });
  body.value = note.body;
  const error = createElement('div', { class: 'field-error', role: 'alert' });
  const field = (label: string, control: HTMLElement): HTMLElement =>
    createElement('label', { class: 'field' }, [createElement('span', { class: 'field-label' }, [label]), control]);
  const save = createElement('button', { type: 'button', class: 'btn btn-primary' }, ['Save']);
  const content = { title: 'Edit note', body: [field('Title', title), field('Where it stands', body), error], footer: [save] };
  const dialog = shown ?? openDialog({ id: DIALOG_ID, ...content });
  if (shown) shown.show(content);
  save.addEventListener('click', () => {
    const change = { title: title.value.trim(), body: body.value.trim(), expected_body: note.body };
    error.textContent = change.title && change.body ? '' : 'A note needs a title and some text.';
    if (error.textContent) return;
    save.disabled = true;
    actions
      .save(note.id, change)
      .then((next) => {
        replace(next);
        showNote(next, actions, replace, dialog);
      })
      .catch((error: unknown) => {
        save.disabled = false;
        saveFailed(error, 'Couldn’t save this note. Try again.');
      });
  });
}

function showPrevious(note: Note, actions: NoteActions, replace: Replace, shown?: Dialog): void {
  const text = createElement('div', { class: 'knowledge-note' });
  setSanitizedHtml(text, renderMarkdown(note.previous_body ?? ''));
  const restore = createElement('button', { type: 'button', class: 'btn btn-primary' }, ['Restore this version']);
  const content = { title: 'Previous version', body: [text], footer: [restore] };
  const dialog = shown ?? openDialog({ id: DIALOG_ID, ...content });
  if (shown) {
    shown.show(content);
    restore.focus();
  }
  restore.addEventListener('click', () => {
    restore.disabled = true;
    actions
      .save(note.id, { title: note.title, body: note.previous_body ?? '', expected_body: note.body })
      .then((next) => {
        replace(next);
        showNote(next, actions, replace, dialog);
      })
      .catch((error: unknown) => {
        restore.disabled = false;
        saveFailed(error, 'Couldn’t restore this version. Try again.');
      });
  });
}

export function createNoteSection(
  view: SectionView,
  data: { items: Note[]; deleted: Note[] },
  actions: NoteActions
): HTMLElement {
  const kind: KnowledgeKind<Note> = {
    noun: 'Note',
    className: 'note-section',
    name: (note) => note.title,
    statement: (note, replace) => {
      const open = createElement('button', { type: 'button', class: 'knowledge-statement knowledge-open', 'aria-haspopup': 'dialog' }, [note.title]);
      open.addEventListener('click', () => showNote(note, actions, replace));
      return open;
    },
    meta: (note) => {
      const count = note.decisions.length;
      return [`Changed ${formatAgo(note.updated_at)}`, count > 0 && `${count} ${count === 1 ? 'decision' : 'decisions'}`];
    },
    menu: (note, replace) => [
      { label: 'Edit', icon: EDIT_ICON, onSelect: () => editNote(note, actions, replace) },
      ...(note.previous_body
        ? [{ label: 'Show previous version', icon: HISTORY_ICON, onSelect: () => showPrevious(note, actions, replace) }]
        : []),
    ],
    remove: actions.remove,
    restore: actions.restore,
  };
  return createKnowledgeSection(view, kind, data);
}
