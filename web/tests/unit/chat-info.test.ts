/** What a chat has gathered, as menu items, and the line with its cost. */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ facts: vi.fn(), cost: vi.fn() }));
vi.mock('@/components/ScheduleIndicator', () => ({ schedulesMenuAction: () => null }));
vi.mock('@/components/FactsIndicator', () => ({ factsMenuAction: h.facts }));
vi.mock('@/components/CompactionIndicator', () => ({ compactionMenuAction: () => null }));
vi.mock('@/core/toolbar', () => ({ getOpenChatCost: h.cost }));

import { chatCostNote, chatInfoActions } from '@/core/chat-info';

describe('chat info', () => {
  it('lists only what the chat has', () => {
    h.facts.mockReturnValueOnce({ label: '3 facts' }).mockReturnValueOnce(null);
    expect(chatInfoActions()).toEqual([{ label: '3 facts' }]);
    expect(chatInfoActions()).toEqual([]);
  });

  it('words the cost, and says nothing while there is none', () => {
    h.cost.mockReturnValueOnce('3 Kč').mockReturnValue(null);
    expect(chatCostNote('c')).toBe('This chat has cost 3 Kč');
    expect(chatCostNote('c')).toBeUndefined();
    expect(chatCostNote(undefined)).toBeUndefined();
  });
});
