/**
 * The editor of a program's quick actions: the list (open, reorder, add) and
 * one action's form (icon, name, message, questions).
 *
 * Autosaves: every change calls onChange with the full list and the caller
 * persists it, so closing never loses work. Closing while a valid form is
 * open commits it first. Presentation + local draft state only.
 */
import type { QuickAction } from '../types/api';
import { createElement } from '../utils/dom';
import {
  CHEVRON_DOWN_ICON,
  CLOSE_ICON,
  PLUS_ICON,
  SPARKLES_ICON,
  createIconButton,
  createIconElement,
  type IconHtml,
} from '../utils/icons';
import { closeDialog, openDialog, type Dialog } from './Dialog';
import { createEmojiField, type EmojiField } from './emoji-field';
import { renderSetupReview, type SetupReviewHandlers } from './QuickActionsReview';
import { toast } from './Toast';

const DIALOG_ID = 'qa-editor';
const QUICK_ACTIONS_MAX = 12;
const QUICK_ACTION_FIELDS_MAX = 6;
const FIELD_MAX = 40;
const LABEL_MAX = 40;
const BODY_MAX = 2000;

const DEFAULT_EMOJI = '📋';
const EMOJIS = [
  DEFAULT_EMOJI, '📊', '🏋️', '🏃', '🚴', '🧗', '🧘', '📖',
  '🧠', '✍️', '🗣️', '🔁', '📅', '✅', '⭐', '❤️',
];

/** Swap two entries in place; a no-op when either index is out of range. */
function swapItems<T>(items: T[], i: number, j: number): void {
  const a = items[i];
  const b = items[j];
  if (a === undefined || b === undefined) return;
  items[i] = b;
  items[j] = a;
}

function newQuickActionId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function copyOf(actions: QuickAction[]): QuickAction[] {
  return actions.map((a) => ({ ...a, fields: [...a.fields] }));
}

interface EditorOptions {
  actions: QuickAction[];
  initialDraft?: Partial<QuickAction>;
  /** Called after every change with the full ordered list; persist it. */
  onChange: (actions: QuickAction[]) => Promise<void>;
  /** The Review (program self-tuning); onApplied gets the actions after an accepted change */
  review?: SetupReviewHandlers & { onApplied: (actions: QuickAction[]) => void };
}

/** One open editor: its dialog, the draft list, and how to persist it. */
interface EditorSession {
  dialog: Dialog;
  draftList: QuickAction[];
  /** Persist after each mutation; keeps the draft on failure so the next change resends everything. */
  persist: () => Promise<void>;
  review?: EditorOptions['review'];
  /** Set while a form is open: commits it if valid (true) or reports it invalid (false). */
  commitForm: (() => boolean) | null;
}

/** The form's controls. */
interface FormParts {
  emoji: EmojiField;
  label: HTMLInputElement;
  body: HTMLTextAreaElement;
  fieldList: HTMLElement;
  fieldInput: HTMLInputElement;
  fieldAdd: HTMLButtonElement;
  preview: HTMLElement;
  error: HTMLElement;
}

export function closeQuickActionsEditor(): void {
  closeDialog(DIALOG_ID);
}

/** An icon button, disabled when `disabled` (the move buttons at either end). */
function iconButton(attributes: Record<string, string>, icon: IconHtml, disabled = false): HTMLButtonElement {
  const button = createIconButton({ type: 'button', ...attributes }, icon);
  button.disabled = disabled;
  return button;
}

/** Up and down for the item `name` at `i` of `count`. */
function moveButtons(prefix: string, name: string, i: number, count: number): HTMLElement {
  return createElement('span', { class: 'qa-move' }, [
    iconButton({ class: `btn-icon ${prefix}-up`, title: 'Move up', 'aria-label': `Move ${name} up` }, CHEVRON_DOWN_ICON, i === 0),
    iconButton({ class: `btn-icon ${prefix}-down`, title: 'Move down', 'aria-label': `Move ${name} down` }, CHEVRON_DOWN_ICON, i === count - 1),
  ]);
}

