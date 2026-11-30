/**
 * Drawing the chat list kept on the device before the sign-in check (Nov 30
 * 2026): the list waited ~340 ms (p50) for the network on every open; now a
 * repeat open shows the last list at once and the server's replaces it.
 */
import { renderConversationsList } from '../../components/Sidebar';
import { readListCache, showCachedNav } from '../../state/list-cache';
import { useStore } from '../../state/store';
import { markListReady } from './boot-timing';

/** Draw the token's user's last chat list, if one is kept; whether it drew. */
export function drawCachedList(): boolean {
  const store = useStore.getState();
  const cached = readListCache(store.token);
  if (!cached) return false;
  // No pagination cursor: the server's list brings its own
  store.setConversations(cached.conversations, {
    next_cursor: null,
    has_more: false,
    total_count: cached.conversations.length,
  });
  showCachedNav(cached.nav);
  renderConversationsList();
  markListReady(true);
  return true;
}
