/**
 * Component tests for ChatHeader
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createChatHeader, renderChatHeader, updateChatHeaderTitle } from '@/components/ChatHeader';

describe('ChatHeader', () => {
  beforeEach(() => {
    document.body.innerHTML = '<header id="chat-header" class="chat-header chat-header--page"><div class="chat-header-content"></div></header>';
  });

  it('links to the project the chat is filed under', () => {
    renderChatHeader({ title: 'Chat', project: { name: 'Bikes', href: '#/projects/p1' } });
    const link = document.querySelector<HTMLAnchorElement>('.chat-header-project')!;
    expect(link.textContent?.trim()).toBe('Bikes');
    expect(link.getAttribute('href')).toBe('#/projects/p1');
    renderChatHeader({ title: 'Plain' });
    expect(document.querySelector('.chat-header-project')).toBeNull();
  });

  it('keeps what a chip shows when the header re-renders (pinning the chat)', () => {
    renderChatHeader({ title: 'Chat' });
    const facts = document.getElementById('conversation-facts')!;
    facts.classList.remove('hidden');
    facts.textContent = '3';
    renderChatHeader({ title: 'Chat' });
    expect(document.querySelectorAll('#conversation-facts')).toHaveLength(1);
    expect(document.getElementById('conversation-facts')!.textContent).toBe('3');
    expect(document.getElementById('conversation-facts')!.classList.contains('hidden')).toBe(false);
  });

  it('renders title and actions, with no permanent cost', () => {
    const action = document.createElement('button');
    action.className = 'test-action';
    renderChatHeader({ title: 'My chat', actions: [action] });
    const header = document.getElementById('chat-header')!;
    expect(header.classList.contains('chat-header--page')).toBe(false);
    expect(header.querySelector('.chat-header-title')!.textContent).toBe('My chat');
    expect(header.querySelector('.test-action')).not.toBeNull();
    expect(header.querySelector('[id^=conversation-cost]')).toBeNull();
  });

  it('keeps a plain page title when there is no conversation header', () => {
    renderChatHeader({ title: 'Old chat', onRenameCommit: vi.fn() });
    updateChatHeaderTitle('Planner');
    renderChatHeader(null);
    expect(document.getElementById('chat-header')!.classList.contains('chat-header--page')).toBe(true);
    const title = document.querySelector('.chat-header-title')!;
    expect(title.textContent).toBe('Planner');
    expect(title.classList.contains('renameable')).toBe(false);
  });

  it('commits inline rename on Enter', () => {
    const onRenameCommit = vi.fn();
    renderChatHeader({ title: 'Old', onRenameCommit });
    const title = document.querySelector<HTMLElement>('.chat-header-title')!;
    title.click();
    const input = document.querySelector<HTMLInputElement>('.chat-header-title-input')!;
    input.value = 'New title';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onRenameCommit).toHaveBeenCalledWith('New title');
    expect(document.querySelector('.chat-header-title')!.textContent).toBe('New title');
  });

  it('cancels inline rename on Escape', () => {
    const onRenameCommit = vi.fn();
    renderChatHeader({ title: 'Old', onRenameCommit });
    const title = document.querySelector<HTMLElement>('.chat-header-title')!;
    title.click();
    const input = document.querySelector<HTMLInputElement>('.chat-header-title-input')!;
    input.value = 'Discarded';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onRenameCommit).not.toHaveBeenCalled();
    expect(document.querySelector('.chat-header-title')!.textContent).toBe('Old');
  });

  it('renders back button and emoji for program variant', () => {
    const onBack = vi.fn();
    renderChatHeader({
      title: 'Pushups',
      emoji: '🤼',
      onBack,
      extraClass: 'sports-program-header',
    });
    const header = document.getElementById('chat-header')!;
    expect(header.classList.contains('sports-program-header')).toBe(true);
    expect(header.querySelector('.chat-header-emoji')!.textContent).toBe('🤼');
    header.querySelector<HTMLElement>('.chat-header-back')!.click();
    expect(onBack).toHaveBeenCalled();
  });

  it('clears variant class when re-rendered without it', () => {
    renderChatHeader({ title: 'Pushups', extraClass: 'sports-program-header' });
    renderChatHeader({ title: 'Plain chat' });
    const header = document.getElementById('chat-header')!;
    expect(header.classList.contains('sports-program-header')).toBe(false);
  });

  it('updates title in place', () => {
    renderChatHeader({ title: 'One' });
    updateChatHeaderTitle('Two');
    expect(document.querySelector('.chat-header-title')!.textContent).toBe('Two');
  });

  it('createChatHeader returns a detached element without touching the mount', () => {
    const el = createChatHeader({ title: 'Detached' });
    expect(el.querySelector('.chat-header-title')!.textContent).toBe('Detached');
    expect(document.querySelector('.chat-header-content')!.children.length).toBe(0);
  });
});
