import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminOverview } from '@/types/api';
import { renderAdminOverview, openAdminPage } from '@/components/AdminPage';
import { closeDialog } from '@/components/Dialog';
import { admin } from '@/api/admin';
import { ApiError } from '@/api/http';
import { initPopupEscapeListener } from '@/utils/popupEscapeHandler';

function at<T>(items: ArrayLike<T>, i: number): T {
  const item = items[i];
  if (item === undefined) throw new Error(`no item at index ${i}`);
  return item;
}

const money = (usd: number) => ({ usd, formatted: `${(usd * 23).toFixed(2)} Kč` });

type LayoutCheck = AdminOverview['layout_checks'][number];

function layoutCheck(overrides: Partial<LayoutCheck> = {}): LayoutCheck {
  return {
    app_version: 'abc123',
    build_marker: 'kb20',
    invariant: 'composer_gap',
    shape: 'overlap',
    count: 1,
    users: 1,
    standalone_count: 1,
    last_seen: '2026-10-25T13:10:00',
    ios_version: '26.0',
    measurements: { vv_height: 471, keyboard_inset: 391, deviation: -24 },
    ...overrides,
  };
}

function overview(overrides: Partial<AdminOverview> = {}): AdminOverview {
  return {
    generated_at: '2026-10-25T15:00:00',
    currency: 'CZK',
    spend: {
      today: money(12.5),
      month: money(80),
      threshold: money(10),
      users: [
        { name: 'Jana', today: money(12), month: money(50), month_chats: 31, month_turns: 412, over_threshold: true },
        { name: '<b>Petr</b>', today: money(0.5), month: money(30), month_chats: 8, month_turns: 95, over_threshold: false },
      ],
      daily: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(26 + i).padStart(2, '0')}`,
        amount: money(i === 29 ? 12.5 : 2),
      })),
      by_feature: [
        { name: 'chat', amount: money(60) },
        { name: 'agents', amount: money(20) },
        { name: 'side', amount: money(4) },
      ],
      by_model: [{ name: 'gemini-4-hydrogen', amount: money(80) }],
      side_calls: [
        { name: 'memory_defrag', calls: 30, amount: money(3) },
        { name: 'title', calls: 412, amount: money(1) },
      ],
    },
    agents: {
      runs_7d: 14,
      failed_7d: 2,
      pending_approvals: 1,
      recent_failures: [
        { agent_name: 'Briefing', user_name: 'Jana', started_at: '2026-10-25T07:00:00', error: 'Timeout <x>' },
      ],
    },
    search: {
      degraded_today: true,
      providers: [
        { provider: 'brave', configured: true, used: 1000, quota: 1000, available: false },
        { provider: 'ddgs', configured: true, used: 0, quota: null, available: true },
      ],
    },
    quality: { turns_7d: 300, median_ms: 9000, p95_ms: 45000, tool_error_rate: 0.03 },
    system: {
      version: 'abc123',
      database_bytes: 258785280,
      files_bytes: 516935680,
      last_backup_at: '2026-10-25T02:26:00',
      latest_migration: '0068_unique_planner_conversation',
      users: 5,
    },
    browser_errors: [
      {
        kind: 'unhandled_rejection',
        message: 'TypeError: <img> is undefined',
        stack: 'TypeError: x\n    at renderList (main.js:2:5)',
        path: '#/chat/abc',
        app_version: 'abc123',
        count: 7,
        users: 2,
        last_seen: '2026-10-25T14:02:00',
      },
    ],
    layout_checks: [
      layoutCheck({ app_version: 'abc123', build_marker: 'kb20', count: 4, standalone_count: 3 }),
      layoutCheck({ app_version: 'abc123', build_marker: 'kb20', invariant: 'stranded_pan', shape: 'keyboard-open', count: 1, standalone_count: 1 }),
      layoutCheck({ app_version: 'old999', build_marker: 'kb19', count: 9, users: 2, standalone_count: 0 }),
    ],
    ...overrides,
  };
}

function render(data: AdminOverview): HTMLElement {
  const div = document.createElement('div');
  div.append(...renderAdminOverview(data));
  return div;
}

describe('renderAdminOverview', () => {
  it('shows the family totals and a row per person', () => {
    const page = render(overview());
    expect(page.querySelector('.money-lead')?.textContent).toContain('287.50 Kč today');
    expect(page.querySelectorAll('#admin-people tbody tr')).toHaveLength(2);
  });

  it('brings the first row of a fold into view when it opens, not the whole block', async () => {
    const page = render(overview());
    document.body.append(page);
    const fold = page.querySelector<HTMLDetailsElement>('.admin-fold');
    const first = fold?.querySelector<HTMLElement>('.disclosure-body li');
    if (!fold || !first) throw new Error('no fold');
    const reveal = vi.fn();
    first.scrollIntoView = reveal;
    fold.open = true;
    await new Promise((r) => setTimeout(r, 0));
    expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    page.remove();
  });

  it('shows how many chats and turns each person had this month', () => {
    const cells = [...at(render(overview()).querySelectorAll('#admin-people tbody tr'), 0).querySelectorAll('td')];
    expect(cells.map((c) => c.textContent)).toEqual(['Jana', expect.any(String), expect.any(String), '31', '412']);
  });

  it('lists side calls with their count and labels them by feature', () => {
    const page = render(overview());
    const side = [...page.querySelectorAll('.admin-side-calls li')].map((li) => li.textContent);
    expect(side).toEqual([expect.stringContaining('Memory defrag'), expect.stringContaining('Titles')]);
    expect(side[1]).toContain('412 calls');
    const features = [...page.querySelectorAll('.admin-shares li')].map((li) => li.textContent ?? '');
    expect(features.some((f) => f.startsWith('Side calls'))).toBe(true);
    expect(page.textContent).toContain('Chats and agent runs only.');
  });

  it('leaves the side-call list out when there were none', () => {
    const data = overview();
    data.spend.side_calls = [];
    expect(render(data).querySelector('.admin-side-calls')).toBeNull();
  });

  it('highlights a person past the daily threshold', () => {
    const rows = render(overview()).querySelectorAll('#admin-people tbody tr');
    expect(rows[0]?.querySelector('.ledger-warn')?.textContent).toBe('276.00 Kč');
    expect(rows[1]?.querySelector('.ledger-warn')).toBeNull();
  });

  it('escapes names and error messages', () => {
    const page = render(overview());
    expect(page.querySelector('b')).toBeNull();
    expect(page.textContent).toContain('<b>Petr</b>');
    expect(page.textContent).toContain('Timeout <x>');
  });

  const heights = (page: HTMLElement) =>
    [...page.querySelectorAll<HTMLElement>('.spend-bar')].map((bar) => parseFloat(bar.style.height));

  it('draws one bar per day, scaled to the busiest day', () => {
    const bars = heights(render(overview()));
    expect(bars).toHaveLength(30);
    expect(bars[29]).toBe(100);
    expect(bars[0]).toBe(16);
  });

  it('reads out any day of the chart, the latest first', () => {
    const page = render(overview());
    const input = page.querySelector<HTMLInputElement>('.spend-input');
    expect(page.querySelector('.spend-amount')?.textContent).toBe('287.50 Kč');
    if (input) input.value = '0';
    input?.dispatchEvent(new Event('input'));
    expect(page.querySelector('.spend-amount')?.textContent).toBe('46.00 Kč');
    expect(input?.getAttribute('aria-valuetext')).toContain('46.00 Kč');
    expect(page.querySelectorAll('.spend-bar-current')).toHaveLength(1);
  });

  it('copes with a month without spend', () => {
    const empty = overview();
    empty.spend.daily = empty.spend.daily.map((d) => ({ ...d, amount: money(0) }));
    expect(heights(render(empty)).every((h) => h === 0)).toBe(true);
  });

  it('flags exhausted search providers and the fallback', () => {
    const page = render(overview());
    expect(page.querySelector('.admin-search-degraded')).not.toBeNull();
    const rows = [...page.querySelectorAll('#admin-search tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent));
    expect(rows).toEqual([
      ['brave', '1000 of 1000', 'Used up or down'],
      ['ddgs', 'no limit', 'In use'],
    ]);
  });

  it('lists browser errors with how often, for how many and where', () => {
    const item = render(overview()).querySelector('.admin-browser-errors li');
    expect(item?.textContent).toContain('TypeError: <img> is undefined'); // escaped, as text
    expect(item?.querySelector('img')).toBeNull();
    expect(item?.textContent).toContain('7×');
    expect(item?.textContent).toContain('2 people');
    expect(item?.textContent).toContain('#/chat/abc');
    expect(item?.querySelector('details pre')?.textContent).toContain('renderList');
  });

  it('says when the browser reported no errors', () => {
    const page = render(overview({ browser_errors: [] }));
    expect(page.textContent).toContain('No browser errors in the last 7 days');
  });

  it('groups layout checks by build, the deployed one first and marked', () => {
    const builds = [...render(overview()).querySelectorAll('.admin-layout-build')];
    expect(builds.map((b) => b.querySelector('h5 span')?.textContent)).toEqual(['abc123 · kb20', 'old999 · kb19']);
    expect(at(builds, 0).querySelector('.admin-layout-current')?.textContent).toBe('Deployed');
    expect(at(builds, 1).querySelector('.admin-layout-current')).toBeNull();
    expect(at(builds, 0).querySelector('.admin-layout-total')?.textContent).toBe('5×');
    expect(at(builds, 0).querySelectorAll('li')).toHaveLength(2);
  });

  it('says what failed, how often, where and the latest numbers', () => {
    const [deployed, old] = [...render(overview()).querySelectorAll('.admin-layout-checks li')].filter(
      (li) => li.getAttribute('data-invariant') === 'composer_gap'
    );
    expect(deployed?.textContent).toContain('Composer off the keyboard');
    expect(deployed?.textContent).toContain('covered by it');
    expect(deployed?.textContent).toContain('4×');
    expect(deployed?.textContent).toContain('3 in the app, 1 in a tab');
    expect(deployed?.textContent).toContain('iOS 26.0');
    expect(deployed?.querySelector('details pre')?.textContent).toContain('keyboard_inset 391');
    expect(old?.textContent).toContain('2 people');
    expect(old?.textContent).toContain('browser tab');
  });

  it('escapes an unknown check and says when none failed', () => {
    const unknown = render(overview({ layout_checks: [layoutCheck({ invariant: '<i>new</i>', shape: '<b>x</b>' })] }));
    expect(unknown.querySelector('.admin-layout-checks i, .admin-layout-checks b')).toBeNull();
    expect(unknown.querySelector('.admin-layout-name')?.textContent).toBe('<i>new</i>');
    const none = render(overview({ layout_checks: [] }));
    expect(none.textContent).toContain('No layout check failed in the last 7 days');
  });

  it('shows response quality and system facts readably', () => {
    const text = render(overview()).textContent ?? '';
    expect(text).toContain('9.0 s');
    expect(text).toContain('3.0%');
    expect(text).toContain('247 MB');
    expect(text).toContain('0068_unique_planner_conversation');
  });
});

describe('openAdminPage', () => {
  afterEach(() => {
    closeDialog('admin-tools');
    vi.restoreAllMocks();
  });

  it('opens a dialog, loads the overview and closes on Escape', async () => {
    initPopupEscapeListener();
    vi.spyOn(admin, 'getOverview').mockResolvedValue(overview());
    await openAdminPage();
    const page = document.getElementById('admin-tools');
    expect(page?.querySelector('#admin-people')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.getElementById('admin-tools')).toBeNull();
  });

  it('offers the device checks: the dialog closes, then the run starts', async () => {
    vi.spyOn(admin, 'getOverview').mockResolvedValue(overview());
    vi.spyOn(admin, 'listDeviceCheckRuns').mockResolvedValue([]);
    const onRunDeviceChecks = vi.fn(() => {
      expect(document.getElementById('admin-tools')).toBeNull();
    });
    await openAdminPage({ onRunDeviceChecks });
    const section = document.querySelector('#admin-tools .device-check-fold');
    expect(section?.querySelector('summary')?.textContent).toContain('Device checks');
    section?.querySelector<HTMLButtonElement>('.device-check-run-btn')?.click();
    expect(onRunDeviceChecks).toHaveBeenCalledOnce();
  });

  it('has no device checks without a runner', async () => {
    vi.spyOn(admin, 'getOverview').mockResolvedValue(overview());
    await openAdminPage();
    expect(document.querySelector('.device-check-fold')).toBeNull();
  });

  it('shows an error state when the overview fails to load', async () => {
    vi.spyOn(admin, 'getOverview').mockRejectedValue(new Error('403'));
    await openAdminPage();
    expect(document.getElementById('admin-tools')?.textContent).toContain('Couldn’t load the family’s numbers');
  });
});

describe('model provider', () => {
  afterEach(() => {
    closeDialog('admin-tools');
    vi.restoreAllMocks();
  });

  async function openWith(state: { active: 'gemini' | 'openai'; available: ('gemini' | 'openai')[] }) {
    vi.spyOn(admin, 'getOverview').mockResolvedValue(overview());
    vi.spyOn(admin, 'getModelProvider').mockResolvedValue(state);
    await openAdminPage();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('.model-provider-option')).toHaveLength(2);
    });
    return document.querySelector<HTMLElement>('.model-provider-field');
  }

  function option(section: HTMLElement | null, provider: string): HTMLButtonElement {
    const button = section?.querySelector<HTMLButtonElement>(`.model-provider-option[data-provider="${provider}"]`);
    if (!button) throw new Error(`no ${provider} option`);
    return button;
  }

  it('renders both providers, the active one pressed', async () => {
    const section = await openWith({ active: 'gemini', available: ['gemini', 'openai'] });
    expect(option(section, 'gemini').getAttribute('aria-pressed')).toBe('true');
    expect(option(section, 'openai').getAttribute('aria-pressed')).toBe('false');
    expect(option(section, 'openai').disabled).toBe(false);
  });

  it('disables a provider without credentials', async () => {
    const section = await openWith({ active: 'gemini', available: ['gemini'] });
    expect(option(section, 'openai').disabled).toBe(true);
    expect(option(section, 'openai').textContent).toContain('(not set up)');
  });

  it('switches the provider on click', async () => {
    const section = await openWith({ active: 'gemini', available: ['gemini', 'openai'] });
    const put = vi
      .spyOn(admin, 'setModelProvider')
      .mockResolvedValue({ active: 'openai', available: ['gemini', 'openai'] });
    option(section, 'openai').click();
    expect(put).toHaveBeenCalledWith('openai');
    await vi.waitFor(() => {
      expect(option(section, 'openai').getAttribute('aria-pressed')).toBe('true');
    });
  });

  it('shows the refusal when a switch fails', async () => {
    const section = await openWith({ active: 'gemini', available: ['gemini', 'openai'] });
    vi.spyOn(admin, 'setModelProvider').mockRejectedValue(new Error('openai has no credentials'));
    option(section, 'openai').click();
    await vi.waitFor(() => {
      expect(section?.querySelector('.model-provider-status')?.textContent).toContain('Couldn’t change the provider');
    });
    expect(option(section, 'gemini').getAttribute('aria-pressed')).toBe('true');
  });

  it("shows the server's reason when it refuses the switch", async () => {
    const section = await openWith({ active: 'gemini', available: ['gemini', 'openai'] });
    const reason = 'The openai provider has no credentials: set FOUNDRY_ENDPOINT and FOUNDRY_API_KEY.';
    vi.spyOn(admin, 'setModelProvider').mockRejectedValue(new ApiError(reason, 400));
    option(section, 'openai').click();
    await vi.waitFor(() => {
      expect(section?.querySelector('.model-provider-status')?.textContent).toBe(reason);
    });
  });
});
