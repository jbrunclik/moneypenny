/**
 * What the Settings sections are made of: a titled group, the row of a
 * connected service, and the form that connects one.
 */
import { ApiError } from '../../api/http';
import { createElement, getElementById } from '../../utils/dom';
import { CHECK_ICON, WARNING_ICON, createIconElement } from '../../utils/icons';
import { createLogger } from '../../utils/logger';
import { showConfirm } from '../Modal';

export const log = createLogger('settings-popup');

export const POPUP_ID = 'settings-popup';

/** A group of settings under its title. */
export function settingsGroup(title: string, children: (Node | null | false)[], section?: string): HTMLElement {
  return createElement('section', { class: 'settings-group', ...(section ? { 'data-section': section } : {}) }, [
    createElement('h4', { class: 'settings-group-title' }, [title]),
    ...children,
  ]);
}

export function hint(text: string): HTMLElement {
  return createElement('p', { class: 'field-hint settings-hint' }, [text]);
}

/** A button of the Settings rows; `className` is its hook. */
export function rowButton(
  className: string,
  label: string,
  onClick: (button: HTMLButtonElement) => void,
  kind: 'primary' | 'secondary' = 'secondary'
): HTMLButtonElement {
  const button = createElement('button', { type: 'button', class: `btn btn-${kind} btn-sm ${className}` }, [label]);
  button.addEventListener('click', () => onClick(button));
  return button;
}

export interface ServiceRow {
  /** Its key: the row is found again by it (rerenderService) */
  id: string;
  name: string;
  state: 'connected' | 'attention' | 'off' | 'unknown';
  status: string;
  /** What it is for, or who is signed in */
  detail?: string;
  actions?: HTMLElement[];
  /** Under the row: the sign-in form, the calendars */
  body?: HTMLElement | null;
}

/** A service: its name and how it is doing, then what can be done about it. */
export function serviceRow(row: ServiceRow): HTMLElement {
  const icon =
    row.state === 'connected' ? CHECK_ICON : row.state === 'attention' ? WARNING_ICON : null;
  return createElement('li', { class: 'service', 'data-service': row.id, 'data-state': row.state }, [
    createElement('div', { class: 'service-head' }, [
      createElement('div', { class: 'service-text' }, [
        createElement('h5', { class: 'service-name' }, [row.name]),
        createElement('span', { class: 'service-status' }, [icon && createIconElement('service-icon', icon), row.status]),
        !!row.detail && createElement('span', { class: 'field-hint' }, [row.detail]),
      ]),
      !!row.actions?.length && createElement('div', { class: 'service-actions' }, row.actions),
    ]),
    row.body ?? null,
  ]);
}

/** Show a service's row anew in the open Settings; does nothing when they are closed. */
export function rerenderService(id: string, row: HTMLElement): void {
  getElementById(POPUP_ID)?.querySelector(`[data-service="${id}"]`)?.replaceWith(row);
}

/** Disconnecting means signing in again to undo it, so it asks first. */
export function confirmDisconnect(name: string): Promise<boolean> {
  return showConfirm({
    title: `Disconnect ${name}?`,
    message: `Moneypenny stops using it until you connect ${name} again.`,
    confirmLabel: 'Disconnect',
    danger: true,
  });
}

interface SignInField {
  id: string;
  label: string;
  type: 'email' | 'password' | 'text';
  autocomplete: AutoFill;
  maxLength?: number;
}

export interface SignInForm {
  className: string;
  intro?: string;
  fields: SignInField[];
  note?: string;
  submitLabel: string;
  busyLabel: string;
  /** Shown when a field is empty */
  missing: string;
  /** Shown when the failure says nothing better */
  failed: string;
  /** Resolves once the row has been shown anew; a refusal's own words are shown */
  onSubmit: (values: string[]) => Promise<void>;
  onCancel: () => void;
}

/** Sign in to a service: its fields, and what went wrong under them. */
export function signInForm(options: SignInForm): HTMLFormElement {
  const inputs = options.fields.map((f) =>
    createElement('input', {
      id: f.id,
      type: f.type,
      class: 'field-input',
      autocomplete: f.autocomplete,
      ...(f.maxLength ? { maxlength: String(f.maxLength) } : {}),
    })
  );
  const error = createElement('p', { class: 'field-error', role: 'alert' });
  const submit = createElement('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, [options.submitLabel]);
  const form = createElement('form', { class: `service-form ${options.className}`, novalidate: '' }, [
    !!options.intro && hint(options.intro),
    ...options.fields.map((f, i) =>
      createElement('div', { class: 'field' }, [
        createElement('label', { class: 'field-label', for: f.id }, [f.label]),
        inputs[i] ?? null,
      ])
    ),
    !!options.note && hint(options.note),
    error,
    createElement('div', { class: 'service-form-actions' }, [
      submit,
      rowButton('service-form-cancel', 'Cancel', options.onCancel),
    ]),
  ]);

  const send = async (): Promise<void> => {
    if (submit.disabled) return;
    const values = inputs.map((input) => (input.type === 'password' ? input.value : input.value.trim()));
    if (values.some((v) => !v)) {
      error.textContent = options.missing;
      inputs[values.findIndex((v) => !v)]?.focus();
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    submit.textContent = options.busyLabel;
    try {
      await options.onSubmit(values);
    } catch (err) {
      log.error('Sign-in to a service failed', { error: err, form: options.className });
      error.textContent = err instanceof ApiError && err.message ? err.message : options.failed;
    } finally {
      // Never left in the page, whichever way it went
      for (const input of inputs) if (input.type === 'password') input.value = '';
      submit.disabled = false;
      submit.textContent = options.submitLabel;
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void send();
  });
  return form;
}
