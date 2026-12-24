/**
 * Archive view: the archived chats in the sidebar list's place (like the trash
 * view), plus the user-menu entry's count.
 */

import { conversations as conversationsApi } from '../api/conversations';
import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { folderHead, listNotice } from './FolderView';
import { createLoadingLine } from './PageParts';
import { loadMoreDots, ensureListTabStop, archivedConversationItem } from './SidebarRows';

const log = createLogger('sidebar');

// UI-local (F2): a request-race token - overlapping loads answer out of
// order under load, and a stale answer put the badge back to an old count
let archiveLoadGeneration = 0;

/** Load the archive's first page. `renderList` re-renders the sidebar list
 *  (callers pass Sidebar's own; importing it here would be a cycle). */
export async function loadArchivedConversations(renderList: () => void): Promise<void> {
  const generation = ++archiveLoadGeneration;
  try {
    const result = await conversationsApi.listArchived();
    if (generation !== archiveLoadGeneration) return; // a newer load owns the list
    useStore.getState().setArchivedConversations(result.conversations, result.pagination);
    renderList();
  } catch (error) {
    log.error('Failed to load archived conversations', { error });
    if (generation !== archiveLoadGeneration) return;
    useStore.getState().setArchiveLoadFailed(true);
    renderList();
  }
}

/**
 * Render the archive entry in its own pinned container (between conversations and footer).
 * Hidden when archive view is active (the full view replaces conversations-list).
 */
export function renderArchiveEntry(): void {
  const archiveItem = document.querySelector<HTMLButtonElement>('.user-menu-archive');
  if (!archiveItem) return;

  const { archivedConversations, archivedPagination } = useStore.getState();

  const total = archivedPagination.totalCount || archivedConversations.length;
  const badge = archiveItem.querySelector('.archive-count');
  if (badge) badge.textContent = total ? String(total) : '';
}

/**
 * Render the full archive view (replaces conversation list content).
 */
export function renderArchiveView(container: HTMLDivElement, renderList: () => void): void {
  // Clear archive entry when showing full archive view
  renderArchiveEntry();
  const { archivedConversations, archivedPagination, archiveLoadFailed } = useStore.getState();
  const header = folderHead({
    title: 'Archive',
    count: archivedPagination.totalCount,
    backAttribute: 'data-archive-back',
  });

  if (archivedConversations.length === 0) {
    const notice = archivedPagination.isLoadingMore
      ? createLoadingLine('Loading the archive…')
      : archiveLoadFailed
        ? listNotice(
            'Couldn’t load the archive',
            'Check your connection and try again.',
            () => void loadArchivedConversations(renderList),
          )
        : listNotice('No archived chats', 'Archived chats leave the list but stay searchable.');
    container.replaceChildren(header, notice);
    return;
  }

  container.replaceChildren(
    header,
    ...archivedConversations.map(archivedConversationItem),
    // Load more indicator
    ...(archivedPagination.hasMore ? [loadMoreDots('archive-load-more', archivedPagination.isLoadingMore)] : []),
  );
  ensureListTabStop(container);
}

/**
 * Load more archived conversations from API (pagination).
 */
export async function loadMoreArchivedConversations(renderList: () => void): Promise<void> {
  const store = useStore.getState();
  const { archivedPagination } = store;

  if (!archivedPagination.hasMore || archivedPagination.isLoadingMore) {
    return;
  }

  log.debug('Loading more archived conversations', { cursor: archivedPagination.nextCursor });

  store.setLoadingMoreArchived(true);
  renderList();

  try {
    const result = await conversationsApi.listArchived(undefined, archivedPagination.nextCursor ?? undefined);

    store.appendArchivedConversations(result.conversations, result.pagination);

    log.info('Loaded more archived conversations', {
      count: result.conversations.length,
      hasMore: result.pagination.has_more,
    });
  } catch (error) {
    log.error('Failed to load more archived conversations', { error });
  } finally {
    store.setLoadingMoreArchived(false);
    renderList();
  }
}
