/**
 * The project page's composer keeps its own draft: text typed there, with no
 * chat open, is saved to the project's slot (`project:<id>`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAFT_SAVE_DEBOUNCE_MS } from '@/config';
import { useStore } from '@/state/store';
import { initMessageInput, restoreDraftForConversation, setComposerPlaceholder } from '@/components/MessageInput';
import { projectDraftKey } from '@/utils/conversation-id';

function type(input: HTMLTextAreaElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input'));
  vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
}

describe('the project draft slot in the composer', () => {
  let input: HTMLTextAreaElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    document.body.innerHTML = '<textarea id="message-input" placeholder="Type your message..."></textarea><button id="send-btn"></button>';
    input = document.getElementById('message-input') as HTMLTextAreaElement;
    useStore.setState({ conversationDrafts: {}, currentConversation: null });
    useStore.getState().setActiveView('project');
    useStore.getState().setActiveProjectId('p1');
    initMessageInput(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useStore.getState().setActiveView('chat');
    useStore.getState().setActiveProjectId(null);
  });

  it('names the slot after the project', () => {
    expect(projectDraftKey('p1')).toBe('project:p1');
  });

  it('typing on the project page saves to the project slot', () => {
    type(input, 'hello');
    expect(useStore.getState().getConversationDraft('project:p1')).toBe('hello');
  });

  it('the project page shows its draft again on return', () => {
    useStore.getState().setConversationDraft('project:p1', 'plan the fit');
    restoreDraftForConversation(projectDraftKey('p1'));
    expect(input.value).toBe('plan the fit');
  });

  it('outside a project page with no chat open nothing is saved', () => {
    useStore.getState().setActiveView('chat');
    type(input, 'hello');
    expect(useStore.getState().conversationDrafts).toEqual({});
  });

  it('the placeholder names the project, and null brings the default back', () => {
    setComposerPlaceholder('Start a chat in Home…');
    expect(input.placeholder).toBe('Start a chat in Home…');
    setComposerPlaceholder(null);
    expect(input.placeholder).toBe('Type your message...');
  });
});
