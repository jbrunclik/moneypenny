import { costs } from '../api/costs';
import type { MessageCostResponse } from '../types/api';
import { createLogger } from '../utils/logger';
import { openDialog, type Dialog } from './Dialog';
import { createErrorLine, createLoadingLine, detailRows } from './PageParts';
import { moneyLead } from './money-parts';

const log = createLogger('message-cost');

const TITLE = 'Message cost';

function messageCost(data: MessageCostResponse): HTMLElement[] {
  return [
    moneyLead('This reply', data.formatted, `$${data.cost_usd.toFixed(6)}`),
    detailRows([
      ['Model', data.model],
      ['Input tokens', data.input_tokens.toLocaleString()],
      ['Output tokens', data.output_tokens.toLocaleString()],
      ['Total tokens', (data.input_tokens + data.output_tokens).toLocaleString()],
    ]),
  ];
}

async function fill(dialog: Dialog, messageId: string): Promise<void> {
  dialog.show({ title: TITLE, body: [createLoadingLine('Loading message cost…')] });
  try {
    dialog.show({ title: TITLE, body: messageCost(await costs.getMessageCost(messageId)) });
  } catch (error) {
    log.warn('Failed to fetch message cost', { error, messageId });
    const retry = createErrorLine('Couldn’t load message cost', 'Try again in a moment.', () => void fill(dialog, messageId));
    dialog.show({ title: TITLE, body: [retry] });
  }
}

export async function openMessageCostPopup(messageId: string): Promise<void> {
  await fill(openDialog({ id: 'message-cost-popup', title: TITLE, body: [], className: 'dialog-stack' }), messageId);
}
