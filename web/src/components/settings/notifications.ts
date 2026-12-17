import { settings } from '../../api/settings';
import { useStore } from '../../state/store';
import type { DailyBriefingSettings, PushState } from '../../types/api';
import { createElement } from '../../utils/dom';
import { choiceRow, switchRow } from '../form-parts';
import { toast } from '../Toast';
import { hint, log, rowButton, settingsGroup } from './shared';

/** This device's push subscription (core/push), passed in at startup (F1). */
export interface PushControls {
  getState: () => Promise<PushState>;
  enable: () => Promise<PushState>;
  disable: () => Promise<PushState>;
  sendTest: () => Promise<string>;
}

// UI-local (F2): injected by startup (F1)
let pushControls: PushControls | null = null;

export function setPushControls(controls: PushControls): void {
  pushControls = controls;
}

/** This device's push state; 'unsupported' until startup passes the controls in. */
export function fetchPushState(): Promise<PushState> {
  if (!pushControls) {
    log.debug('Push controls not set');
    return Promise.resolve('unsupported');
  }
  return pushControls.getState();
}

const DEFAULT_BRIEFING: DailyBriefingSettings = { enabled: false, time: '08:00', timezone: 'UTC' };

/** The saved notification settings (store: settings slice). */
function saved(): { briefing: DailyBriefingSettings; whatsappPhone: string; whatsappAvailable: boolean } {
  const data = useStore.getState().userSettings;
  return {
    briefing: data?.daily_briefing ?? DEFAULT_BRIEFING,
    whatsappPhone: data?.whatsapp_phone || '',
    whatsappAvailable: data?.whatsapp_available ?? false,
  };
}

const PUSH_HINTS: Record<PushState, string> = {
  subscribed: 'When an agent finishes or needs you, and when a reply is ready after you left the chat.',
  'not-subscribed': 'When an agent finishes or needs you, and when a reply is ready after you left the chat.',
  denied: 'Blocked for this site. Allow notifications in your browser settings, then try again.',
  'ios-needs-install': 'On iPhone and iPad, add the app to your Home Screen first (Share, then Add to Home Screen).',
  'server-disabled': 'Notifications are not set up on the server.',
  unsupported: 'This browser does not support notifications.',
};

/** This device's notifications: the switch, and a test once they are on. */
function pushRows(): HTMLElement[] {
  const state = useStore.getState().pushState;
  const { element, input } = switchRow('push-enabled', state === 'subscribed', 'On this device', PUSH_HINTS[state]);
  input.disabled = state !== 'subscribed' && state !== 'not-subscribed';
  input.addEventListener('change', () => void togglePush(input));
  if (state !== 'subscribed') return [element];
  return [element, rowButton('push-test', 'Send a test', (button) => void testPush(button))];
}

function showPush(): void {
  document.querySelector('[data-section="push"]')?.replaceWith(pushGroup());
}

function pushGroup(): HTMLElement {
  return settingsGroup('Push notifications', pushRows(), 'push');
}

/** Runs in the tap itself: the browser's permission question requires it. */
async function togglePush(input: HTMLInputElement): Promise<void> {
  if (!pushControls) return;
  const enable = input.checked;
  input.disabled = true;
  try {
    const state = enable ? await pushControls.enable() : await pushControls.disable();
    useStore.getState().setPushState(state);
    if (state === 'denied') toast.warning('Notifications are blocked in your browser settings.');
  } catch (error) {
    log.error('Push toggle failed', { error, enable });
    toast.error(enable ? 'Couldn’t turn notifications on. Try again.' : 'Couldn’t turn notifications off. Try again.');
  } finally {
    showPush();
  }
}

async function testPush(button: HTMLButtonElement): Promise<void> {
  if (!pushControls) return;
  button.disabled = true;
  try {
    const status = await pushControls.sendTest();
    if (status === 'no_subscriptions') toast.warning('No device has notifications on.');
    else toast.success('Test notification sent');
  } catch (error) {
    log.error('Push test failed', { error });
    toast.error('Couldn’t send a test notification.');
  } finally {
    button.disabled = false;
  }
}

