/**
 * The planner's top bar: what it offers and what each action does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderPlannerHeader } from '@/core/planner-header';
import { showConfirm } from '@/components/Modal';

vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn() }));

const onPlanNextWeek = vi.fn();
const onRefresh = vi.fn();
const onClearChat = vi.fn();

function pick(label: string): void {
  document.querySelector<HTMLElement>('.chat-header-more')!.click();
  [...document.querySelectorAll<HTMLElement>('.action-sheet-item')].find((item) => item.textContent!.trim() === label)!.click();
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '<div id="chat-header"><div class="chat-header-content"></div></div><div id="messages"></div>';
  renderPlannerHeader({ onPlanNextWeek, onRefresh, onClearChat });
});

describe('planner top bar', () => {
  it('shows the page title with its two places and the menu', () => {
    expect(document.querySelector('.chat-header-title')!.textContent).toBe('Planner');
    expect([...document.querySelectorAll('.chat-header-link')].map((b) => b.textContent!.trim())).toEqual(['Today', 'Planner chat']);
  });

  it('plans next week only where there is something to plan with', () => {
    pick('Plan next week');
    expect(onPlanNextWeek).toHaveBeenCalledOnce();
    renderPlannerHeader({ onPlanNextWeek: null, onRefresh, onClearChat });
    expect(() => pick('Plan next week')).toThrow();
  });

  it('refreshes at once', () => {
    pick('Refresh planner');
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('clears the chat only once confirmed', async () => {
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    pick('Clear planner chat');
    await vi.waitFor(() => expect(showConfirm).toHaveBeenCalledOnce());
    expect(onClearChat).not.toHaveBeenCalled();

    vi.mocked(showConfirm).mockResolvedValueOnce(true);
    pick('Clear planner chat');
    await vi.waitFor(() => expect(onClearChat).toHaveBeenCalledOnce());
  });
});
