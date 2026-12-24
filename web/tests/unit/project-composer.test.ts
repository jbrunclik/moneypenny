/**
 * Sending from a project's page (no chat open) starts a chat in that project:
 * always a fresh one, synchronously - the reuse path switches in an existing
 * chat asynchronously, after this send would have needed it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

vi.mock('@/api/conversations', () => ({
  conversations: {
    create: vi.fn(() => Promise.resolve({ id: 'real-1', title: 'New Conversation', model: 'm', created_at: '', updated_at: '' })),
  },
}));
vi.mock('@/core/stream-send', () => ({ sendStreamingMessage: vi.fn(() => Promise.resolve()) }));
vi.mock('@/core/batch-send', () => ({ sendBatchMessage: vi.fn(() => Promise.resolve()) }));
vi.mock('@/utils/location', () => ({ getClientLocation: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@/components/Sidebar', () => ({ renderConversationsList: vi.fn() }));
vi.mock('@/components/SidebarNav', () => ({ setActiveConversation: vi.fn() }));
vi.mock('@/components/messages', () => ({
  addMessageToUI: vi.fn(),
  hideLoadingIndicator: vi.fn(),
  revealLoadingIndicator: vi.fn(),
  hasPendingApproval: vi.fn(() => false),
  loadAllRemainingNewerMessages: vi.fn(),
  cleanupNewerMessagesScrollListener: vi.fn(),
}));
vi.mock('@/components/MessageInput', () => ({
  getMessageInput: () => 'Plan the fit',
  clearMessageInput: vi.fn(),
  refocusMessageInputAfterSend: vi.fn(),
  setInputLoading: vi.fn(),
  shouldAutoFocusInput: () => false,
}));
vi.mock('@/components/FileUpload', () => ({ getPendingFiles: () => [], clearPendingFiles: vi.fn() }));
vi.mock('@/components/VoiceInput', () => ({ stopVoiceRecording: vi.fn() }));
vi.mock('@/router/deeplink', () => ({ setConversationHash: vi.fn() }));
vi.mock('@/core/toolbar', () => ({ resetForceTools: vi.fn() }));
const conv = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/core/conversation', () => ({ createConversation: conv.create }));

import { sendStreamingMessage } from '@/core/stream-send';
import { sendMessage } from '@/core/messaging';

describe('sending from a project page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useStore.setState({ currentConversation: null, streamingEnabled: true });
    useStore.getState().setActiveView('project');
    useStore.getState().setActiveProjectId('p1');
    // What createConversation does: a temp chat in the project becomes current
    conv.create.mockImplementation((projectId: string | null) => {
      useStore.setState({
        currentConversation: { id: 'temp-2', title: 'New Conversation', model: 'm', created_at: '', updated_at: '', project_id: projectId } as Conversation,
      });
    });
  });

  it('starts a fresh chat in the project and sends the text there', async () => {
    await sendMessage();

    expect(conv.create).toHaveBeenCalledWith('p1', { forSend: true });
    expect(sendStreamingMessage).toHaveBeenCalledTimes(1);
  });

  it('outside a project page a plain new chat is started', async () => {
    useStore.getState().setActiveView('chat');
    useStore.getState().setActiveProjectId(null);

    await sendMessage();

    expect(conv.create).toHaveBeenCalledWith(null, { forSend: false });
  });
});