/** The daily briefing: on or off, and when. Both save at once. */
function briefingGroup(): HTMLElement {
  const { briefing } = saved();
  const enabled = switchRow(
    'briefing-enabled',
    briefing.enabled,
    'Send it every day',
    'Your day, tasks and readiness as a notification. It is also on the Agents page.'
  );
  const time = createElement('input', { type: 'time', id: 'briefing-time', class: 'field-input', value: briefing.time });
  const save = async (): Promise<void> => {
    const update: DailyBriefingSettings = {
      enabled: enabled.input.checked,
      time: time.value || DEFAULT_BRIEFING.time,
      // "08:00" means the morning where the user is
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    };
    try {
      await settings.update({ daily_briefing: update });
      useStore.getState().patchUserSettings({ daily_briefing: update });
    } catch (error) {
      log.error('Failed to update daily briefing', { error });
      toast.error('Couldn’t save the daily briefing. Try again.');
      const last = saved().briefing;
      enabled.input.checked = last.enabled;
      time.value = last.time;
    }
    time.disabled = !enabled.input.checked;
  };
  time.disabled = !briefing.enabled;
  enabled.input.addEventListener('change', () => void save());
  time.addEventListener('change', () => void save());
  return settingsGroup('Daily briefing', [enabled.element, choiceRow('Deliver at', '', time)], 'briefing');
}

// A country code and 7 to 15 digits (src/api/schemas/settings.py)
const PHONE_PATTERN = /^\+[1-9]\d{6,14}$/;

/** The WhatsApp number agents write to; saved with its own button. */
function whatsappGroup(): HTMLElement | null {
  const { whatsappAvailable, whatsappPhone } = saved();
  if (!whatsappAvailable) return null;
  const input = createElement('input', {
    type: 'tel',
    id: 'whatsapp-phone',
    class: 'field-input',
    autocomplete: 'tel',
    maxlength: '24',
    'aria-label': 'WhatsApp number',
    'aria-describedby': 'whatsapp-phone-error',
    value: whatsappPhone,
  });
  const error = createElement('p', { id: 'whatsapp-phone-error', class: 'field-error', 'aria-live': 'polite' });
  const number = (): string => input.value.replace(/[\s()-]/g, '');
  const valid = (): boolean => !number() || PHONE_PATTERN.test(number());
  const showError = (): void => {
    error.textContent = valid() ? '' : 'Include the country code, for example +420\u00a0777\u00a0123\u00a0456.';
    input.setAttribute('aria-invalid', String(!valid()));
  };
  const save = rowButton('whatsapp-save', 'Save number', (button) => void send(button), 'primary');
  const refresh = (): void => {
    save.disabled = !valid() || number() === saved().whatsappPhone;
  };
  const send = async (button: HTMLButtonElement): Promise<void> => {
    button.disabled = true;
    try {
      await settings.update({ whatsapp_phone: number() });
      useStore.getState().patchUserSettings({ whatsapp_phone: number() });
      toast.success(number() ? 'WhatsApp number saved' : 'WhatsApp number removed');
      log.info('WhatsApp phone saved', { hasPhone: !!number() });
    } catch (err) {
      log.error('Failed to save WhatsApp phone', { error: err });
      error.textContent = 'Couldn’t save this number. Try again.';
    }
    refresh();
  };
  // Said once the number is finished; taken back as soon as it is right
  input.addEventListener('change', showError);
  input.addEventListener('input', () => {
    if (valid()) showError();
    refresh();
  });
  refresh();
  return settingsGroup(
    'WhatsApp number',
    [createElement('div', { class: 'field' }, [input, error]), hint('Agents you give permission to can message you here.'), save],
    'whatsapp'
  );
}

export function renderNotificationsSection(): (HTMLElement | null)[] {
  return [pushGroup(), briefingGroup(), whatsappGroup()];
}
