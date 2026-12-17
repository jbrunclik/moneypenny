/**
 * Settings, Notifications: the push switch in each of the device's states and
 * its test, the daily briefing (saved at once, put back on failure) and the
 * WhatsApp number (shown only when available, checked before it can be saved).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PushState, UserSettings } from '@/types/api';

const push = vi.hoisted(() => ({
  getPushState: vi.fn<() => Promise<PushState>>(),
  enablePush: vi.fn<() => Promise<PushState>>(),
  disablePush: vi.fn<() => Promise<PushState>>(),
  sendTestNotification: vi.fn<() => Promise<string>>(),
}));
const settingsApi = vi.hoisted(() => ({ update: vi.fn<(data: Partial<UserSettings>) => Promise<void>>() }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock('@/api/settings', () => ({ settings: settingsApi }));
vi.mock('@/components/Toast', () => ({ toast: toastMock }));

import { fetchPushState, renderNotificationsSection, setPushControls } from '@/components/settings/notifications';
import { useStore } from '@/state/store';

// What core/startup passes in (core/push)
setPushControls({
  getState: push.getPushState,
  enable: push.enablePush,
  disable: push.disablePush,
  sendTest: push.sendTestNotification,
});

function load(data: Partial<UserSettings>, state: PushState = 'not-subscribed'): void {
  useStore.getState().setUserSettings(data as UserSettings);
  useStore.getState().setPushState(state);
}

function mount(): void {
  document.body.replaceChildren(...renderNotificationsSection().filter((el) => el !== null));
}

function q<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not rendered`);
  return el;
}

const pushText = () => q('[data-section="push"]').textContent ?? '';
const change = (el: HTMLElement): boolean => el.dispatchEvent(new Event('change'));

/** Flip the push switch as a tap does. */
function togglePush(on: boolean): HTMLInputElement {
  const input = q<HTMLInputElement>('#push-enabled');
  input.checked = on;
  change(input);
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  settingsApi.update.mockResolvedValue(undefined);
  push.sendTestNotification.mockResolvedValue('sent');
  load({ daily_briefing: { enabled: false, time: '08:00', timezone: 'UTC' }, whatsapp_available: false });
});

describe('push section', () => {
  it.each<[PushState, string, boolean]>([
    ['subscribed', 'When an agent finishes', true],
    ['not-subscribed', 'When an agent finishes', true],
    ['denied', 'Blocked for this site', false],
    ['ios-needs-install', 'Home Screen', false],
    ['server-disabled', 'not set up on the server', false],
    ['unsupported', 'does not support notifications', false],
  ])('describes the %s state; the switch works only where it can', (state, text, usable) => {
    load({}, state);
    mount();
    expect(pushText()).toContain(text);
    expect(q<HTMLInputElement>('#push-enabled').disabled).toBe(!usable);
    expect(q<HTMLInputElement>('#push-enabled').checked).toBe(state === 'subscribed');
  });

  it("reads this device's push state through the controls startup passes in", async () => {
    push.getPushState.mockResolvedValue('subscribed');
    await expect(fetchPushState()).resolves.toBe('subscribed');
  });

  it('turns push on, which offers a test, and off', async () => {
    push.enablePush.mockResolvedValue('subscribed');
    push.disablePush.mockResolvedValue('not-subscribed');
    mount();
    expect(document.querySelector('.push-test')).toBeNull();
    togglePush(true);
    await vi.waitFor(() => expect(document.querySelector('.push-test')).not.toBeNull());
    togglePush(false);
    await vi.waitFor(() => expect(document.querySelector('.push-test')).toBeNull());
  });

  it('warns when the browser blocks the permission', async () => {
    push.enablePush.mockResolvedValue('denied');
    mount();
    togglePush(true);
    await vi.waitFor(() =>
      expect(toastMock.warning).toHaveBeenCalledWith('Notifications are blocked in your browser settings.')
    );
    expect(pushText()).toContain('Blocked for this site');
  });

  it('puts the switch back when turning on fails', async () => {
    push.enablePush.mockRejectedValue(new Error('boom'));
    mount();
    expect(togglePush(true).disabled).toBe(true);
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Couldn’t turn notifications on. Try again.'));
    expect(q<HTMLInputElement>('#push-enabled').checked).toBe(false);
    expect(q<HTMLInputElement>('#push-enabled').disabled).toBe(false);
  });

  it.each([
    ['sent', 'success', 'Test notification sent'],
    ['no_subscriptions', 'warning', 'No device has notifications on.'],
    [null, 'error', 'Couldn’t send a test notification.'],
  ] as const)('says how the test went (%s)', async (status, kind, text) => {
    load({}, 'subscribed');
    if (status) push.sendTestNotification.mockResolvedValue(status);
    else push.sendTestNotification.mockRejectedValue(new Error('boom'));
    mount();
    q('.push-test').click();
    await vi.waitFor(() => expect(toastMock[kind]).toHaveBeenCalledWith(text));
    expect(q<HTMLButtonElement>('.push-test').disabled).toBe(false);
  });
});

