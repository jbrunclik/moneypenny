/**
 * Stop on a send the server never got: the message stayed "sending" for good,
 * with neither Retry nor Discard (Dec 27 2026).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stream = vi.hoisted(() => vi.fn());

vi.mock('@/components/messages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/messages')>()),
  addStreamingMessage: vi.fn(() => {
    const el = document.createElement('div');
    el.className = 'live-bubble';
    document.body.appendChild(el);
    return el;
  }),
  cleanupStreamingContext: vi.fn(),
}));
vi.mock('@/components/Toast', () => ({
  toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), loading: vi.fn() },
}));
vi.mock('@/api/chat', () => ({ chat: { stream } }));
vi.mock('@/api/conversations', () => ({ conversations: { stop: vi.fn(() => Promise.resolve()) }, messages: {} }));

import { conversations } from '@/api/conversations';
import { handleStopStreaming } from '@/core/active-requests';
import { addOutboxEntry, getOutboxEntry } from '@/core/outbox';
import { sendStreamingMessage } from '@/core/stream-send';
import { useStore } from '@/state/store';
import type { FileUpload } from '@/types/api';

const FILES: FileUpload[] = [{ name: 'a.mp4', type: 'video/mp4', data: 'QUJD' }];

/** chat.stream that hangs until aborted; `uploaded` reports the files as sent. */
function hangingStream(uploaded: boolean): void {
  stream.mockImplementation(async function* (...args: unknown[]) {
    const signal = (args[4] as AbortController).signal;
    if (uploaded) (args[10] as (() => void) | undefined)?.();
    await new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    yield { type: 'token', text: 'never' };
  });
}

describe('Stop before the server has the message', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    document.body.innerHTML = '<div id="messages"></div>';
    useStore.getState().setCurrentConversation({
      id: 'c1',
      title: 'Chat',
      model: 'advanced',
      created_at: '2026-12-27T14:00:00',
      updated_at: '2026-12-27T14:00:00',
      messages: [],
    });
  });

  afterEach(() => vi.useRealTimers());

  async function sendAndStop(files: FileUpload[]): Promise<void> {
    addOutboxEntry({
      id: 'u1', conversationId: 'c1', content: 'hi', files, forceTools: [],
      anonymousMode: false, createdAt: '2026-12-27T14:00:00',
    });
    const sent = sendStreamingMessage('c1', 'hi', files, [], 'u1', false);
    await vi.advanceTimersByTimeAsync(0);
    handleStopStreaming();
    await vi.advanceTimersByTimeAsync(0);
    return sent;
  }

  it('during the upload cancels at once, without a Stop left on the server', async () => {
    hangingStream(false);
    await sendAndStop(FILES);

    expect(conversations.stop).not.toHaveBeenCalled();
    expect(getOutboxEntry('c1', 'u1')?.status).toBe('failed');
    expect(document.querySelector('.live-bubble')).toBeNull();
  });

  it.each([
    ['after the upload', FILES],
    ['of a text message', []],
  ])('%s fails the send when the server never answers', async (_name, files) => {
    hangingStream(true);
    const sent = sendAndStop(files);
    await vi.advanceTimersByTimeAsync(6_000);
    await sent;

    expect(conversations.stop).toHaveBeenCalledWith('c1', { clientMessageId: 'u1' });
    expect(getOutboxEntry('c1', 'u1')?.status).toBe('failed');
    expect(document.querySelector('.live-bubble')).toBeNull();
  });
});
