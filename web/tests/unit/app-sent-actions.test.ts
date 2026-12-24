/**
 * What the app sends for the user carries what it was (the action) and that
 * nobody typed it (appSent), from the button to the request.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

vi.mock('@/core/stream-send', () => ({ sendStreamingMessage: vi.fn(() => Promise.resolve()) }));
vi.mock('@/core/batch-send', () => ({ sendBatchMessage: vi.fn(() => Promise.resolve()) }));
vi.mock('@/utils/location', () => ({ getClientLocation: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@/components/Sidebar', () => ({ renderConversationsList: vi.fn() }));
vi.mock('@/components/SidebarNav', () => ({ setActiveConversation: vi.fn() }));
vi.mock('@/components/Toast', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));
vi.mock('@/api/conversations', () => ({
  conversations: { unarchive: vi.fn(() => Promise.resolve()) },
  messages: { delete: vi.fn() },
}));

import { conversations } from '@/api/conversations';
import { sendStreamingMessage } from '@/core/stream-send';
import { sendBatchMessage } from '@/core/batch-send';
import { sendAppMessage, sendMessage } from '@/core/messaging';
import { initQuickActions, mountQuickActionsBar, unmountQuickActionsBar } from '@/core/quick-actions';
import { initOutboxHandlers } from '@/core/rerun';
import { addMessageToUI } from '@/components/messages';
import { getOutboxEntry } from '@/core/outbox';

const CONV: Conversation = {
  id: 'c1',
  title: 'T',
  model: 'm',
  created_at: '2026-12-16T08:00:00',
  updated_at: '2026-12-16T08:00:00',
};
const PAGE = { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: 1 };
const REPLY = { id: 'a1', role: 'assistant' as const, content: 'partial', created_at: '2026-12-16T08:00:00', stopped_early: true };

initOutboxHandlers();

const lastExtras = () => vi.mocked(sendStreamingMessage).mock.calls.at(-1)?.[8];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.body.innerHTML = `<div id="messages"></div>
    <div id="quick-actions-bar"></div><div id="quick-action-mode"></div><div id="quick-action-slash"></div>
    <textarea id="message-input"></textarea><button id="send-btn"></button>`;
  useStore.setState({ currentConversation: CONV, conversations: [CONV], streamingEnabled: true, activeRequests: new Map() });
  useStore.getState().setMessages('c1', [REPLY], PAGE);
  addMessageToUI(REPLY);
});

describe('app-sent messages', () => {
  it('tell the server nobody typed them, on both endpoints', async () => {
    await sendAppMessage('ok');
    expect(lastExtras()).toMatchObject({ appSent: true });

    useStore.setState({ streamingEnabled: false });
    await sendAppMessage('ok');
    expect(vi.mocked(sendBatchMessage).mock.calls[0]?.[8]).toMatchObject({ appSent: true });
  });

  it('unarchive the chat they continue, like a typed message', async () => {
    useStore.setState({ currentConversation: { ...CONV, archived: true } });
    await sendAppMessage('ok');
    expect(conversations.unarchive).toHaveBeenCalledWith('c1');
  });
});

describe('Continue', () => {
  const button = () => document.querySelector<HTMLButtonElement>('.message-stopped-early-continue')!;
  const latest = () => document.querySelector('[data-message-id="a1"]')!.classList.contains('message--latest-assistant');

  it('is sent as an action from the reply, and its button goes at once', async () => {
    expect(latest()).toBe(true);
    button().click();
    await vi.waitFor(() => expect(sendStreamingMessage).toHaveBeenCalled());

    const [, content, , , id] = vi.mocked(sendStreamingMessage).mock.calls[0]!;
    expect(content).toContain('Continue your previous response');
    expect(lastExtras()).toEqual({ appSent: true, action: { type: 'continue', source_message_id: 'a1' } });
    expect(latest()).toBe(false);
    expect(document.querySelector('.message--action')!.textContent).toContain('Continued');
    // A failed one is retried as what it was
    expect(getOutboxEntry('c1', id)).toMatchObject({ appSent: true, action: { type: 'continue' } });
  });

  it('previews as what it was in the sidebar, not as its prompt', async () => {
    button().click();
    await vi.waitFor(() => expect(sendStreamingMessage).toHaveBeenCalled());
    expect(useStore.getState().conversations[0]!.last_message_preview).toBe('Continued');
  });

  it('offers its button again when a failed one is discarded', async () => {
    button().click();
    await vi.waitFor(() => expect(sendStreamingMessage).toHaveBeenCalled());
    const id = vi.mocked(sendStreamingMessage).mock.calls[0]![4];
    document.dispatchEvent(new CustomEvent('outbox:discard', { detail: { messageId: id } }));
    expect(latest()).toBe(true);
  });
});

describe('a quick action', () => {
  it('goes out with its name and how much of the text is the saved prompt', async () => {
    initQuickActions();
    mountQuickActionsBar({
      namespace: 'sports',
      programId: 'p',
      actions: [{ id: 'n', emoji: '🏋️', label: 'Next workout', body: ' Plan my next workout. ', fields: [] }],
      save: vi.fn(),
    });
    document.querySelector<HTMLButtonElement>('.quick-action-chip')!.click();
    document.querySelector<HTMLTextAreaElement>('#message-input')!.value = 'knee is sore';
    await sendMessage();

    expect(vi.mocked(sendStreamingMessage).mock.calls[0]![1]).toBe('Plan my next workout.\n\nknee is sore');
    expect(lastExtras()?.action).toEqual({ type: 'quick_action', label: 'Next workout', prompt_length: 21 });

    // The next message is the user's own again
    document.querySelector<HTMLTextAreaElement>('#message-input')!.value = 'thanks';
    await sendMessage();
    expect(lastExtras()?.action).toBeUndefined();
    unmountQuickActionsBar();
  });
});