describe('daily briefing', () => {
  it('renders the stored settings', () => {
    load({ daily_briefing: { enabled: true, time: '07:30', timezone: 'Europe/Prague' } });
    mount();
    expect(q<HTMLInputElement>('#briefing-enabled').checked).toBe(true);
    expect(q<HTMLInputElement>('#briefing-time').value).toBe('07:30');
  });

  it('saves a change with the browser timezone', async () => {
    mount();
    q<HTMLInputElement>('#briefing-enabled').checked = true;
    q<HTMLInputElement>('#briefing-time').value = '06:45';
    change(q('#briefing-enabled'));
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    expect(settingsApi.update).toHaveBeenCalledWith({
      daily_briefing: { enabled: true, time: '06:45', timezone },
    });
    await vi.waitFor(() => expect(q<HTMLInputElement>('#briefing-time').disabled).toBe(false));
  });

  it('the time waits for the briefing to be on', async () => {
    load({ daily_briefing: { enabled: true, time: '08:00', timezone: 'UTC' } });
    mount();
    expect(q<HTMLInputElement>('#briefing-time').disabled).toBe(false);
    q<HTMLInputElement>('#briefing-enabled').checked = false;
    change(q('#briefing-enabled'));
    await vi.waitFor(() => expect(q<HTMLInputElement>('#briefing-time').disabled).toBe(true));
  });

  it('restores the controls when saving fails', async () => {
    settingsApi.update.mockRejectedValue(new Error('boom'));
    mount();
    q<HTMLInputElement>('#briefing-enabled').checked = true;
    q<HTMLInputElement>('#briefing-time').value = '05:00';
    change(q('#briefing-time'));
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Couldn’t save the daily briefing. Try again.'));
    expect(q<HTMLInputElement>('#briefing-enabled').checked).toBe(false);
    expect(q<HTMLInputElement>('#briefing-time').value).toBe('08:00');
  });
});

describe('whatsapp number', () => {
  it('is hidden when WhatsApp is not available', () => {
    mount();
    expect(document.getElementById('whatsapp-phone')).toBeNull();
  });

  function mountNumber(phone: string, typed: string): void {
    load({ whatsapp_available: true, whatsapp_phone: phone });
    mount();
    const input = q<HTMLInputElement>('#whatsapp-phone');
    expect(input.value).toBe(phone);
    input.value = typed;
    input.dispatchEvent(new Event('input'));
  }

  it('saves a changed number, without its spaces', async () => {
    mountNumber('+420777111222', ' +420 777 123 456 ');
    q('.whatsapp-save').click();
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('WhatsApp number saved'));
    expect(settingsApi.update).toHaveBeenCalledWith({ whatsapp_phone: '+420777123456' });
    expect(q<HTMLButtonElement>('.whatsapp-save').disabled).toBe(true);
  });

  it('has nothing to save while the number is the same', () => {
    mountNumber('+420777111222', '+420 777 111 222');
    expect(q<HTMLButtonElement>('.whatsapp-save').disabled).toBe(true);
  });

  it('asks for the country code once the number is finished', () => {
    mountNumber('', '777 123 456');
    expect(q('#whatsapp-phone-error').textContent).toBe('');
    change(q('#whatsapp-phone'));
    expect(q('#whatsapp-phone-error').textContent).toContain('Include the country code');
    expect(q<HTMLButtonElement>('.whatsapp-save').disabled).toBe(true);
  });

  it('says when saving failed', async () => {
    settingsApi.update.mockRejectedValue(new Error('boom'));
    mountNumber('', '+420777123456');
    q('.whatsapp-save').click();
    await vi.waitFor(() => expect(q('#whatsapp-phone-error').textContent).toBe('Couldn’t save this number. Try again.'));
    expect(q<HTMLButtonElement>('.whatsapp-save').disabled).toBe(false);
  });
});
