/**
 * Settings: the loading line, the four sections once settings and every
 * integration status arrive (a failing status doesn't block them), Retry when
 * settings fail, the tabs, the phone picker and the ways to close.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserSettings } from '@/types/api';

const settingsApi = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
const integrations = vi.hoisted(() => {
  const status = (): { getStatus: ReturnType<typeof vi.fn> } => ({ getStatus: vi.fn() });
  return {
    todoist: status(),
    calendar: { ...status(), listCalendars: vi.fn(), getSelectedCalendars: vi.fn() },
    garmin: status(),
    rouvy: status(),
  };
});

vi.mock('@/api/settings', () => ({ settings: settingsApi }));
vi.mock('@/api/integrations', () => integrations);

import { openSettingsPopup } from '@/components/SettingsPopup';
import { destroyPopupEscapeListener, initPopupEscapeListener } from '@/utils/popupEscapeHandler';

const SETTINGS = { custom_instructions: '', whatsapp_available: false } as unknown as UserSettings;

const popup = () => document.getElementById('settings-popup');
const q = <T extends HTMLElement>(selector: string) => popup()?.querySelector<T>(selector) ?? null;
const all = (selector: string) => [...(popup()?.querySelectorAll<HTMLElement>(selector) ?? [])];
const shown = () => all('[data-settings-section]').filter((s) => !s.hidden).map((s) => s.dataset.settingsSection);

describe('SettingsPopup', () => {
  beforeAll(() => initPopupEscapeListener());
  afterAll(() => destroyPopupEscapeListener());

  beforeEach(() => {
    vi.clearAllMocks();
    settingsApi.get.mockResolvedValue(SETTINGS);
    integrations.todoist.getStatus.mockResolvedValue({ connected: false });
    integrations.calendar.getStatus.mockResolvedValue({ connected: false });
    integrations.garmin.getStatus.mockResolvedValue({ connected: false });
    integrations.rouvy.getStatus.mockResolvedValue({ connected: false });
  });

  it('says it is loading, then shows the sections', async () => {
    let resolve!: (s: UserSettings) => void;
    settingsApi.get.mockReturnValue(new Promise((r) => (resolve = r)));

    const opening = openSettingsPopup();
    expect(q('.loading-line')?.textContent).toBe('Loading settings…');

    resolve(SETTINGS);
    await opening;
    expect(q('.loading-line')).toBeNull();
    expect(all('[role="tab"]').map((t) => t.dataset.settingsTab)).toEqual([
      'appearance',
      'integrations',
      'notifications',
      'instructions',
    ]);
    expect(shown()).toEqual(['appearance']);
  });

  it('switches sections by tab, by arrow key and by the phone picker', async () => {
    await openSettingsPopup();

    q('[data-settings-tab="notifications"]')?.click();
    expect(q('[aria-selected="true"]')?.dataset.settingsTab).toBe('notifications');
    expect(shown()).toEqual(['notifications']);

    q('[data-settings-tab="notifications"]')?.focus();
    q('[data-settings-tab="notifications"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    expect(shown()).toEqual(['instructions']);
    expect((document.activeElement as HTMLElement).dataset.settingsTab).toBe('instructions');

    const picker = q<HTMLSelectElement>('.settings-picker');
    expect(picker?.value).toBe('instructions');
    if (picker) picker.value = 'integrations';
    picker?.dispatchEvent(new Event('change'));
    expect(shown()).toEqual(['integrations']);
  });

  it('opens at the section asked for', async () => {
    await openSettingsPopup('integrations');
    expect(shown()).toEqual(['integrations']);
  });

  it('still opens when an integration status fails, and says so in its row', async () => {
    integrations.garmin.getStatus.mockRejectedValue(new Error('down'));
    await openSettingsPopup();
    expect(shown()).toEqual(['appearance']);
    expect(q('[data-service="garmin"]')?.textContent).toContain('Couldn’t check the connection.');
  });

  it('loads the calendar choice only when the calendar is connected', async () => {
    await openSettingsPopup();
    expect(integrations.calendar.listCalendars).not.toHaveBeenCalled();

    integrations.calendar.getStatus.mockResolvedValue({ connected: true });
    integrations.calendar.listCalendars.mockResolvedValue({ calendars: [] });
    integrations.calendar.getSelectedCalendars.mockResolvedValue({ calendar_ids: [] });
    await openSettingsPopup();
    expect(integrations.calendar.listCalendars).toHaveBeenCalledOnce();
  });

  it('offers Retry when settings fail to load, and it loads them again', async () => {
    settingsApi.get.mockRejectedValueOnce(new Error('offline'));
    await openSettingsPopup();
    expect(q('.error-line')?.textContent).toContain('Couldn’t load your settings');

    q('.error-line button')?.click();
    await vi.waitFor(() => expect(shown()).toEqual(['appearance']));
    expect(settingsApi.get).toHaveBeenCalledTimes(2);
  });

  it('closes from the close button, the dimmed page and Escape', async () => {
    await openSettingsPopup();
    q('.info-popup-close')?.click();
    expect(popup()).toBeNull();

    await openSettingsPopup();
    popup()?.click();
    expect(popup()).toBeNull();

    await openSettingsPopup();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(popup()).toBeNull();
  });
});
