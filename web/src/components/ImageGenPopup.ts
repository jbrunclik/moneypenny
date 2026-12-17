import { costs } from '../api/costs';
import type { GeneratedImage } from '../types/api';
import { createElement } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { openDialog } from './Dialog';
import { detailRows } from './PageParts';

const log = createLogger('imagegen');

/** The cost of the message's images under the prompts, when there is one. */
async function addImageGenCost(prompts: HTMLElement, messageId: string): Promise<void> {
  try {
    const { image_generation_cost_formatted: cost } = await costs.getMessageCost(messageId);
    if (cost) prompts.after(detailRows([['Cost', cost]]));
  } catch (error) {
    // The prompts are what was asked for: say nothing about a missing cost
    log.warn('Failed to fetch message cost for image gen popup', { error });
  }
}

/** What the pictures of a message were drawn from, and what they cost. */
export async function openImageGenPopup(images: GeneratedImage[], messageId: string): Promise<void> {
  const prompts = images.map((img, index) =>
    createElement('li', {}, [
      images.length > 1 && createElement('span', { class: 'detail-number' }, [String(index + 1)]),
      createElement('span', { class: 'detail-text imagegen-prompt' }, [img.prompt]),
    ])
  );
  const list = createElement('ol', { class: 'detail-list' }, prompts);
  openDialog({
    id: 'imagegen-popup',
    title: images.length > 1 ? 'Image prompts' : 'Image prompt',
    className: 'dialog-stack',
    body: [list],
  });
  await addImageGenCost(list, messageId);
}
