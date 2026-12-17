import { CUSTOM_INSTRUCTIONS_MAX_CHARS, INSTRUCTIONS_REVIEW_PHASES } from '../../config';
import { instructionsReview, settings } from '../../api/settings';
import { useStore } from '../../state/store';
import type { SetupSuggestion } from '../../types/api';
import { clearElement, createElement } from '../../utils/dom';
import { renderSetupReview, type ReviewTexts } from '../QuickActionsReview';
import { toast } from '../Toast';
import { hint, log, rowButton } from './shared';

const CHAR_LIMIT = CUSTOM_INSTRUCTIONS_MAX_CHARS;
/** The count shows once this share of the limit is used */
const COUNT_FROM = 0.9;

const REVIEW_TEXTS: ReviewTexts = {
  empty: 'Your instructions and memories match how you use them.',
  phases: INSTRUCTIONS_REVIEW_PHASES,
  leave: 'close',
};

/** The saved custom instructions (store: settings slice). */
function savedInstructions(): string {
  return useStore.getState().userSettings?.custom_instructions || '';
}

interface Field {
  textarea: HTMLTextAreaElement;
  save: HTMLButtonElement;
  count: HTMLElement;
}

// UI-local (F2): the field on screen, for the save on closing
let field: Field | null = null;
// UI-local (F2): a save already running is shared (Save, then Suggest changes)
let saving: Promise<void> | null = null;

/** Save is on while there is something to save; the count only near the limit. */
function refresh({ textarea, save, count }: Field): void {
  const length = textarea.value.length;
  save.disabled = textarea.value.trim() === savedInstructions();
  count.textContent = length > CHAR_LIMIT * COUNT_FROM ? `${length} of ${CHAR_LIMIT} characters` : '';
}

/** Save what was typed, if anything changed. */
function saveInstructions(): Promise<void> {
  saving ??= saveNow().finally(() => {
    saving = null;
  });
  return saving;
}

async function saveNow(): Promise<void> {
  if (!field) return;
  const { textarea, save } = field;
  const instructions = textarea.value.trim();
  if (instructions === savedInstructions()) return;
  save.disabled = true;
  try {
    await settings.update({ custom_instructions: instructions });
    useStore.getState().patchUserSettings({ custom_instructions: instructions });
    toast.success('Instructions saved');
    log.info('Custom instructions saved', { length: instructions.length });
  } catch (error) {
    log.error('Failed to save custom instructions', { error });
    toast.error('Couldn’t save your instructions. Try again.');
  }
  if (field) refresh(field);
}

/** Settings close: typing is kept, not dropped. */
export function leaveInstructions(): void {
  void saveInstructions();
  field = null;
}

/**
 * Suggested changes from recent chats and memories, answered one by one under
 * the field. Typing not saved yet is saved first; an accepted change lands in
 * the field and the store.
 */
async function startReview(current: Field, actions: HTMLElement, panel: HTMLElement): Promise<void> {
  await saveInstructions();
  actions.hidden = true;
  const applied = (text: string): void => {
    current.textarea.value = text;
    useStore.getState().patchUserSettings({ custom_instructions: text });
    refresh(current);
  };
  const close = (): void => {
    clearElement(panel);
    actions.hidden = false;
  };
  const handlers = {
    load: () => instructionsReview.review(),
    // Typing during the Review is saved first, or a later save would undo the change
    apply: async (suggestion: SetupSuggestion) => {
      await saveInstructions();
      return instructionsReview.apply(suggestion);
    },
    reject: (suggestion: SetupSuggestion) => instructionsReview.reject(suggestion),
  };
  renderSetupReview<string>(panel, handlers, applied, close, REVIEW_TEXTS);
}

export function renderInstructionsSection(): HTMLElement[] {
  const textarea = createElement('textarea', {
    id: 'custom-instructions',
    class: 'field-input',
    rows: '9',
    maxlength: String(CHAR_LIMIT),
    placeholder: 'For example: Answer in Czech, briefly and to the point.',
    'aria-describedby': 'custom-instructions-hint',
  });
  textarea.value = savedInstructions();
  const count = createElement('span', { class: 'field-hint instructions-count', role: 'status' });
  const save = rowButton('instructions-save', 'Save instructions', () => void saveInstructions(), 'primary');
  const panel = createElement('div', { class: 'instructions-review' });
  const current: Field = { textarea, save, count };
  field = current;
  const actions = createElement('div', { class: 'instructions-actions' }, [
    createElement('div', { class: 'instructions-suggest' }, [
      rowButton('instructions-suggest-btn', 'Suggest changes', () => void startReview(current, actions, panel)),
      hint('Uses recent chats and memories'),
    ]),
    save,
  ]);
  textarea.addEventListener('input', () => refresh(current));
  refresh(current);
  // NOTE: no autofocus - focusing this field scrolled Settings on open
  return [
    createElement('div', { class: 'field' }, [
      createElement('label', { class: 'field-label', for: 'custom-instructions' }, ['How should Moneypenny respond?']),
      textarea,
      createElement('div', { class: 'instructions-note' }, [
        createElement('span', { id: 'custom-instructions-hint', class: 'field-hint' }, [
          'Applies to your chats, not to other family members.',
        ]),
        count,
      ]),
    ]),
    actions,
    panel,
  ];
}
