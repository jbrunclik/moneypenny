/**
 * The agents' top bar: New agent on the page; back, Run now and the More menu
 * in an agent's chat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const info = vi.hoisted(() => ({ actions: [] as object[] }));
vi.mock('@/core/chat-info', () => ({ chatInfoActions: () => info.actions, chatCostNote: () => 'This chat has cost 3 Kč' }));

import { renderAgentHeader, renderAgentsHeader } from '@/core/agent-header';

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const menu = () => {
  q('.chat-header-more')?.click();
  return [...document.querySelectorAll<HTMLElement>('.action-sheet-item')];
};

beforeEach(() => {
  document.body.innerHTML = '<div id="chat-header"><div class="chat-header-content"></div></div>';
  info.actions = [];
});

it('the page has its title and New agent', () => {
  const onCreate = vi.fn();
  renderAgentsHeader(onCreate);
  expect(q('.chat-header-title')?.textContent).toBe('Agents');
  q('.chat-header-create')?.click();
  expect(onCreate).toHaveBeenCalledOnce();
});

describe('an agent chat', () => {
  const actions = () => ({ onBack: vi.fn(), onRun: vi.fn(), onEdit: vi.fn(), builtIn: false });

  it('goes back, runs now, and edits from the menu', () => {
    const a = actions();
    renderAgentHeader('Daily digest', a);
    expect(q('.chat-header-title')?.textContent).toBe('Daily digest');
    q('.chat-header-back')?.click();
    q('.agent-run')?.click();
    const items = menu();
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Edit agent']);
    expect(q('.action-sheet-note')?.textContent).toBe('This chat has cost 3 Kč');
    items[0]?.click();
    expect(a.onBack).toHaveBeenCalledOnce();
    expect(a.onRun).toHaveBeenCalledOnce();
    expect(a.onEdit).toHaveBeenCalledOnce();
  });

  it('a built-in agent is set up in Settings', () => {
    renderAgentHeader('Briefing', { ...actions(), builtIn: true });
    expect(menu().map((i) => i.textContent?.trim())).toEqual(['Change in Settings']);
  });

  it('the menu has what the chat gathered, as in other chats', () => {
    info.actions = [{ label: 'Facts (3)', icon: '', onSelect: vi.fn() }];
    renderAgentHeader('Coach', actions());
    expect(menu().map((i) => i.textContent?.trim())).toEqual(['Facts (3)', 'Edit agent']);
  });

  it('renders the name as text, never markup', () => {
    renderAgentHeader('<img src=x>', actions());
    expect(q('#chat-header img')).toBeNull();
  });
});
