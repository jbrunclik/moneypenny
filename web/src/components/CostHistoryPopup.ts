/**
 * Cost history: this month's total, its days, and the months before it.
 */
import { costs } from '../api/costs';
import { useStore } from '../state/store';
import type { CostHistoryResponse } from '../types/api';
import { createElement } from '../utils/dom';
import { CHEVRON_RIGHT_ICON, createIconElement } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { formatDay, monthName, monthSoFar } from '../utils/relative-time';
import { closeDialog, openDialog, type Dialog } from './Dialog';
import { createErrorLine, createLoadingLine } from './PageParts';
import { ledger, moneyLead } from './money-parts';
import { toast } from './Toast';

const log = createLogger('cost-history');

const DIALOG_ID = 'cost-history-popup';
const TITLE = 'Cost history';
const MONTHS = 12;

export interface CostHistoryOptions {
  /** For an admin: on to the family's spending */
  onAdmin?: () => void;
}

/** A section's title with what can be done with it. */
function head(title: string, action: HTMLElement | null = null): HTMLElement {
  return createElement('div', { class: 'money-head' }, [createElement('h4', { class: 'settings-group-title' }, [title]), action]);
}

/** The days as tab-separated lines, for a spreadsheet. */
function copyDaysButton(days: CostHistoryResponse['days']): HTMLElement {
  const button = createElement('button', { type: 'button', class: 'btn btn-link btn-sm cost-copy' }, ['Copy table']);
  button.addEventListener('click', () => {
    const lines = [['Date', 'Cost'], ...days.map((d) => [d.date, d.formatted])].map((line) => line.join('\t'));
    navigator.clipboard
      .writeText(lines.join('\n'))
      .then(() => toast.success('Table copied'))
      .catch((error: unknown) => {
        log.error('Failed to copy the cost table', { error });
        toast.error('Couldn’t copy the table.');
      });
  });
  return button;
}

function adminRow(onAdmin: () => void): HTMLElement {
  const row = createElement('button', { type: 'button', class: 'money-link' }, [
    createElement('span', { class: 'switch-text' }, [
      'Admin tools',
      createElement('span', { class: 'field-hint' }, ['Family spending and AI providers']),
    ]),
    createIconElement('money-link-icon', CHEVRON_RIGHT_ICON),
  ]);
  row.addEventListener('click', () => {
    closeDialog(DIALOG_ID);
    onAdmin();
  });
  return row;
}

/** The dialog's body for a history (the current month leads it). */
export function renderCostHistory(data: CostHistoryResponse, options: CostHistoryOptions = {}): HTMLElement[] {
  const [current, ...earlier] = [...data.history].sort((a, b) => b.year - a.year || b.month - a.month);
  if (!current) return [];
  const name = useStore.getState().user?.name;
  const replies = (n: number): string => String(n);
  return [
    moneyLead([name, monthSoFar()].filter(Boolean).join(' · '), current.formatted, 'Your spending this month'),
    ...(data.days.length
      ? [
          head('Daily spending', copyDaysButton(data.days)),
          ledger({
            id: 'cost-days',
            label: 'Daily spending',
            head: ['Date', 'Cost'],
            rows: data.days.map((d) => [formatDay(d.date), d.formatted]),
            total: [`${monthName(current.month)} total`, current.formatted],
          }),
        ]
      : []),
    ...(earlier.length
      ? [
          head('Earlier months'),
          ledger({
            id: 'cost-months',
            label: 'Earlier months',
            head: ['Month', 'Replies', 'Cost'],
            rows: earlier.map((m) => [`${monthName(m.month)} ${m.year}`, replies(m.message_count), m.formatted]),
          }),
        ]
      : []),
    createElement('p', { class: 'field-hint money-note' }, [
      'Your chats and agent runs. Small background calls, such as naming a chat, are not included.',
    ]),
    ...(options.onAdmin ? [adminRow(options.onAdmin)] : []),
  ];
}

async function fill(dialog: Dialog, options: CostHistoryOptions): Promise<void> {
  dialog.show({ title: TITLE, body: [createLoadingLine('Loading your spending…')] });
  try {
    dialog.show({ title: TITLE, body: renderCostHistory(await costs.getCostHistory(MONTHS), options) });
  } catch (error) {
    log.error('Failed to load cost history', { error });
    const retry = createErrorLine('Couldn’t load your spending', 'Check your connection and try again.', () => void fill(dialog, options));
    dialog.show({ title: TITLE, body: [retry] });
  }
}

export async function openCostHistory(options: CostHistoryOptions = {}): Promise<void> {
  await fill(openDialog({ id: DIALOG_ID, title: TITLE, body: [], className: 'dialog-tall dialog-stack' }), options);
}
