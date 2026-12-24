/**
 * An answer given here while a merge's request is out stays: the response was
 * made before it, and put the declined card back as open (Dec 24 2026).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Proposal } from '@/types/api';

const h = vi.hoisted(() => ({ respond: (_messages: unknown[]): void => {} }));
vi.mock('@/api/conversations', () => ({
  conversations: {
    get: vi.fn(
      () =>
        new Promise((resolve) => {
          h.respond = (messages) =>
            resolve({ id: 'c1', messages, message_pagination: { total_count: messages.length }, streaming_message_id: null });
        })
    ),
  },
}));
vi.mock('@/components/messages', () => ({
  addMessageToUI: vi.fn(),
  decorateProposals: vi.fn(),
  lockOlderQuizBlocks: vi.fn(),
  setMemoryNote: vi.fn(),
  updateLatestAssistantMarker: vi.fn(),
}));
vi.mock('@/components/messages/feedback', () => ({ repaintFeedback: vi.fn() }));
vi.mock('@/components/ScrollToBottom', () => ({ showNewMessagesPill: vi.fn() }));
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => ({ markConversationRead: vi.fn() }) }));
vi.mock('@/core/conversation', () => ({ markAgentViewedAndRefresh: vi.fn(), reloadCurrentConversation: vi.fn() }));
vi.mock('@/core/stream-resume', () => ({ followRemoteStream: vi.fn() }));

import { decorateProposals } from '@/components/messages';
import { repaintFeedback } from '@/components/messages/feedback';
import { mergeExternalChanges } from '@/core/remote-merge';
import { useStore } from '@/state/store';

const PAGE = { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: 1 };

function card(state: Proposal['state']): Proposal {
  return { id: 'p1', kind: 'deep_research', summary: 's', details: [], options: [], state, chosen: null, result: null, research: null, changes: null, blocks: null };
}

const reply: Message = { id: 'a1', role: 'assistant', content: 'x', created_at: '2026-12-24T10:00:00Z', proposals: [card('pending')], feedback: null };
const shown = () => useStore.getState().getMessages('c1')[0];

describe('a merge whose request went out before an answer here', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useStore.setState({
      currentConversation: { id: 'c1', title: 'T', model: 'm', created_at: '', updated_at: '' } as never,
    });
    useStore.getState().setMessages('c1', [reply], PAGE);
    document.body.innerHTML = '<div id="messages"><div class="message assistant" data-message-id="a1"></div></div>';
  });

  it('keeps the card answered here', async () => {
    const merge = mergeExternalChanges('c1');
    useStore.getState().updateMessage('c1', 'a1', { proposals: [card('declined')] });
    h.respond([reply]);
    await merge;

    expect(decorateProposals).not.toHaveBeenCalled();
    expect(shown()?.proposals?.[0]?.state).toBe('declined');
  });

  it('keeps the thumb given here', async () => {
    const thumb = { reason: 'wrong', note: null } as const;
    const merge = mergeExternalChanges('c1');
    useStore.getState().updateMessage('c1', 'a1', { feedback: thumb });
    h.respond([reply]);
    await merge;

    expect(repaintFeedback).not.toHaveBeenCalled();
    expect(shown()?.feedback).toEqual(thumb);
  });

  it('still shows a card answered on another device', async () => {
    const merge = mergeExternalChanges('c1');
    h.respond([{ ...reply, proposals: [card('declined')] }]);
    await merge;

    expect(decorateProposals).toHaveBeenCalledOnce();
    expect(shown()?.proposals?.[0]?.state).toBe('declined');
  });
});
