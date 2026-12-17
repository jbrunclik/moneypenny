/**
 * A live stream that dropped and whose resume says the turn is dead: nothing
 * was saved, so there is nothing to poll for. Dec 16 2026: this path polled
 * for two minutes under "The reply is still being written…".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stream = vi.hoisted(() => vi.fn());

vi.mock('@/components/messages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/messages')>()),
  addStreamingMessage: vi.fn(() => {
    const el = document.createElement('div');
    el.className = 'live-bubble';
    document.body.appendChild(el);
    return el;
  }),
  updateStreamingMessage: vi.fn(),
  getStreamingMessageElement: vi.fn(() => null),
  cleanupStreamingContext: vi.fn(),
}));
vi.mock('@/components/Toast', () => ({
  toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), loading: vi.fn() },
}));
vi.mock('@/core/stream-recovery', () => ({
  markStreamForRecovery: vi.fn(),
  clearPendingRecovery: vi.fn(),
  attemptRecovery: vi.fn(async () => false),
}));
vi.mock('@/api/chat', () => ({
  chat: {
    stream,
    resumeStream: vi.fn(async function* () {
      yield { type: 'error', code: 'RESUME_FAILED', message: 'The response could not be recovered.' };
    }),
  },
}));

import { ApiError } from '@/api/http';
import { toast } from '@/components/Toast';
import { attemptRecovery } from '@/core/stream-recovery';
import { sendStreamingMessage } from '@/core/stream-send';
import { useStore } from '@/state/store';

const SAVED = { type: 'user_message_saved', user_message_id: 'u1', expected_assistant_message_id: 'a1' };

describe('a dropped stream whose turn is dead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '<div id="messages"></div>';
    useStore.getState().setCurrentConversation({
      id: 'c1',
      title: 'Chat',
      model: 'advanced',
      created_at: '2026-12-16T14:00:00',
      updated_at: '2026-12-16T14:00:00',
      messages: [],
    });
  });

  it('offers Retry at once, with no poll recovery and no failed send', async () => {
    stream.mockImplementation(async function* () {
      yield SAVED;
      yield { type: 'token', text: 'Half', seq: 1 };
      throw new ApiError('Network error', 0, { isNetworkError: true });
    });

    // Resolves: the message did reach the server, so its send did not fail
    await sendStreamingMessage('c1', 'hi', [], [], 'u1', false);

    expect(attemptRecovery).not.toHaveBeenCalled();
    expect(document.querySelector('.live-bubble')).toBeNull();
    // Where the reply would have been, not over the chat
    expect(toast.error).not.toHaveBeenCalled();
    const note = document.querySelector('#messages > .reply-failed')!;
    expect(note.querySelector('.reply-failed-text')!.textContent).toBe('The response was lost.');
    const retried = vi.fn();
    document.addEventListener('message:retry-reply', retried, { once: true });
    note.querySelector<HTMLButtonElement>('button')!.click();
    expect(retried).toHaveBeenCalledOnce();
    expect(document.querySelector('.reply-failed')).toBeNull();
  });
});
