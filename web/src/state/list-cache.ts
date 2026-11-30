/**
 * The chat list kept on the device (Nov 30 2026): startup draws it right
 * away and the server's list replaces it, so a phone's drawer is already
 * full when opened. It belongs to one user: never read for another, for an
 * expired or malformed token, or after logout; a copy that cannot be read
 * is removed, never thrown. No name, email or picture - only the chats and
 * the nav row's planner flag (so the row does not jump in after sign-in).
 */
import {
  LIST_CACHE_MAX_ENTRIES,
  LIST_CACHE_WRITE_DEBOUNCE_MS,
  STORAGE_KEY_CONVERSATION_LIST,
} from '../config';
import type { Conversation } from '../types/api';
import { isTempConversation } from '../utils/conversation-id';
import { createLogger } from '../utils/logger';

const log = createLogger('list-cache');

const VERSION = 1;

export interface CachedNav {
  planner: boolean;
}

export interface CachedList {
  version: 1;
  userId: string;
  savedAt: string;
  conversations: Conversation[];
  nav: CachedNav;
}

/** The user (`sub`) and expiry (`exp`, seconds) of a JWT, decoded untrusted. */
function tokenClaims(token: string): { sub: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { sub?: unknown; exp?: unknown };
    if (typeof payload.sub !== 'string' || typeof payload.exp !== 'number') return null;
    return { sub: payload.sub, exp: payload.exp };
  } catch {
    return null;
  }
}

function isCachedList(value: unknown): value is CachedList {
  const v = value as Partial<CachedList> | null;
  return (
    !!v &&
    v.version === VERSION &&
    typeof v.userId === 'string' &&
    Array.isArray(v.conversations) &&
    typeof v.nav?.planner === 'boolean'
  );
}

// UI-local (F2): the nav row the drawn device copy implies, while no user
// is signed in yet (the sidebar's nav row reads the user once it is)
let shownNav: CachedNav | null = null;

/** The nav row of the device copy on screen, or null when none is shown. */
export function cachedNavShown(): CachedNav | null {
  return shownNav;
}

/** Remember the nav row of the device copy being drawn. */
export function showCachedNav(nav: CachedNav): void {
  shownNav = nav;
}

/** Remove the copy (logout, a failed sign-in, a copy that cannot be used). */
export function clearListCache(): void {
  shownNav = null;
  try {
    localStorage.removeItem(STORAGE_KEY_CONVERSATION_LIST);
  } catch {
    // Storage blocked: nothing was kept either
  }
}

function readRaw(): unknown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CONVERSATION_LIST);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return undefined; // unreadable
  }
}

/** The copy for this token's user, or null (and the copy removed) when it may not be drawn. */
export function readListCache(token: string | null, now: number = Date.now()): CachedList | null {
  const raw = readRaw();
  if (raw === null) return null;
  const claims = token ? tokenClaims(token) : null;
  const usable =
    claims !== null && claims.exp * 1000 > now && isCachedList(raw) && raw.userId === claims.sub;
  if (!usable) {
    clearListCache();
    return null;
  }
  return raw;
}

/** Keep the user's first page on the device (no chats that exist only in this tab). */
export function writeListCache(userId: string, conversations: Conversation[], nav: CachedNav): void {
  const cached: CachedList = {
    version: VERSION,
    userId,
    savedAt: new Date().toISOString(),
    conversations: conversations
      .filter((c) => !isTempConversation(c.id))
      .slice(0, LIST_CACHE_MAX_ENTRIES),
    nav,
  };
  try {
    localStorage.setItem(STORAGE_KEY_CONVERSATION_LIST, JSON.stringify(cached));
  } catch (error) {
    log.debug('Chat list not kept on the device', { error });
  }
}

interface ListSource {
  getState: () => {
    user: { id: string; todoist_connected: boolean; calendar_connected: boolean } | null;
    conversations: Conversation[];
  };
  subscribe: (listener: () => void) => () => void;
}

/**
 * Save the list on the device now and whenever it changes, at most once per
 * LIST_CACHE_WRITE_DEBOUNCE_MS, only while a user is signed in - read at
 * save time, so a save due after logout writes nothing. Returns a stop.
 */
export function startListCacheWriter(store: ListSource): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (): void => {
    timer = undefined;
    const { user, conversations } = store.getState();
    if (!user) return;
    // The nav row's planner rule (Sidebar's shouldShowPlanner)
    const planner = user.todoist_connected || user.calendar_connected;
    writeListCache(user.id, conversations, { planner });
  };
  let { conversations: lastList, user: lastUser } = store.getState();
  const unsubscribe = store.subscribe(() => {
    const { conversations, user } = store.getState();
    if (conversations === lastList && user === lastUser) return;
    lastList = conversations;
    lastUser = user;
    timer ??= setTimeout(save, LIST_CACHE_WRITE_DEBOUNCE_MS);
  });
  save();
  return () => {
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
  };
}
