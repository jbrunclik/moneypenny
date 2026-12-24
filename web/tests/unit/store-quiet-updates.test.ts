/**
 * Updates that change nothing cost nothing: no localStorage write for state
 * that is not persisted, no subscriber run for a sync poll repeating the list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY_APP_STATE } from '@/config';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

const CONV: Conversation = {
  id: 'c1',
  title: 'Trip',
  model: 'm',
  created_at: '',
  updated_at: '2026-01-01T00:00:00Z',
};

interface Stored {
  state: { token: string | null; conversationDrafts: Record<string, string> };
}

function stored(): Stored {
  return JSON.parse(localStorage.getItem(STORAGE_KEY_APP_STATE) ?? '{}') as Stored;
}

describe('store updates that change nothing', () => {
  beforeEach(() => {
    useStore.setState(useStore.getInitialState(), true);
  });

  it('writes localStorage only when a persisted value changed', () => {
    useStore.getState().setConversationDraft('c1', 'half a thought');
    const write = vi.spyOn(localStorage, 'setItem').mockClear();

    useStore.getState().setLoading(true);
    expect(write).not.toHaveBeenCalled();

    useStore.getState().setConversationDraft('c1', 'half a thought more');
    expect(write).toHaveBeenCalledExactlyOnceWith(
      STORAGE_KEY_APP_STATE,
      expect.stringContaining('half a thought more')
    );
  });

  it('a save keeps what another tab saved meanwhile', () => {
    const { setConversationDraft, setToken } = useStore.getState();
    setToken('old');
    setConversationDraft('mine', 'mine');
    setConversationDraft('sent', 'on its way');
    const theirs = stored();
    theirs.state.token = 'refreshed';
    theirs.state.conversationDrafts['theirs'] = 'theirs';
    localStorage.setItem(STORAGE_KEY_APP_STATE, JSON.stringify(theirs));

    setConversationDraft('sent', '');
    setConversationDraft('mine', 'mine, longer');

    expect(stored().state).toMatchObject({
      token: 'refreshed',
      conversationDrafts: { mine: 'mine, longer', theirs: 'theirs' },
    });
    expect(stored().state.conversationDrafts).not.toHaveProperty('sent');
  });

  it('saves on the next update what a full storage refused', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => useStore.getState().setConversationDraft('c1', 'refused')).toThrow();

    useStore.getState().setLoading(true);
    expect(stored().state.conversationDrafts['c1']).toBe('refused');
  });

  it('does not notify when an update repeats what the store has', () => {
    useStore.getState().addConversation(CONV);
    useStore.getState().setCurrentConversation(CONV);
    const notified = vi.fn();
    const stop = useStore.subscribe(notified);

    useStore.getState().updateConversation('c1', { title: 'Trip', updated_at: CONV.updated_at });
    useStore.getState().setAnonymousMode('c1', false);
    expect(notified).not.toHaveBeenCalled();

    useStore.getState().updateConversation('c1', { title: 'Trip to Rome' });
    expect(notified).toHaveBeenCalledTimes(1);
    expect(useStore.getState().currentConversation?.title).toBe('Trip to Rome');
    stop();
  });
});
