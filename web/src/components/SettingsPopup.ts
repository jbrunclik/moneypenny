/**
 * Settings: one dialog of a fixed size with four sections, so switching
 * between them moves nothing but the body. Tabs on a wide screen, a picker on
 * a phone. Each section's content and handlers live in ./settings/<section>.ts.
 */
import { todoist, calendar, garmin, rouvy } from '../api/integrations';
import { settings } from '../api/settings';
import { useStore } from '../state/store';
import type { PushState } from '../types/api';
import { createElement } from '../utils/dom';
import { openDialog, type Dialog } from './Dialog';
import { selectInput } from './form-parts';
import { createErrorLine, createLoadingLine } from './PageParts';
import { renderAppearanceSection } from './settings/appearance';
import { loadCalendarSelection } from './settings/calendar';
import { resetGarminState } from './settings/garmin';
import { leaveInstructions, renderInstructionsSection } from './settings/instructions';
import { renderIntegrationsSection } from './settings/integrations';
import { fetchPushState, renderNotificationsSection } from './settings/notifications';
import { resetRouvyState } from './settings/rouvy';
import { log, POPUP_ID } from './settings/shared';

const SECTIONS = [
  ['appearance', 'Appearance', renderAppearanceSection],
  ['integrations', 'Integrations', renderIntegrationsSection],
  ['notifications', 'Notifications', renderNotificationsSection],
  ['instructions', 'AI instructions', renderInstructionsSection],
] as const;

export type SettingsSection = (typeof SECTIONS)[number][0];

/** Show a section: its tab, the picker and the body, read from its top. */
function showSection(nav: HTMLElement, key: string): void {
  for (const tab of nav.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const on = tab.dataset.settingsTab === key;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  const picker = nav.querySelector('select');
  if (picker) picker.value = key;
  const body = nav.parentElement?.querySelector('.info-popup-body');
  for (const panel of body?.querySelectorAll<HTMLElement>('[data-settings-section]') ?? []) {
    panel.hidden = panel.dataset.settingsSection !== key;
  }
  if (body) body.scrollTop = 0;
}

/** Arrow keys walk the tabs, as in any tab list. */
function onTabKey(nav: HTMLElement, e: KeyboardEvent): void {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  const tabs = [...nav.querySelectorAll<HTMLElement>('[role="tab"]')];
  const now = tabs.findIndex((tab) => tab === document.activeElement);
  const next = tabs[(now + step + tabs.length) % tabs.length];
  if (now < 0 || !next) return;
  e.preventDefault();
  showSection(nav, next.dataset.settingsTab ?? '');
  next.focus();
}

function createNav(start: SettingsSection): HTMLElement {
  const picker = selectInput({ class: 'field-input settings-picker', 'aria-label': 'Settings section' }, SECTIONS.map(([key, label]) => [key, label] as const), start);
  const tabs = createElement(
    'div',
    { class: 'segments settings-tabs', role: 'tablist', 'aria-label': 'Settings sections' },
    SECTIONS.map(([key, label]) =>
      createElement(
        'button',
        { type: 'button', class: 'segment', role: 'tab', id: `settings-tab-${key}`, 'data-settings-tab': key },
        [label]
      )
    )
  );
  const nav = createElement('div', { class: 'settings-nav' }, [tabs, picker]);
  picker.addEventListener('change', () => showSection(nav, picker.value));
  tabs.addEventListener('keydown', (e) => onTabKey(nav, e));
  tabs.addEventListener('click', (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    if (tab?.dataset.settingsTab) showSection(nav, tab.dataset.settingsTab);
  });
  return nav;
}

/** Warn and fall back to null when an integration status fetch fails. */
function statusOrNull<T>(promise: Promise<T>, what: string): Promise<T | null> {
  return promise.catch((err) => {
    log.warn(`Failed to fetch ${what} status`, { error: err });
    return null;
  });
}

/**
 * Fetch settings, every integration status and the push state in
 * parallel, and hand each to the section module that owns it.
 */
async function loadAllSettings(): Promise<{ calendarConnected: boolean }> {
  const [settingsData, todoistData, calendarData, garminData, rouvyData, pushStateData] = await Promise.all([
    settings.get(),
    statusOrNull(todoist.getStatus(), 'Todoist'),
    statusOrNull(calendar.getStatus(), 'Google Calendar'),
    statusOrNull(garmin.getStatus(), 'Garmin'),
    statusOrNull(rouvy.getStatus(), 'Rouvy'),
    fetchPushState().catch((err): PushState => {
      log.warn('Failed to determine push state', { error: err });
      return 'unsupported';
    }),
  ]);

  const store = useStore.getState();
  store.setUserSettings(settingsData);
  store.setPushState(pushStateData);
  store.setIntegrationStatus('todoist', todoistData);
  store.setIntegrationStatus('calendar', calendarData);
  resetGarminState(garminData);
  resetRouvyState(rouvyData);
  log.info('Settings loaded', {
    instructionsLength: settingsData.custom_instructions.length,
    hasWhatsappPhone: !!settingsData.whatsapp_phone,
    whatsappAvailable: settingsData.whatsapp_available ?? false,
    todoistConnected: todoistData?.connected ?? false,
    calendarConnected: calendarData?.connected ?? false,
    garminConnected: garminData?.connected ?? false,
  });
  return { calendarConnected: !!calendarData?.connected && !calendarData.needs_reconnect };
}

async function fill(dialog: Dialog, nav: HTMLElement): Promise<void> {
  const title = 'Settings';
  dialog.show({ title, body: [createLoadingLine('Loading settings…')] });
  try {
    const { calendarConnected } = await loadAllSettings();
    const body = SECTIONS.map(([key, , render]) =>
      createElement(
        'div',
        { class: 'settings-section', role: 'tabpanel', 'aria-labelledby': `settings-tab-${key}`, 'data-settings-section': key },
        render()
      )
    );
    dialog.show({ title, body });
    showSection(nav, nav.querySelector('select')?.value ?? SECTIONS[0][0]);
    if (calendarConnected) await loadCalendarSelection();
  } catch (error) {
    log.error('Failed to load settings', { error });
    const retry = createErrorLine('Couldn’t load your settings', 'Check your connection and try again.', () => void fill(dialog, nav));
    dialog.show({ title, body: [retry] });
  }
}

/** Open Settings, at a section of them if asked. */
export async function openSettingsPopup(section: SettingsSection = 'appearance'): Promise<void> {
  const nav = createNav(section);
  const dialog = openDialog({
    id: POPUP_ID,
    title: 'Settings',
    body: [],
    nav,
    className: 'dialog-tall settings',
    onClose: leaveInstructions,
  });
  showSection(nav, section);
  await fill(dialog, nav);
}
