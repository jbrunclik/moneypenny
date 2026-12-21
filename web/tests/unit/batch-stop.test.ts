/**
 * Stop works for a batch (non-streaming) turn: the sent message names the
 * turn on the server's stop route, and the button shows Stopping… until the
 * batch response brings the stopped reply. A rerun sends no message: no Stop.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let finishBatch: (value: unknown) => void = () => {};
const sync = {
  setConversationStreaming: vi.fn(),
  setLocalMessageCount: vi.fn(),
  getLocalMessageCount: vi.fn(() => undefined),
  incrementLocalMessageCount: vi.fn(),
};
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => sync }));
vi.mock('@/api/chat', () => ({
  chat: { sendBatch: vi.fn(() => new Promise((resolve) => { finishBatch = resolve; })) },
}));
vi.mock('@/api/conversations', () => ({ conversations: { stop: vi.fn(() => Promise.resolve()) } }));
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
import { conversations } from '@/api/conversations';
import { sendBatchMessage } from '@/core/batch-send';
import { handleStopStreaming } from '@/core/active-requests';

const REPLY = { id: 'a1', content: 'Stopped before answering.', stop_reason: 'user', created_at: '2026-12-21T12:00:00', message_count: 2 };

describe('stopping a batch turn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.body.innerHTML = '<div id="messages"></div>';
    useStore.getState().removeActiveRequest('c1');
    useStore.setState({
      currentConversation: { id: 'c1', title: 'T', model: 'm', created_at: '', updated_at: '' } as never,
    });
  });

  it('asks the server to stop the turn its message started, and shows Stopping…', async () => {
    const sending = sendBatchMessage('c1', 'Write an essay', [], [], 'client-1', false);
    await vi.waitFor(() => expect(useStore.getState().getActiveRequest('c1')?.stoppable).toBe(true));

    handleStopStreaming();

    expect(conversations.stop).toHaveBeenCalledWith('c1', { clientMessageId: 'client-1' });
    expect(useStore.getState().getActiveRequest('c1')?.stopping).toBe(true);
    finishBatch(REPLY);
    await sending;
    expect(useStore.getState().getActiveRequest('c1')).toBeUndefined();
  });

  it('offers no Stop for a rerun, which sends no message to name the turn', async () => {
    const sending = sendBatchMessage('c1', '', [], [], 'client-2', false, null, 'regenerate');
    await vi.waitFor(() => expect(useStore.getState().getActiveRequest('c1')).toBeDefined());

    expect(useStore.getState().getActiveRequest('c1')?.stoppable).toBe(false);
    finishBatch(REPLY);
    await sending;
  });
});
