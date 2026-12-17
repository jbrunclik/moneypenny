/**
 * The times on a planner card: each row can get another start or length
 * before the yes. The server checks it by the plan's rules (free time, the
 * task's deadline) and answers with the changed card, or with why not.
 */
import type { Proposal, TimeBlock } from '../../types/api';
import { createElement } from '../../utils/dom';
import { EDIT_ICON, createIconButton } from '../../utils/icons';

const EDITOR_CLASS = 'time-block-editor';
const FAILED_TEXT = 'Couldn’t check that time. Try again.';

/** Ask for the change; rejects with the server's reason as its message. */
export type EditBlock = (proposalId: string, blockId: string, start: string, minutes: number) => Promise<Proposal>;

interface EditorOptions {
  proposalId: string;
  edit: EditBlock;
  onChanged: (proposal: Proposal) => void;
}

function field(label: string, input: HTMLInputElement): HTMLElement {
  return createElement('label', { class: 'field' }, [createElement('span', { class: 'field-label' }, [label]), input]);
}

function refusal(error: unknown): string {
  const { status, message } = error as { status?: number; message?: string };
  return status === 400 && message ? message : FAILED_TEXT;
}

function editor(block: TimeBlock, options: EditorOptions, close: () => void): HTMLFormElement {
  // The planner's wall clock is in the string; this device may be in another zone
  const [day, clock = ''] = block.start.split('T');
  const start = createElement('input', { type: 'time', class: 'field-input', value: clock.slice(0, 5), required: '' });
  const minutes = createElement('input', {
    type: 'number',
    class: 'field-input',
    value: String(block.minutes),
    min: '5',
    max: '720',
    step: '5',
    inputmode: 'numeric',
    required: '',
  });
  const error = createElement('p', { class: 'field-error', role: 'alert' });
  const update = createElement('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, ['Update']);
  const cancel = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, ['Cancel']);
  cancel.addEventListener('click', close);
  const form = createElement('form', { class: EDITOR_CLASS, 'aria-label': `Edit time for ${block.title}` }, [
    createElement('div', { class: 'time-block-editor__fields' }, [field('Start', start), field('Minutes', minutes)]),
    error,
    createElement('div', { class: 'time-block-editor__actions' }, [update, cancel]),
  ]);
  form.noValidate = true; // 37 minutes is fine: the step is only for the arrows
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const length = Math.round(Number(minutes.value));
    if (!start.value || !(length >= 5 && length <= 720)) {
      error.textContent = 'Give a start and a length of 5 to 720 minutes.';
      return;
    }
    error.textContent = '';
    update.disabled = true;
    options
      .edit(options.proposalId, block.id, `${day}T${start.value}`, length)
      .then(options.onChanged)
      .catch((reason: unknown) => {
        error.textContent = refusal(reason);
        update.disabled = false;
      });
  });
  return form;
}

/** Put an edit button on each of the card's rows (they are in the blocks' order). */
export function makeTimesEditable(rows: HTMLElement, blocks: readonly TimeBlock[], options: EditorOptions): void {
  blocks.forEach((block, index) => {
    const row = rows.children[index];
    const value = row?.querySelector('dd');
    if (!row || !value) return;
    const button = createIconButton(
      { class: 'time-block-edit-btn', title: `Edit time for ${block.title}`, 'aria-expanded': 'false' },
      EDIT_ICON
    );
    const close = (): void => {
      row.querySelector(`.${EDITOR_CLASS}`)?.remove();
      button.setAttribute('aria-expanded', 'false');
      button.focus();
    };
    button.addEventListener('click', () => {
      if (row.querySelector(`.${EDITOR_CLASS}`)) {
        close();
        return;
      }
      const form = editor(block, options, close);
      row.append(form);
      button.setAttribute('aria-expanded', 'true');
      form.querySelector('input')?.focus();
    });
    value.append(button);
  });
}
