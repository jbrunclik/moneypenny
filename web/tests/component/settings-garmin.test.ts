/**
 * Garmin in Settings: its row in every state, signing in with and without the
 * code step (the credentials are kept only until the code is accepted),
 * cancelling, and disconnecting after a question.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  connect: vi.fn<(email: string, password: string) => Promise<{ mfa_required?: boolean }>>(),
  submitMfa: vi.fn<(email: string, password: string, code: string) => Promise<unknown>>(),
  disconnect: vi.fn<() => Promise<void>>(),
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const showConfirm = vi.hoisted(() => vi.fn<() => Promise<boolean>>());

vi.mock('@/api/integrations', () => ({ garmin: api }));
vi.mock('@/components/Toast', () => ({ toast: toastMock }));
vi.mock('@/components/Modal', () => ({ showConfirm }));

import { renderGarminRow, resetGarminState } from '@/components/settings/garmin';
import { POPUP_ID } from '@/components/settings/shared';
import { ApiError } from '@/api/http';

const CONNECTED = { connected: true, connected_at: '2026-01-01', needs_reconnect: false };

function mount(): void {
  const popup = document.createElement('div');
  popup.id = POPUP_ID;
  popup.append(renderGarminRow());
  document.body.replaceChildren(popup);
}

function q<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not rendered`);
  return el;
}

const state = () => q('[data-service="garmin"]').dataset.state;
const error = () => q('.field-error').textContent;

function send(form: string, values: Record<string, string>): void {
  for (const [id, value] of Object.entries(values)) q<HTMLInputElement>(`#${id}`).value = value;
  q<HTMLFormElement>(form).dispatchEvent(new Event('submit', { cancelable: true }));
}

function signIn(): void {
  mount();
  q('.garmin-connect').click();
  send('.garmin-sign-in', { 'garmin-email': 'me@example.com', 'garmin-password': 'secret' });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.connect.mockResolvedValue({ mfa_required: false });
  api.submitMfa.mockResolvedValue({});
  api.disconnect.mockResolvedValue(undefined);
  showConfirm.mockResolvedValue(true);
  resetGarminState({ connected: false, connected_at: null, needs_reconnect: false });
});

describe('the Garmin row', () => {
  it('says when the status is not known', () => {
    resetGarminState(null);
    mount();
    expect(state()).toBe('unknown');
    expect(document.querySelector('.garmin-connect')).toBeNull();
  });

  it('opens the sign-in form from Connect, and Cancel closes it', () => {
    mount();
    expect(document.querySelector('.garmin-sign-in')).toBeNull();
    q('.garmin-connect').click();
    expect(document.activeElement?.id).toBe('garmin-email');
    q('.service-form-cancel').click();
    expect(document.querySelector('.garmin-sign-in')).toBeNull();
  });

  it('offers Reconnect for an expired session, with Disconnect beside it', () => {
    resetGarminState({ ...CONNECTED, needs_reconnect: true });
    mount();
    expect(state()).toBe('attention');
    expect(q('.garmin-connect').textContent).toBe('Reconnect Garmin');
    expect(q('.garmin-disconnect').textContent).toBe('Disconnect');
  });
});

describe('signing in to Garmin', () => {
  it('connects without a code', async () => {
    signIn();
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Garmin connected'));
    expect(api.connect).toHaveBeenCalledWith('me@example.com', 'secret');
    expect(state()).toBe('connected');
  });

  it('shows the refusal under the fields', async () => {
    api.connect.mockRejectedValue(new ApiError('Invalid credentials', 401));
    signIn();
    await vi.waitFor(() => expect(error()).toBe('Invalid credentials'));
    expect(state()).toBe('off');
  });

  describe('with a code', () => {
    beforeEach(async () => {
      api.connect.mockResolvedValue({ mfa_required: true });
      signIn();
      await vi.waitFor(() => expect(document.querySelector('.garmin-code')).not.toBeNull());
    });

    it('sends the credentials again with it', async () => {
      send('.garmin-code', { 'garmin-code': ' 123456 ' });
      await vi.waitFor(() => expect(state()).toBe('connected'));
      expect(api.submitMfa).toHaveBeenCalledWith('me@example.com', 'secret', '123456');
    });

    it('keeps the form when the code is refused', async () => {
      api.submitMfa.mockRejectedValue(new ApiError('Wrong code', 400));
      send('.garmin-code', { 'garmin-code': '000000' });
      await vi.waitFor(() => expect(error()).toBe('Wrong code'));
      expect(q<HTMLButtonElement>('.garmin-code [type="submit"]').disabled).toBe(false);
    });

    it('asks for an empty code', () => {
      send('.garmin-code', { 'garmin-code': '' });
      expect(error()).toBe('Enter the code from Garmin.');
      expect(api.submitMfa).not.toHaveBeenCalled();
    });

    it('cancelling goes back to the row', () => {
      q('.service-form-cancel').click();
      expect(document.querySelector('form')).toBeNull();
      expect(q('.garmin-connect').textContent).toBe('Connect');
    });
  });
});

describe('disconnecting Garmin', () => {
  beforeEach(() => {
    resetGarminState({ ...CONNECTED });
    mount();
  });

  it('asks first, then disconnects', async () => {
    q('.garmin-disconnect').click();
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Garmin disconnected'));
    expect(showConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Disconnect Garmin?' }));
    expect(state()).toBe('off');
  });

  it('does nothing when the question is declined', async () => {
    showConfirm.mockResolvedValue(false);
    q('.garmin-disconnect').click();
    await Promise.resolve();
    expect(api.disconnect).not.toHaveBeenCalled();
  });

  it('stays connected when it fails', async () => {
    api.disconnect.mockRejectedValue(new Error('boom'));
    q('.garmin-disconnect').click();
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Couldn’t disconnect Garmin. Try again.'));
    expect(state()).toBe('connected');
  });
});
