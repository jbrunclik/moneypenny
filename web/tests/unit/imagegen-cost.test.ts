/**
 * The image prompts dialog: what each picture was drawn from, at once, and
 * their cost under them when the message has one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getMessageCost = vi.hoisted(() => vi.fn());
vi.mock('@/api/costs', () => ({ costs: { getMessageCost } }));

import { openImageGenPopup } from '@/components/ImageGenPopup';
import type { GeneratedImage } from '@/types/api';

const image = (prompt: string): GeneratedImage => ({ prompt }) as GeneratedImage;
const popup = () => document.getElementById('imagegen-popup');

describe('image prompts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the prompt before its cost is known, then the cost', async () => {
    let answer: (v: unknown) => void = () => undefined;
    getMessageCost.mockReturnValue(new Promise((r) => (answer = r)));
    const opening = openImageGenPopup([image('a <b>cat</b>')], 'm1');
    expect(popup()?.querySelector('.imagegen-prompt')?.textContent).toBe('a <b>cat</b>');
    expect(popup()?.querySelector('.detail-rows')).toBeNull();

    answer({ image_generation_cost_formatted: '$0.04' });
    await opening;
    expect(getMessageCost).toHaveBeenCalledWith('m1');
    expect(popup()?.querySelector('.detail-rows')?.textContent).toContain('$0.04');
  });

  it('numbers several prompts', async () => {
    getMessageCost.mockResolvedValue({ image_generation_cost_formatted: null });
    await openImageGenPopup([image('one'), image('two')], 'm1');
    expect([...(popup()?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual(['1one', '2two']);
    expect(popup()?.querySelector('.detail-rows')).toBeNull();
  });

  it('says nothing about a cost it could not load', async () => {
    getMessageCost.mockRejectedValue(new Error('down'));
    await openImageGenPopup([image('one')], 'm1');
    expect(popup()?.querySelector('.imagegen-prompt')?.textContent).toBe('one');
    expect(popup()?.querySelector('.detail-rows')).toBeNull();
  });
});
