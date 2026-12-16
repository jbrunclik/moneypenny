/**
 * The chips in the message box: what the next message or the chat is set to.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initComposerModes } from '@/components/ComposerModes';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

const chips = (): (string | null)[] => [...document.querySelectorAll('.composer-mode-label')].map((el) => el.textContent);

describe('composer mode chips', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="composer-modes" class="hidden"></div><textarea id="message-input"></textarea>
      <button id="search-btn"></button><button id="anonymous-btn"></button>`;
    useStore.setState({ forceTools: [], pendingAnonymousMode: false, currentConversation: null });
    initComposerModes();
  });

  it('shows nothing until something is on', () => {
    expect(chips()).toEqual([]);
    expect(document.getElementById('composer-modes')?.classList.contains('hidden')).toBe(true);
  });

  it('names what is on, and says what lasts one message', () => {
    useStore.getState().toggleForceTool('web_search');
    useStore.getState().toggleForceTool('generate_image');
    useStore.getState().setPendingAnonymousMode(true);
    expect(chips()).toEqual(['Incognito', 'Web · next message', 'Image · next message']);
    useStore.getState().clearForceTools();
    expect(chips()).toEqual(['Incognito']);
  });

  it('follows the open chat', () => {
    useStore.getState().setAnonymousMode('c1', true);
    expect(chips()).toEqual([]);
    useStore.setState({ currentConversation: { id: 'c1' } as Conversation });
    expect(chips()).toEqual(['Incognito']);
  });

  it('the close button presses the switch and returns to the text', () => {
    const pressed = vi.fn();
    document.getElementById('search-btn')?.addEventListener('click', pressed);
    useStore.getState().toggleForceTool('web_search');
    document.querySelector<HTMLButtonElement>('[aria-label="Turn off web search"]')?.click();
    expect(pressed).toHaveBeenCalledOnce();
    expect(document.activeElement?.id).toBe('message-input');
  });
});
