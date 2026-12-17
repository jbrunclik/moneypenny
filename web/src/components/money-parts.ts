/**
 * How Cost history and Admin show money: the total that leads, and the ledger
 * under it. Styles: components/money.css.
 */
import { createElement } from '../utils/dom';

/** Whose spending and over what time, the amount, what is in it. */
export function moneyLead(scope: string, amount: string, note: string): HTMLElement {
  return createElement('div', { class: 'money-lead' }, [
    createElement('span', { class: 'field-hint' }, [scope]),
    createElement('strong', { class: 'money-total' }, [amount]),
    createElement('span', { class: 'field-hint' }, [note]),
  ]);
}

interface LedgerCell {
  text: string;
  /** Worth a look: past a limit, out of service */
  warn?: boolean;
}

export interface Ledger {
  id?: string;
  label: string;
  /** The first column is words, the others are numbers at the right edge */
  head: readonly string[];
  rows: readonly (readonly (string | LedgerCell)[])[];
  total?: readonly string[];
}

export function ledger({ id, label, head, rows, total }: Ledger): HTMLElement {
  const cell = (value: string | LedgerCell): HTMLElement => {
    const { text, warn } = typeof value === 'string' ? { text: value, warn: false } : value;
    return createElement('td', warn ? { class: 'ledger-warn' } : {}, [text]);
  };
  const row = (values: readonly (string | LedgerCell)[]): HTMLElement => createElement('tr', {}, values.map(cell));
  return createElement('div', { class: 'ledger-frame' }, [
    createElement('table', { class: 'ledger', 'aria-label': label, ...(id ? { id } : {}) }, [
      createElement('thead', {}, [createElement('tr', {}, head.map((h) => createElement('th', { scope: 'col' }, [h])))]),
      createElement('tbody', {}, rows.map(row)),
      !!total && createElement('tfoot', {}, [row(total)]),
    ]),
  ]);
}
