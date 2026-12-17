/**
 * Settings, Appearance: the theme samples (the stored one pressed, a click
 * applies and saves a new one), the sidebar-preview
 * and swipe-to-delete toggles (stored per device, sidebar re-rendered) and
 * the primary language (saved immediately, restored on failure).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { UserSettings } from '@/types/api';

const theme = vi.hoisted(() => ({
  getStoredColorScheme: vi.fn(() => 'system' as 'light' | 'dark' | 'system'),
  saveColorScheme: vi.fn(),
  applyColorScheme: vi.fn(),
}));
const prefs = vi.hoisted(() => ({
  isSidebarPreviewsEnabled: vi.fn(() => true),
  setSidebarPreviewsEnabled: vi.fn(),
  areChatTitlesHidden: vi.fn(() => false),
  setChatTitlesHidden: vi.fn(),
  getSwipeQuickAction: vi.fn(() => 'archive' as 'archive' | 'delete'),
  setSwipeQuickAction: vi.fn(),
  TEXT_SIZES: ['default', 'large', 'larger'] as const,
  getTextSize: vi.fn(() => 'default' as const),
  setTextSize: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({ update: vi.fn<(data: Partial<UserSettings>) => Promise<void>>() }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const renderConversationsList = vi.hoisted(() => vi.fn());

vi.mock('@/utils/theme', () => theme);
vi.mock('@/utils/preferences', () => prefs);
vi.mock('@/api/settings', () => ({ settings: settingsApi }));
vi.mock('@/components/Toast', () => ({ toast: toastMock }));
vi.mock('@/components/Sidebar', () => ({ renderConversationsList }));

import { renderAppearanceSection } from '@/components/settings/appearance';
import { useStore } from '@/state/store';

function mount(): void {
  document.body.replaceChildren(...renderAppearanceSection());
}

const change = (el: HTMLElement): boolean => el.dispatchEvent(new Event('change', { bubbles: true }));

function q<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not rendered`);
  return el;
}

const selectedScheme = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.theme-sample[aria-pressed="true"]')).map(
    (o) => o.dataset.colorScheme
  );

beforeEach(() => {
  vi.clearAllMocks();
  settingsApi.update.mockResolvedValue(undefined);
  theme.getStoredColorScheme.mockReturnValue('system');
  prefs.isSidebarPreviewsEnabled.mockReturnValue(true);
  prefs.getSwipeQuickAction.mockReturnValue('archive');
  useStore.getState().setUserSettings({ preferred_language: '' } as UserSettings);
});

describe('color scheme', () => {
  it('marks the stored scheme as selected', () => {
    theme.getStoredColorScheme.mockReturnValue('dark');
    mount();
    expect(selectedScheme()).toEqual(['dark']);
  });

  it('applies and saves a newly picked scheme', () => {
    mount();
    q('[data-color-scheme="light"]').click();
    expect(selectedScheme()).toEqual(['light']);
    expect(theme.saveColorScheme).toHaveBeenCalledWith('light');
    expect(theme.applyColorScheme).toHaveBeenCalledWith('light');
  });

  it('does nothing when the current scheme is picked again', () => {
    mount();
    q('[data-color-scheme="system"]').click();
    expect(theme.saveColorScheme).not.toHaveBeenCalled();
  });
});

describe('device toggles', () => {
  it('reflect the stored preferences', () => {
    prefs.isSidebarPreviewsEnabled.mockReturnValue(false);
    prefs.getSwipeQuickAction.mockReturnValue('delete');
    mount();
    expect(q<HTMLInputElement>('#sidebar-previews-enabled').checked).toBe(false);
    expect(q<HTMLInputElement>('#swipe-quick-delete').checked).toBe(true);
  });

  it('store the sidebar-preview toggle and re-render the sidebar', () => {
    mount();
    const box = q<HTMLInputElement>('#sidebar-previews-enabled');
    box.checked = false;
    change(box);
    expect(prefs.setSidebarPreviewsEnabled).toHaveBeenCalledWith(false);
    expect(renderConversationsList).toHaveBeenCalledTimes(1);
  });

  it('store the swipe action as delete or archive', () => {
    mount();
    const box = q<HTMLInputElement>('#swipe-quick-delete');
    box.checked = true;
    change(box);
    box.checked = false;
    change(box);
    expect(prefs.setSwipeQuickAction.mock.calls).toEqual([['delete'], ['archive']]);
    expect(renderConversationsList).toHaveBeenCalledTimes(2);
  });
});

describe('primary language', () => {
  it('selects the stored language', () => {
    useStore.getState().setUserSettings({ preferred_language: 'German' } as UserSettings);
    mount();
    expect(q<HTMLSelectElement>('#preferred-language').value).toBe('German');
  });

  it('saves a new language, and going back to automatic', async () => {
    mount();
    const select = q<HTMLSelectElement>('#preferred-language');
    select.value = 'Czech';
    change(select);
    await vi.waitFor(() => expect(useStore.getState().userSettings?.preferred_language).toBe('Czech'));
    select.value = '';
    change(select);
    await vi.waitFor(() => expect(useStore.getState().userSettings?.preferred_language).toBe(''));
    expect(settingsApi.update.mock.calls).toEqual([[{ preferred_language: 'Czech' }], [{ preferred_language: '' }]]);
  });

  it('restores the previous language when saving fails', async () => {
    settingsApi.update.mockRejectedValue(new Error('boom'));
    useStore.getState().setUserSettings({ preferred_language: 'English' } as UserSettings);
    mount();
    const select = q<HTMLSelectElement>('#preferred-language');
    select.value = 'Polish';
    change(select);
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Couldn’t save the language. Try again.'));
    expect(select.value).toBe('English');
  });
});

describe('text size', () => {
  it('marks the stored size and saves a newly picked one', () => {
    prefs.getTextSize.mockReturnValue('default');
    mount();
    const select = q<HTMLSelectElement>('#text-size');
    expect(select.value).toBe('default');

    select.value = 'larger';
    change(select);

    expect(prefs.setTextSize).toHaveBeenCalledWith('larger');
  });
});
