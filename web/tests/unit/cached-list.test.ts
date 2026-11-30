/**
 * Drawing the chat list kept on the device at startup
 * (core/startup/cached-list.ts, Nov 30 2026).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rendered: 0 }));

vi.mock('@/components/Sidebar', () => ({
  renderConversationsList: vi.fn(() => void (h.rendered += 1)),
}));
vi.mock('@/core/startup/boot-timing', () => ({ markListReady: vi.fn() }));

import { drawCachedList } from '@/core/startup/cached-list';
import { markListReady } from '@/core/startup/boot-timing';
import { cachedNavShown, clearListCache, writeListCache } from '@/state/list-cache';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const TOKEN = `${base64url('{}')}.${base64url(JSON.stringify({ sub: 'u1', exp: Date.now() / 1000 + 3600 }))}.s`;

function conv(id: string): Conversation {
  return { id, title: id, model: 'm', created_at: '', updated_at: '' } as Conversation;
}

beforeEach(() => {
  clearListCache();
  localStorage.clear();
  h.rendered = 0;
  vi.clearAllMocks();
  useStore.setState({ token: TOKEN, user: null, conversations: [] });
});

describe('drawCachedList', () => {
  it("draws the token's user's list and nav row, and marks the list ready from the device", () => {
    writeListCache('u1', [conv('a'), conv('b')], { planner: true });
    expect(drawCachedList()).toBe(true);
    expect(useStore.getState().conversations.map((c) => c.id)).toEqual(['a', 'b']);
    expect(cachedNavShown()).toEqual({ planner: true });
    expect(h.rendered).toBe(1);
    expect(markListReady).toHaveBeenCalledWith(true);
  });

  it('draws nothing without a usable copy', () => {
    expect(drawCachedList()).toBe(false);
    expect(useStore.getState().conversations).toEqual([]);
    expect(cachedNavShown()).toBeNull();
    expect(h.rendered).toBe(0);
    expect(markListReady).not.toHaveBeenCalled();
  });

  it('draws nothing when signed out (no token)', () => {
    writeListCache('u1', [conv('a')], { planner: false });
    useStore.setState({ token: null });
    expect(drawCachedList()).toBe(false);
  });

  it('logging out forgets the nav row it drew', () => {
    writeListCache('u1', [conv('a')], { planner: true });
    drawCachedList();
    useStore.getState().logout();
    expect(cachedNavShown()).toBeNull();
  });
});
