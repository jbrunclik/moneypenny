/**
 * New program: a sport gets an icon and a name, a language is picked from the
 * ones not learned yet.
 */
import type { ProgramNamespace } from '../api/programs';
import { createElement } from '../utils/dom';
import { openDialog } from './Dialog';
import { createEmojiField } from './emoji-field';

const DIALOG_ID = 'new-program-dialog';
const NAME_MAX = 100;

const SPORTS_EMOJIS = [
  '💪', '🏃', '🚴', '🏊', '⚽', '🏀', '🎾', '🥊',
  '🧘', '🏋', '⛷️', '🚵', '🤾', '🏇', '🤼', '🎯',
  '🏸', '🥅', '🏄', '🤸', '🏌', '⛳', '🤽', '❤️',
];

const LANGUAGES: { emoji: string; name: string }[] = [
  { emoji: '🇬🇧', name: 'English' },
  { emoji: '🇪🇸', name: 'Spanish' },
  { emoji: '🇫🇷', name: 'French' },
  { emoji: '🇩🇪', name: 'German' },
  { emoji: '🇮🇹', name: 'Italian' },
  { emoji: '🇵🇹', name: 'Portuguese' },
  { emoji: '🇯🇵', name: 'Japanese' },
  { emoji: '🇰🇷', name: 'Korean' },
  { emoji: '🇨🇳', name: 'Chinese' },
  { emoji: '🇷🇺', name: 'Russian' },
  { emoji: '🇳🇱', name: 'Dutch' },
  { emoji: '🇵🇱', name: 'Polish' },
  { emoji: '🇸🇪', name: 'Swedish' },
  { emoji: '🇹🇷', name: 'Turkish' },
  { emoji: '🇨🇿', name: 'Czech' },
  { emoji: '🇬🇷', name: 'Greek' },
  { emoji: '🇮🇳', name: 'Hindi' },
  { emoji: '🇹🇭', name: 'Thai' },
  { emoji: '🇻🇳', name: 'Vietnamese' },
  { emoji: '🇦🇪', name: 'Arabic' },
  { emoji: '🇮🇱', name: 'Hebrew' },
  { emoji: '🇺🇦', name: 'Ukrainian' },
  { emoji: '🇭🇺', name: 'Hungarian' },
  { emoji: '🇫🇮', name: 'Finnish' },
  { emoji: '🇩🇰', name: 'Danish' },
  { emoji: '🇳🇴', name: 'Norwegian' },
  { emoji: '🇷🇴', name: 'Romanian' },
  { emoji: '🇮🇩', name: 'Indonesian' },
];

export interface NewProgram {
  name: string;
  emoji: string;
}

interface Form {
  fields: HTMLElement[];
  focus: HTMLElement;
  /** The program, or null while something is missing (the form then says what) */
  read: () => NewProgram | null;
}

function field(label: string, control: HTMLElement): HTMLElement {
  return createElement('label', { class: 'field' }, [createElement('span', { class: 'field-label' }, [label]), control]);
}

function sportsForm(): Form {
  const emoji = createEmojiField(SPORTS_EMOJIS[0] ?? '', SPORTS_EMOJIS);
  const name = createElement('input', { type: 'text', class: 'field-input', name: 'name', maxlength: String(NAME_MAX), autocomplete: 'off' });
  const error = createElement('div', { class: 'field-error', role: 'alert' });
  return {
    fields: [createElement('div', { class: 'field-row' }, [emoji.element, field('Program name', name)]), error],
    focus: name,
    read: () => {
      const value = name.value.trim();
      error.textContent = value ? '' : 'Enter a program name.';
      if (!value) name.focus();
      return value ? { name: value, emoji: emoji.value() } : null;
    },
  };
}

function languageForm(taken: string[]): Form {
  const known = new Set(taken.map((name) => name.toLowerCase()));
  const select = createElement('select', { class: 'field-input', name: 'language' }, [
    createElement('option', { value: '', disabled: '', selected: '' }, ['Choose a language']),
    ...LANGUAGES.filter(({ name }) => !known.has(name.toLowerCase())).map(({ name, emoji }) =>
      createElement('option', { value: name, 'data-emoji': emoji }, [`${emoji} ${name}`])
    ),
  ]);
  const error = createElement('div', { class: 'field-error', role: 'alert' });
  return {
    fields: [field('Language', select), error],
    focus: select,
    read: () => {
      error.textContent = select.value ? '' : 'Choose a language.';
      return select.value ? { name: select.value, emoji: select.selectedOptions[0]?.dataset.emoji ?? '' } : null;
    },
  };
}

export function showNewProgramDialog(namespace: ProgramNamespace, taken: string[], onCreate: (program: NewProgram) => void): void {
  const form = namespace === 'sports' ? sportsForm() : languageForm(taken);
  const cancel = createElement('button', { type: 'button', class: 'btn btn-secondary' }, ['Cancel']);
  const create = createElement('button', { type: 'submit', form: `${DIALOG_ID}-form`, class: 'btn btn-primary btn-sm' }, ['Create program']);
  const formElement = createElement('form', { id: `${DIALOG_ID}-form`, novalidate: '' }, form.fields);
  const dialog = openDialog({ id: DIALOG_ID, title: 'New program', className: 'info-popup--form', body: [formElement], footer: [cancel, create] });

  cancel.addEventListener('click', dialog.close);
  formElement.addEventListener('submit', (e) => {
    e.preventDefault();
    const program = form.read();
    if (!program) return;
    dialog.close();
    onCreate(program);
  });
  form.focus.focus();
}