function textButton(className: string, label: string): HTMLButtonElement {
  return createElement('button', { type: 'button', class: className }, [label]);
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

function questionsText(count: number): string {
  return count === 0 ? 'No questions' : `${count} ${count === 1 ? 'question' : 'questions'}`;
}

function listRow(action: QuickAction, i: number, count: number): HTMLElement {
  return createElement('li', { class: 'page-row qa-editor-row', 'data-index': String(i) }, [
    createElement('button', { type: 'button', class: 'qa-editor-edit', 'aria-label': `Edit ${action.label}` }, [
      createElement('span', { class: 'qa-editor-row-emoji', 'aria-hidden': 'true' }, [action.emoji]),
      createElement('span', { class: 'qa-editor-row-text' }, [
        createElement('span', { class: 'qa-editor-row-label' }, [action.label]),
        createElement('span', { class: 'qa-editor-row-fields' }, [questionsText(action.fields.length)]),
      ]),
    ]),
    moveButtons('qa-editor-move', action.label, i, count),
  ]);
}

/** A row's move or edit click; re-renders and persists after a move. */
function handleListClick(session: EditorSession, e: Event): void {
  const { draftList } = session;
  const target = e.target as HTMLElement;
  const row = target.closest<HTMLElement>('.qa-editor-row');
  if (!row) return;
  const i = Number(row.dataset.index);
  if (target.closest('.qa-editor-edit')) {
    const action = draftList[i];
    if (action) showForm(session, action, i);
    return;
  }
  if (target.closest('.qa-editor-move-up')) swapItems(draftList, i - 1, i);
  else if (target.closest('.qa-editor-move-down')) swapItems(draftList, i + 1, i);
  else return;
  showList(session);
  void session.persist();
}

function showList(session: EditorSession): void {
  const { draftList } = session;
  session.commitForm = null;
  const list =
    draftList.length === 0
      ? createElement('p', { class: 'field-hint qa-editor-empty' }, ['No quick actions yet. Add one to send a saved message with a tap.'])
      : createElement('ul', { class: 'page-list qa-editor-list' }, draftList.map((a, i) => listRow(a, i, draftList.length)));
  list.addEventListener('click', (e) => handleListClick(session, e));

  const add = createElement('button', { type: 'button', class: 'btn btn-secondary qa-editor-add' }, [
    createIconElement('btn-symbol', PLUS_ICON),
    createElement('span', {}, ['Add quick action']),
  ]);
  add.disabled = draftList.length >= QUICK_ACTIONS_MAX;
  add.addEventListener('click', () => showForm(session, {}, null));

  const review = reviewButton(session);
  session.dialog.show({ title: 'Quick actions', body: draftList.length > 0 ? [createElement('p', { class: 'field-hint' }, ['Choose an action to change what it asks.']), list] : [list], footer: review ? [review, add] : [add] });
}

/** The Review button (only when the sheet was given review handlers). */
function reviewButton(session: EditorSession): HTMLButtonElement | null {
  const { review } = session;
  if (!review) return null;
  const button = createElement(
    'button',
    { type: 'button', class: 'btn btn-secondary qa-editor-review', title: 'Suggest improvements from your recent chats' },
    [createIconElement('btn-symbol', SPARKLES_ICON), createElement('span', {}, ['Review'])]
  );
  button.addEventListener('click', () => {
    const body = createElement('div', { class: 'qa-editor-review-body' });
    session.dialog.show({ title: 'Quick actions', body: [body] });
    renderSetupReview(
      body,
      review,
      (actions) => {
        session.draftList.splice(0, session.draftList.length, ...copyOf(actions));
        review.onApplied(actions);
      },
      () => showList(session)
    );
  });
  return button;
}

// ---------------------------------------------------------------------------
// One action's form
// ---------------------------------------------------------------------------

function labelled(label: string, control: HTMLElement): HTMLElement {
  return createElement('label', { class: 'field' }, [createElement('span', { class: 'field-label' }, [label]), control]);
}

function createFormParts(initial: Partial<QuickAction>): FormParts {
  const label = createElement('input', { type: 'text', class: 'field-input qa-detail-label', maxlength: String(LABEL_MAX), autocomplete: 'off' });
  label.value = initial.label ?? '';
  const body = createElement('textarea', { class: 'field-input qa-detail-body', rows: '3', maxlength: String(BODY_MAX) });
  body.value = initial.body ?? '';
  return {
    emoji: createEmojiField(initial.emoji ?? DEFAULT_EMOJI, EMOJIS),
    label,
    body,
    fieldList: createElement('ul', { class: 'page-list qa-detail-field-list' }),
    fieldInput: createElement('input', { type: 'text', class: 'field-input qa-detail-field-input', maxlength: String(FIELD_MAX), 'aria-label': 'New question' }),
    fieldAdd: textButton('btn btn-secondary qa-detail-field-add', 'Add'),
    preview: createElement('pre', { class: 'qa-detail-preview' }),
    error: createElement('div', { class: 'field-error qa-detail-error', role: 'alert' }),
  };
}

function formBody(parts: FormParts): HTMLElement {
  return createElement('div', { class: 'qa-detail' }, [
    createElement('div', { class: 'field-row' }, [parts.emoji.element, labelled('Name', parts.label)]),
    labelled('Message', parts.body),
    createElement('div', { class: 'field', role: 'group', 'aria-label': 'Questions' }, [
      createElement('span', { class: 'field-label' }, ['Questions']),
      createElement('span', { class: 'field-hint' }, ['Asked before it is sent; the answers go under the message.']),
      parts.fieldList,
      createElement('div', { class: 'qa-detail-field-add-row' }, [parts.fieldInput, parts.fieldAdd]),
    ]),
    createElement('div', { class: 'field' }, [createElement('span', { class: 'field-label' }, ['What is sent']), parts.preview]),
    parts.error,
  ]);
}

function fieldRow(name: string, i: number, count: number): HTMLElement {
  return createElement('li', { class: 'page-row qa-detail-field-row', 'data-index': String(i) }, [
    createElement('span', { class: 'qa-detail-field-name' }, [name]),
    moveButtons('qa-detail-field', name, i, count),
    iconButton({ class: 'btn-icon qa-detail-field-remove', 'aria-label': `Remove ${name}`, title: 'Remove' }, CLOSE_ICON),
  ]);
}

/** The message as it will be sent: the body, then a line per question. */
function renderPreview(parts: FormParts, fields: string[]): void {
  const text = parts.body.value.trim() || '…';
  const lines = fields.map((f) => `${f}: …`);
  parts.preview.textContent = lines.length ? `${text}\n\n${lines.join('\n')}` : text;
}

function renderFields(parts: FormParts, fields: string[]): void {
  const { fieldList, fieldInput, fieldAdd } = parts;
  fieldList.replaceChildren(...fields.map((f, i) => fieldRow(f, i, fields.length)));
  const full = fields.length >= QUICK_ACTION_FIELDS_MAX;
  fieldAdd.disabled = full;
  fieldInput.disabled = full;
  fieldInput.placeholder = full ? `Max ${QUICK_ACTION_FIELDS_MAX}` : 'New question';
  renderPreview(parts, fields);
}

/** The questions: add (button or Enter), reorder, remove; the preview follows. */
function wireFields(parts: FormParts, fields: string[]): void {
  const { fieldList, fieldInput, fieldAdd } = parts;
  renderFields(parts, fields);
  parts.body.addEventListener('input', () => renderPreview(parts, fields));
  const addField = (): void => {
    const value = fieldInput.value.trim();
    if (!value || fields.length >= QUICK_ACTION_FIELDS_MAX) return;
    fields.push(value);
    fieldInput.value = '';
    renderFields(parts, fields);
    fieldInput.focus();
  };
  fieldAdd.addEventListener('click', addField);
  fieldInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addField();
  });
  fieldList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>('.qa-detail-field-row');
    if (!row) return;
    const i = Number(row.dataset.index);
    if (target.closest('.qa-detail-field-up')) swapItems(fields, i - 1, i);
    else if (target.closest('.qa-detail-field-down')) swapItems(fields, i + 1, i);
    else if (target.closest('.qa-detail-field-remove')) fields.splice(i, 1);
    else return;
    renderFields(parts, fields);
  });
}

