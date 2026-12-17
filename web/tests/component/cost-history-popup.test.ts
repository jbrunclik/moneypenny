/**
 * Cost history: this month leads, its days follow, the months before it are
 * listed newest first; the days can be copied; admins get the way on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CostHistoryResponse } from '@/types/api';

const getCostHistory = vi.hoisted(() => vi.fn());
vi.mock('@/api/costs', () => ({ costs: { getCostHistory } }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/Toast', () => ({ toast: toastMock }));

import { openCostHistory, renderCostHistory } from '@/components/CostHistoryPopup';

type Month = CostHistoryResponse['history'][number];

function month(year: number, m: number, total: number, messages: number): Month {
  return { year, month: m, total_usd: total / 25, total, currency: 'CZK', formatted: `${total.toFixed(2)} Kč`, message_count: messages };
}

const history = (overrides: Partial<CostHistoryResponse> = {}): CostHistoryResponse => ({
  user_id: 'u1',
  history: [month(2026, 8, 100, 10), month(2026, 10, 50.5, 4), month(2025, 12, 20, 2)],
  days: [
    { date: '2026-10-02', total: 25, formatted: '25.00 Kč' },
    { date: '2026-10-01', total: 25.5, formatted: '25.50 Kč' },
  ],
  ...overrides,
});

function render(...args: Parameters<typeof renderCostHistory>): HTMLElement {
  const div = document.createElement('div');
  div.append(...renderCostHistory(...args));
  return div;
}

const rows = (root: HTMLElement, id: string) =>
  [...root.querySelectorAll(`#${id} tbody tr`)].map((tr) => [...tr.children].map((td) => td.textContent));

describe('cost history', () => {
  beforeEach(() => vi.clearAllMocks());

  it('leads with this month, then its days and the earlier months, newest first', () => {
    const page = render(history());
    expect(page.querySelector('.money-total')?.textContent).toBe('50.50 Kč');
    expect(rows(page, 'cost-days').map((r) => r[1])).toEqual(['25.00 Kč', '25.50 Kč']);
    expect(page.querySelector('#cost-days tfoot')?.textContent).toBe('October total50.50 Kč');
    expect(rows(page, 'cost-months')).toEqual([
      ['August 2026', '10', '100.00 Kč'],
      ['December 2025', '2', '20.00 Kč'],
    ]);
  });

  it('leaves out a table with nothing in it', () => {
    const page = render(history({ history: [month(2026, 10, 0, 0)], days: [] }));
    expect(page.querySelector('table')).toBeNull();
    expect(page.querySelector('.money-total')?.textContent).toBe('0.00 Kč');
  });

  it('copies the days for a spreadsheet', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(history()).querySelector<HTMLElement>('.cost-copy')?.click();
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Table copied'));
    expect(writeText).toHaveBeenCalledWith('Date\tCost\n2026-10-02\t25.00 Kč\n2026-10-01\t25.50 Kč');
    vi.unstubAllGlobals();
  });

  it('gives an admin the way to the admin tools, closing first', async () => {
    expect(render(history()).querySelector('.money-link')).toBeNull();
    getCostHistory.mockResolvedValue(history());
    const onAdmin = vi.fn(() => expect(document.getElementById('cost-history-popup')).toBeNull());
    await openCostHistory({ onAdmin });
    document.querySelector<HTMLElement>('#cost-history-popup .money-link')?.click();
    expect(onAdmin).toHaveBeenCalledOnce();
  });

  it('offers Retry when it cannot load', async () => {
    getCostHistory.mockRejectedValueOnce(new Error('down')).mockResolvedValue(history());
    await openCostHistory();
    const popup = document.getElementById('cost-history-popup');
    expect(popup?.textContent).toContain('Couldn’t load your spending');
    popup?.querySelector<HTMLElement>('.error-line button')?.click();
    await vi.waitFor(() => expect(popup?.querySelector('.money-total')).not.toBeNull());
  });
});
