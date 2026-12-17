/** ROUVY in Settings: its row in every state, signing in and disconnecting. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  connect: vi.fn<(email: string, password: string) => Promise<{ connected: boolean }>>(),
  disconnect: vi.fn<() => Promise<void>>(),
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/api/integrations', () => ({ rouvy: api }));
vi.mock('@/components/Toast', () => ({ toast: toastMock }));
vi.mock('@/components/Modal', () => ({ showConfirm: () => Promise.resolve(true) }));

import { renderRouvyRow, resetRouvyState } from '@/components/settings/rouvy';
import { POPUP_ID } from '@/components/settings/shared';

const CONNECTED = { connected: true, connected_at: '2026-01-01', needs_reconnect: false };

function mount(): void {
  const popup = document.createElement('div');
  popup.id = POPUP_ID;
  popup.append(renderRouvyRow());
  document.body.replaceChildren(popup);
}

function q<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not rendered`);
  return el;
}

const state = () => q('[data-service="rouvy"]').dataset.state;

function signIn(): void {
  mount();
  q('.rouvy-connect').click();
  q<HTMLInputElement>('#rouvy-email').value = ' rider@example.com ';
  q<HTMLInputElement>('#rouvy-password').value = 'secret';
  q<HTMLFormElement>('.rouvy-sign-in').dispatchEvent(new Event('submit', { cancelable: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.connect.mockResolvedValue({ connected: true });
  api.disconnect.mockResolvedValue(undefined);
  resetRouvyState({ connected: false, connected_at: null, needs_reconnect: false });
});

describe('ROUVY in Settings', () => {
  it('says when the status is not known, or the session has expired', () => {
    resetRouvyState(null);
    mount();
    expect(state()).toBe('unknown');
    resetRouvyState({ ...CONNECTED, needs_reconnect: true });
    mount();
    expect(state()).toBe('attention');
    expect(q('.rouvy-connect').textContent).toBe('Reconnect ROUVY');
  });

  it('connects', async () => {
    signIn();
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('ROUVY connected'));
    expect(api.connect).toHaveBeenCalledWith('rider@example.com', 'secret');
    expect(state()).toBe('connected');
  });

  it('says when it could not connect', async () => {
    api.connect.mockRejectedValue(new Error('socket'));
    signIn();
    await vi.waitFor(() => expect(q('.field-error').textContent).toContain('Couldn’t connect to ROUVY.'));
    expect(state()).toBe('off');
  });

  it('disconnects, and stays connected when that fails', async () => {
    resetRouvyState({ ...CONNECTED });
    mount();
    api.disconnect.mockRejectedValueOnce(new Error('boom'));
    q('.rouvy-disconnect').click();
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Couldn’t disconnect ROUVY. Try again.'));
    expect(state()).toBe('connected');
    q('.rouvy-disconnect').click();
    await vi.waitFor(() => expect(state()).toBe('off'));
  });
});