/** Write the form into the draft list and persist; false when the name or message is missing. */
function commit(session: EditorSession, parts: FormParts, fields: string[], initial: Partial<QuickAction>, index: number | null): boolean {
  const label = parts.label.value.trim();
  const body = parts.body.value.trim();
  if (!label || !body) return false;
  // A question typed but not added: keep it rather than lose it
  const pending = parts.fieldInput.value.trim();
  if (pending && fields.length < QUICK_ACTION_FIELDS_MAX) fields.push(pending);
  const action: QuickAction = { id: initial.id ?? newQuickActionId(), emoji: parts.emoji.value(), label, body, fields: [...fields] };
  if (index === null) session.draftList.push(action);
  else session.draftList[index] = action;
  void session.persist();
  return true;
}

function showMissing({ label, body, error }: FormParts): void {
  const missing = label.value.trim() ? body : label;
  error.textContent = missing === label ? 'Enter a name.' : 'Enter a message.';
  missing.focus();
}

function showForm(session: EditorSession, initial: Partial<QuickAction>, index: number | null): void {
  const parts = createFormParts(initial);
  const fields = [...(initial.fields ?? [])];
  wireFields(parts, fields);
  session.commitForm = () => commit(session, parts, fields, initial, index);

  const cancel = textButton('btn btn-secondary qa-detail-back', 'Cancel');
  cancel.addEventListener('click', () => showList(session));
  const save = textButton('btn btn-primary btn-sm qa-detail-done', 'Save action');
  save.addEventListener('click', () => {
    if (session.commitForm?.()) showList(session);
    else showMissing(parts);
  });
  const footer = [cancel, save];
  if (index !== null) {
    const remove = textButton('btn dialog-footer-aside qa-editor-delete', 'Delete');
    remove.addEventListener('click', () => {
      session.draftList.splice(index, 1);
      showList(session);
      void session.persist();
    });
    footer.unshift(remove);
  }
  session.dialog.show({ title: index === null ? 'New quick action' : 'Edit quick action', body: [formBody(parts)], footer });
  parts.label.focus();
}

export function showQuickActionsEditor(opts: EditorOptions): void {
  const draftList = copyOf(opts.actions);
  const session: EditorSession = {
    dialog: openDialog({
      id: DIALOG_ID,
      title: 'Quick actions',
      className: 'qa-editor',
      body: [],
      // Closing over a half-edited action must not lose it: commit when valid
      onClose: () => session.commitForm?.(),
    }),
    draftList,
    ...(opts.review && { review: opts.review }),
    commitForm: null,
    persist: async (): Promise<void> => {
      try {
        await opts.onChange(copyOf(draftList));
      } catch {
        toast.error('Couldn’t save the quick actions. Try again.');
      }
    },
  };
  if (opts.initialDraft) showForm(session, opts.initialDraft, null);
  else showList(session);
}
