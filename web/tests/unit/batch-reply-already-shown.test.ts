/**
 * Re-opening the open chat while a batch turn is in flight reloads its
 * history; when the server saved the reply before the batch response is
 * processed, that history already shows the reply. The batch path then
 * appended it again: the reply rendered twice with the same message id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sync = {
  setConversationStreaming: vi.fn(),
  setLocalMessageCount: vi.fn(),
  getLocalMessageCount: vi.fn(() => undefined),
  incrementLocalMessageCount: vi.fn(),
};
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => sync }));
vi.mock('@/api/chat', () => ({
  chat: {
    sendBatch: vi.fn(() =>
      Promise.resolve({ id: 'a1', content: 'Answer', created_at: '2026-12-01T20:00:00', message_count: 2 })
    ),
  },
}));
vi.mock('@/components/messages', () => ({
  addMessageToUI: vi.fn(),
  showLoadingIndicator: vi.fn(),
  hideLoadingIndicator: vi.fn(),
  revealLoadingIndicator: vi.fn(),
  updateUserMessageId: vi.fn(),
}));
vi.mock('@/components/ScrollToBottom', () => ({ checkScrollButtonVisibility: vi.fn() }));
vi.mock('@/components/messages/research-offer', () => ({ renderResearchOffer: vi.fn() }));
vi.mock('@/components/MessageInput', () => ({
  showUploadProgress: vi.fn(),
  hideUploadProgress: vi.fn(),
  updateUploadProgress: vi.fn(),
}));
vi.mock('@/core/conversation-actions', () => ({ updateConversationTitle: vi.fn() }));
vi.mock('@/core/attention', () => ({ notifyTurnFinished: vi.fn() }));
vi.mock('@/core/response-scroll', () => ({
  scrollToBatchReply: vi.fn(),
  settleAnchoredReply: vi.fn(),
  settleTurnFor: vi.fn(),
}));
vi.mock('@/core/toolbar', () => ({ updateConversationCost: vi.fn(() => Promise.resolve()) }));

import { useStore } from '@/state/store';
import { addMessageToUI } from '@/components/messages';
import { sendBatchMessage } from '@/core/batch-send';
import { chat } from '@/api/chat';

describe('batch reply already on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useStore.getState().removeActiveRequest('c1');
    useStore.setState({
      currentConversation: { id: 'c1', title: 'T', model: 'm', created_at: '', updated_at: '' } as never,
    });
  });

  it('does not render the reply again when the reloaded history shows it', async () => {
    document.body.innerHTML = '<div id="messages"><div class="message assistant" data-message-id="a1"></div></div>';

    await sendBatchMessage('c1', 'Question', [], [], 'temp-1', false);

    expect(addMessageToUI).not.toHaveBeenCalled();
  });

  it('renders the reply when the screen does not show it yet', async () => {
    document.body.innerHTML = '<div id="messages"></div>';

    await sendBatchMessage('c1', 'Question', [], [], 'temp-1', false);

    expect(addMessageToUI).toHaveBeenCalledTimes(1);
  });

  it('leaves out a reply with nothing to show, as streaming does (no empty bubble)', async () => {
    document.body.innerHTML = '<div id="messages"></div>';
    vi.mocked(chat.sendBatch).mockResolvedValueOnce({
      id: 'a2', content: '  ', created_at: '2026-12-01T20:00:00', message_count: 2,
    } as never);

    await sendBatchMessage('c1', 'Question', [], [], 'temp-1', false);

    expect(addMessageToUI).not.toHaveBeenCalled();
    expect(useStore.getState().getMessages('c1').some((m) => m.id === 'a2')).toBe(false);
  });
});
