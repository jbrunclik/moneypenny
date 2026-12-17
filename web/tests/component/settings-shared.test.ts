/**
 * What the Settings rows are made of: a service's row (its state in words, not
 * colour alone), showing it anew in the open dialog, and the sign-in form
 * (what is missing, a refusal's own words, no password left behind).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/http';
import { POPUP_ID, rerenderService, serviceRow, signInForm, type SignInForm } from '@/components/settings/shared';

beforeEach(() => document.body.replaceChildren());

describe('serviceRow', () => {
  it('names the service and its state, as text', () => {
    const row = serviceRow({ id: 'x', name: '<b>X</b>', state: 'attention', status: 'Sign in again.', detail: 'Tasks' });
    expect(row.dataset.state).toBe('attention');
    expect(row.querySelector('.service-name')?.textContent).toBe('<b>X</b>');
    expect(row.querySelector('.service-status')?.textContent?.trim()).toBe('Sign in again.');
    expect(row.querySelector('.service-icon svg')).not.toBeNull();
    expect(row.querySelector('.service-actions')).toBeNull();
  });
});

describe('rerenderService', () => {
  it('replaces only its own row, and only in the open dialog', () => {
    const popup = document.createElement('div');
    popup.id = POPUP_ID;
    popup.append(
      serviceRow({ id: 'a', name: 'A', state: 'off', status: 'old' }),
      serviceRow({ id: 'b', name: 'B', state: 'off', status: 'old' })
    );
    rerenderService('a', serviceRow({ id: 'a', name: 'A', state: 'off', status: 'new' })); // closed: nothing happens
    document.body.append(popup);
    rerenderService('a', serviceRow({ id: 'a', name: 'A', state: 'connected', status: 'new' }));
    expect([...popup.querySelectorAll('.service-status')].map((s) => s.textContent?.trim())).toEqual(['new', 'old']);
  });
});

describe('signInForm', () => {
  const options = (onSubmit: SignInForm['onSubmit']): SignInForm => ({
    className: 'x',
    fields: [
      { id: 'mail', label: 'Email', type: 'email', autocomplete: 'email' },
      { id: 'pass', label: 'Password', type: 'password', autocomplete: 'current-password' },
    ],
    submitLabel: 'Connect',
    busyLabel: 'Connecting…',
    missing: 'Enter both.',
    failed: 'It did not work.',
    onSubmit,
    onCancel: () => undefined,
  });
  const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event('submit', { cancelable: true }));
  function mount(onSubmit: SignInForm['onSubmit'], mail: string, pass: string): HTMLFormElement {
    const form = signInForm(options(onSubmit));
    document.body.replaceChildren(form);
    const set = (id: string, value: string): void => {
      const input = form.querySelector<HTMLInputElement>(`#${id}`);
      if (input) input.value = value;
    };
    set('mail', mail);
    set('pass', pass);
    return form;
  }
  const error = (form: HTMLFormElement) => form.querySelector('.field-error')?.textContent;

  it('says what is missing and goes to the empty field', () => {
    const onSubmit = vi.fn();
    const form = mount(onSubmit, 'me@example.com', '');
    submit(form);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(error(form)).toBe('Enter both.');
    expect(document.activeElement?.id).toBe('pass');
  });

  it('sends the trimmed email and the password as typed, once', async () => {
    let finish: () => void = () => undefined;
    const onSubmit = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const form = mount(onSubmit, ' me@example.com ', ' secret ');
    submit(form);
    submit(form);
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
    expect(button?.textContent).toBe('Connecting…');
    expect(onSubmit.mock.calls).toEqual([[['me@example.com', ' secret ']]]);
    finish();
    await vi.waitFor(() => expect(button?.disabled).toBe(false));
    expect(form.querySelector<HTMLInputElement>('#pass')?.value).toBe('');
  });

  it.each([
    [new ApiError('Invalid credentials', 401), 'Invalid credentials'],
    [new Error('socket'), 'It did not work.'],
  ])('shows why it failed and drops the password', async (reason, text) => {
    const form = mount(() => Promise.reject(reason), 'me@example.com', 'secret');
    submit(form);
    await vi.waitFor(() => expect(error(form)).toBe(text));
    expect(form.querySelector<HTMLInputElement>('#pass')?.value).toBe('');
    expect(form.querySelector<HTMLInputElement>('#mail')?.value).toBe('me@example.com');
  });
});
