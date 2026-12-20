/**
 * The programs' top bar: New program on the list; back and the More menu in a
 * program's chat, where starting over asks first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/chat-info', () => ({ chatInfoActions: () => [], chatCostNote: () => 'This chat has cost 3 Kč' }));

import { renderProgramHeader, renderProgramsHeader } from '@/core/program-header';
import { initModal } from '@/components/Modal';
import type { Program } from '@/components/ProgramsPage';
import { EDIT_ICON } from '@/utils/icons';

const program = { id: 'de', name: 'German', emoji: '🇩🇪' } as Program;
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const menu = () => {
  q('.chat-header-more')?.click();
  return [...document.querySelectorAll<HTMLElement>('.action-sheet-item')];
};

beforeEach(() => {
  document.body.innerHTML = '<div id="chat-header"><div class="chat-header-content"></div></div>';
});

describe('the list', () => {
  it('has New program, or only the title while the page is empty', () => {
    const onCreate = vi.fn();
    renderProgramsHeader('Sports', onCreate);
    q('.chat-header-create')?.click();
    expect(onCreate).toHaveBeenCalledOnce();

    renderProgramsHeader('Sports', null);
    expect(q('.chat-header-create')).toBeNull();
    expect(q('.chat-header-title')?.textContent).toBe('Sports');
  });
});

describe('a program chat', () => {
  it('goes back, edits quick actions and shows the cost', () => {
    const actions = { onBack: vi.fn(), onRestart: vi.fn(), onQuickActions: vi.fn() };
    renderProgramHeader('sports', program, actions);
    q('.chat-header-back')?.click();
    expect(actions.onBack).toHaveBeenCalledOnce();

    const items = menu();
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Edit quick actions', 'Clear chat']);
    expect(q('.action-sheet-note')?.textContent).toBe('This chat has cost 3 Kč');
    items[0]?.click();
    expect(actions.onQuickActions).toHaveBeenCalledOnce();
  });

  it('edits quick actions under the pencil the composer uses, not the options sliders', () => {
    renderProgramHeader('sports', program, { onBack: vi.fn(), onRestart: vi.fn(), onQuickActions: vi.fn() });
    const icon = document.createElement('div');
    icon.innerHTML = EDIT_ICON;
    expect(menu()[0]?.querySelector('svg')?.innerHTML).toBe(icon.querySelector('svg')?.innerHTML);
  });

  it('starts over only after the confirm', async () => {
    document.getElementById('modal-container')?.remove();
    initModal();
    const onRestart = vi.fn();
    renderProgramHeader('language', program, { onBack: vi.fn(), onRestart, onQuickActions: vi.fn() });
    menu()[1]?.click();
    expect(q('.modal-title')?.textContent).toBe('Start a new lesson?');
    expect(onRestart).not.toHaveBeenCalled();
    q('.modal-confirm')?.click();
    await vi.waitFor(() => expect(onRestart).toHaveBeenCalledOnce());
  });
});
