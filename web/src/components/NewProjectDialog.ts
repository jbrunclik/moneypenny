/**
 * New project: its name, and what a project is for. A name the server refuses
 * is explained in the form, which stays open.
 */
import { createElement } from '../utils/dom';
import { PROJECT_NAME_MAX_CHARS } from '../config';
import { openDialog } from './Dialog';

const DIALOG_ID = 'new-project-dialog';

/**
 * `create` resolves with what went wrong, or null once the project exists.
 * `onCancel` runs when it closes without one.
 */
export function showNewProjectDialog(create: (name: string) => Promise<string | null>, onCancel: () => void): void {
  let created = false;
  const error = createElement('p', { id: 'new-project-error', class: 'field-error', role: 'alert' });
  const input = createElement('input', {
    class: 'field-input',
    name: 'name',
    maxlength: String(PROJECT_NAME_MAX_CHARS),
    autocomplete: 'off',
    'aria-describedby': 'new-project-error',
  });
  const submit = createElement('button', { type: 'submit', form: 'new-project-form', class: 'btn btn-primary' }, ['Create project']);
  const cancel = createElement('button', { type: 'button', class: 'btn btn-secondary' }, ['Cancel']);
  const form = createElement('form', { id: 'new-project-form' }, [
    createElement('label', { class: 'field' }, [
      createElement('span', { class: 'field-label' }, ['Project name']),
      input,
      error,
      createElement('span', { class: 'field-hint' }, ['Its chats use the same instructions, memories and documents. Only you see it until you share it.']),
    ]),
  ]);
  form.noValidate = true;

  const save = async (): Promise<void> => {
    const name = input.value.trim();
    if (!name) {
      error.textContent = 'Enter a project name.';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    submit.disabled = true;
    const problem = await create(name);
    submit.disabled = false;
    if (problem) {
      error.textContent = problem;
      return;
    }
    created = true;
    dialog.close();
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void save();
  });
  input.addEventListener('input', () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  });

  const dialog = openDialog({
    id: DIALOG_ID,
    title: 'New project',
    body: [form],
    footer: [cancel, submit],
    onClose: () => {
      if (!created) onCancel();
    },
  });
  cancel.addEventListener('click', dialog.close);
  input.focus();
}
