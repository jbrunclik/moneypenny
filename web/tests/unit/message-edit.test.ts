/**
 * Edit-and-resend truncates the conversation server-side, then resent the
 * text by writing it into the composer and pressing send: the user's own
 * draft there was overwritten and any files attached to it went with the
 * edit. Editing a message with attachments silently deleted them (only the
 * text is resent), so such a message is now edited in place (Nov 17 2026):
 * its text changes server-side, its files stay, and the reply is regenerated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/state/store';

vi.mock('@/api/conversations', () => ({
  conversations: { truncate: vi.fn(() => Promise.resolve()) },
  messages: { delete: vi.fn(), edit: vi.fn(() => Promise.resolve()) },
}));
vi.mock('@/components/Toast', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));
vi.mock('@/components/messages', () => ({
  hideLoadingIndicator: vi.fn(),
  revealLoadingIndicator: vi.fn(),
  removeRenderedMessagesFrom: vi.fn(),
  addMessageToUI: vi.fn(),
}));
const edit = { save: (_text: string): void => {} };
vi.mock('@/components/messages/edit', () => ({
  beginInlineEdit: vi.fn((_el: HTMLElement, _text: string, opts: { onSave: (t: string) => void }) => {
    edit.save = opts.onSave;
  }),
}));
vi.mock('@/core/messaging', () => ({
  dispatchSend: vi.fn(),
  sendMessage: vi.fn(),
  sendUiMessage: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/core/stream-send', () => ({ sendStreamingMessage: vi.fn() }));
vi.mock('@/core/batch-send', () => ({ sendBatchMessage: vi.fn() }));

import { initOutboxHandlers } from '@/core/rerun';
import { sendMessage, sendUiMessage } from '@/core/messaging';
import { conversations, messages } from '@/api/conversations';
import { sendBatchMessage } from '@/core/batch-send';
import { sendStreamingMessage } from '@/core/stream-send';
import { toast } from '@/components/Toast';
import { beginInlineEdit } from '@/components/messages/edit';

const PAGE = { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: 2 };
initOutboxHandlers();

function editMessage(id: string): void {
  document.dispatchEvent(new CustomEvent('message:edit', { detail: { messageId: id } }));
}

describe('edit and resend', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = `<textarea id="message-input">my unsent draft</textarea>
      <div class="message user" data-message-id="u1"></div>
      <div class="message user" data-message-id="u2"></div>`;
    useStore.setState({ currentConversation: { id: 'c1', title: 'T', model: 'm', created_at: '', updated_at: '' } as never });
    useStore.getState().removeActiveRequest('c1');
    useStore.getState().setMessages('c1', [
      { id: 'u1', role: 'user', content: 'Original', created_at: '2026-10-10T20:00:00' },
      {
        id: 'u2', role: 'user', content: 'With a photo', created_at: '2026-10-10T20:01:00',
        files: [{ name: 'a.jpg', type: 'image/jpeg' }],
      },
    ] as never, PAGE);
  });

  it("resends the edit without touching the composer's draft", async () => {
    editMessage('u1');
    edit.save('Edited');
    await vi.waitFor(() =>
      expect(sendUiMessage).toHaveBeenCalledWith('Edited', {}, expect.objectContaining({ id: 'c1' }))
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect((document.getElementById('message-input') as HTMLTextAreaElement).value).toBe('my unsent draft');
  });

  it('edits a message with attachments in place and regenerates the reply', async () => {
    editMessage('u2');
    expect(beginInlineEdit).toHaveBeenCalled();
    edit.save('  What breed?  ');

    await vi.waitFor(() => expect(messages.edit).toHaveBeenCalledWith('u2', 'What breed?'));
    // The rerun goes through batch or streaming, whichever the store has on
    const reruns = (): unknown[][] => [
      ...vi.mocked(sendBatchMessage).mock.calls,
      ...vi.mocked(sendStreamingMessage).mock.calls,
    ];
    await vi.waitFor(() => expect(reruns()).toHaveLength(1));
    const [call] = reruns();
    expect(call?.[7]).toBe('regenerate');
    expect(conversations.truncate).not.toHaveBeenCalled();
    expect(sendUiMessage).not.toHaveBeenCalled();
    const kept = useStore.getState().getMessages('c1').find((m) => m.id === 'u2');
    expect(kept?.content).toBe('What breed?');
    expect(kept?.files).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('sends the edit into the chat it was made in, even after a switch', async () => {
    let finishTruncate = (): void => {};
    vi.mocked(conversations.truncate).mockImplementationOnce(
      () => new Promise<void>((resolve) => { finishTruncate = resolve; }) as never
    );
    editMessage('u1');
    edit.save('Edited');
    // The user opens another chat while the edit is being saved
    useStore.setState({ currentConversation: { id: 'c2', title: 'Other', model: 'm', created_at: '', updated_at: '' } as never });
    finishTruncate();

    await vi.waitFor(() => expect(sendUiMessage).toHaveBeenCalled());
    const [text, , target] = vi.mocked(sendUiMessage).mock.calls[0] ?? [];
    expect(text).toBe('Edited');
    expect((target as { id: string } | undefined)?.id).toBe('c1');
  });

  it('an attachment edit whose reply never started offers a Retry for the reply', async () => {
    vi.mocked(sendStreamingMessage).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(sendBatchMessage).mockRejectedValueOnce(new Error('offline'));
    const retried = vi.fn();
    document.addEventListener('message:retry-reply', retried);
    editMessage('u2');
    edit.save('What breed?');

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    const options = vi.mocked(toast.error).mock.calls.at(-1)?.[1] as
      | { action?: { label: string; onClick: () => void } }
      | undefined;
    expect(options?.action?.label).toBe('Retry');
    options?.action?.onClick();
    expect(retried).toHaveBeenCalledTimes(1);
    expect((retried.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ convId: 'c1' });
    document.removeEventListener('message:retry-reply', retried);
  });
});
