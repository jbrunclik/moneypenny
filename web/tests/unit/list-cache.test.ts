/**
 * The chat list kept on the device (state/list-cache.ts): drawn at startup
 * only for the signed-in user of an unexpired token, never after logout,
 * and a bad copy never breaks startup (Nov 30 2026).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY_CONVERSATION_LIST, LIST_CACHE_MAX_ENTRIES, LIST_CACHE_WRITE_DEBOUNCE_MS } from '@/config';
import { clearListCache, readListCache, startListCacheWriter, writeListCache } from '@/state/list-cache';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

const NOW_MS = Date.UTC(2026, 10, 30, 12, 0, 0);

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function token(payload: Record<string, unknown>): string {
  return `${base64url('{"alg":"HS256"}')}.${base64url(JSON.stringify(payload))}.sig`;
}

const VALID = token({ sub: 'u1', exp: NOW_MS / 1000 + 3600 });

function conv(id: string): Conversation {
  return { id, title: `Chat ${id}`, model: 'm', created_at: '', updated_at: '' } as Conversation;
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('list cache', () => {
  it("round-trips the token's user's list and nav flag", () => {
    writeListCache('u1', [conv('a'), conv('b')], { planner: true });
    const cached = readListCache(VALID, NOW_MS);
    expect(cached?.conversations.map((c) => c.id)).toEqual(['a', 'b']);
    expect(cached?.nav).toEqual({ planner: true });
  });

  it.each([
    ['corrupt JSON', () => localStorage.setItem(STORAGE_KEY_CONVERSATION_LIST, '{not json')],
    [
      'an old version',
      () =>
        localStorage.setItem(
          STORAGE_KEY_CONVERSATION_LIST,
          JSON.stringify({ version: 0, userId: 'u1', savedAt: '', conversations: [], nav: { planner: false } })
        ),
    ],
    [
      'missing fields',
      () => localStorage.setItem(STORAGE_KEY_CONVERSATION_LIST, JSON.stringify({ version: 1, userId: 'u1' })),
    ],
    ["another user's copy", () => writeListCache('u2', [conv('x')], { planner: false })],
  ])('ignores and removes %s', (_label, seed) => {
    seed();
    expect(readListCache(VALID, NOW_MS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
  });

  it.each([
    ['no token', null],
    ['an expired token', token({ sub: 'u1', exp: NOW_MS / 1000 - 1 })],
    ['a token without exp', token({ sub: 'u1' })],
    ['a malformed token', 'not-a-jwt'],
  ])('draws nothing with %s', (_label, tok) => {
    writeListCache('u1', [conv('a')], { planner: false });
    expect(readListCache(tok, NOW_MS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
  });

  it('keeps no new chat that only exists on this device, and caps the list', () => {
    const many = Array.from({ length: LIST_CACHE_MAX_ENTRIES + 5 }, (_, i) => conv(`c${i}`));
    writeListCache('u1', [conv('temp-1'), ...many], { planner: false });
    const ids = readListCache(VALID, NOW_MS)?.conversations.map((c) => c.id) ?? [];
    expect(ids).not.toContain('temp-1');
    expect(ids).toHaveLength(LIST_CACHE_MAX_ENTRIES);
  });

  it('clears', () => {
    writeListCache('u1', [conv('a')], { planner: false });
    clearListCache();
    expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
  });

  it('logging out clears it', () => {
    writeListCache('u1', [conv('a')], { planner: false });
    useStore.getState().logout();
    expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
  });

  describe('the writer', () => {
    const USER = { id: 'u1', todoist_connected: false, calendar_connected: true };

    function fakeStore(initial: { user: typeof USER | null; conversations: Conversation[] }) {
      let state = initial;
      const listeners = new Set<() => void>();
      return {
        getState: () => state,
        subscribe: (l: () => void) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        set(next: Partial<typeof state>) {
          state = { ...state, ...next };
          listeners.forEach((l) => l());
        },
      };
    }

    it('saves at once, then at most once per debounce while the list changes', () => {
      vi.useFakeTimers();
      const store = fakeStore({ user: USER, conversations: [conv('a')] });
      const stop = startListCacheWriter(store);
      expect(readListCache(VALID, NOW_MS)?.nav).toEqual({ planner: true });
      store.set({ conversations: [conv('b')] });
      store.set({ conversations: [conv('c')] });
      expect(readListCache(VALID, NOW_MS)?.conversations.map((c) => c.id)).toEqual(['a']);
      vi.advanceTimersByTime(LIST_CACHE_WRITE_DEBOUNCE_MS);
      expect(readListCache(VALID, NOW_MS)?.conversations.map((c) => c.id)).toEqual(['c']);
      stop();
      vi.useRealTimers();
    });

    it('writes nothing once the user is gone (a save due after logout)', () => {
      vi.useFakeTimers();
      const store = fakeStore({ user: USER, conversations: [conv('a')] });
      const stop = startListCacheWriter(store);
      store.set({ conversations: [conv('b')] });
      clearListCache();
      store.set({ user: null, conversations: [] });
      vi.advanceTimersByTime(LIST_CACHE_WRITE_DEBOUNCE_MS);
      expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
      stop();
      vi.useRealTimers();
    });

    it('saves nothing while no user is signed in (the device copy on screen)', () => {
      const stop = startListCacheWriter(fakeStore({ user: null, conversations: [conv('a')] }));
      expect(localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST)).toBeNull();
      stop();
    });
  });

  it('a full or blocked storage never throws', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(() => writeListCache('u1', [conv('a')], { planner: false })).not.toThrow();
    expect(readListCache(VALID, NOW_MS)).toBeNull();
  });
});
