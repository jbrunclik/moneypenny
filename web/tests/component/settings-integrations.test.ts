/**
 * Integrations settings tab: every integration field plus the device
 * location toggle. Enabling location asks for a fix right away and turns
 * the toggle back off (with the reason) when the browser can't give one.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { LocationFixResult } from '@/utils/location';

const location = vi.hoisted(() => ({
  isLocationSharingEnabled: vi.fn(() => false),
  setLocationSharingEnabled: vi.fn(),
  requestLocationFix: vi.fn<() => Promise<LocationFixResult>>(),
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/utils/location', () => location);
vi.mock('@/components/Toast', () => ({ toast: toastMock }));
/** A stand-in field: an empty div of that data-service. */
const field = vi.hoisted(() => (section: string) => (): HTMLElement => {
  const el = document.createElement('div');
  el.dataset.service = section;
  return el;
});
vi.mock('@/components/settings/todoist', () => ({ renderTodoistRow: field('todoist') }));
vi.mock('@/components/settings/calendar', () => ({ renderCalendarRow: field('calendar') }));
vi.mock('@/components/settings/garmin', () => ({ renderGarminRow: field('garmin') }));
vi.mock('@/components/settings/rouvy', () => ({ renderRouvyRow: field('rouvy') }));

import { renderIntegrationsSection } from '@/components/settings/integrations';

function mount(): HTMLInputElement {
  document.body.replaceChildren(...renderIntegrationsSection());
  const box = document.getElementById('location-sharing-enabled');
  if (!(box instanceof HTMLInputElement)) throw new Error('location toggle not rendered');
  return box;
}

beforeEach(() => {
  vi.clearAllMocks();
  location.isLocationSharingEnabled.mockReturnValue(false);
});

describe('integrations section', () => {
  it('lists every service, the one that most needs signing in first', () => {
    mount();
    const services = [...document.querySelectorAll<HTMLElement>('[data-service]')].map((el) => el.dataset.service);
    expect(services).toEqual(['garmin', 'calendar', 'todoist', 'rouvy']);
  });

  it('reflects the stored location preference', () => {
    location.isLocationSharingEnabled.mockReturnValue(true);
    expect(mount().checked).toBe(true);
  });
});

describe('location toggle', () => {
  it('disabling stores it without asking for a fix', () => {
    location.isLocationSharingEnabled.mockReturnValue(true);
    const box = mount();
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(location.setLocationSharingEnabled).toHaveBeenCalledWith(false);
    expect(location.requestLocationFix).not.toHaveBeenCalled();
  });

  it('enabling asks for a fix and confirms it', async () => {
    location.requestLocationFix.mockResolvedValue({
      ok: true,
      fix: { lat: 50, lon: 14, accuracy_m: 10, timestamp_ms: 0 },
    });
    const box = mount();
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(location.setLocationSharingEnabled).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Location sharing is on'));
    expect(box.checked).toBe(true);
  });

  it.each([
    ['denied', 'Location is blocked'],
    ['unsupported', 'does not share its location'],
    ['unavailable', 'couldn’t tell where it is'],
    ['timeout', 'took too long'],
  ] as const)('turns itself back off when the fix fails (%s)', async (reason, text) => {
    location.requestLocationFix.mockResolvedValue({ ok: false, reason });
    const box = mount();
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining(text)));
    expect(location.setLocationSharingEnabled).toHaveBeenLastCalledWith(false);
    expect(box.checked).toBe(false);
  });
});
