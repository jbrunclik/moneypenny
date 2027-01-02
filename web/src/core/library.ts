/**
 * The Library (#/storage): opening it, loading its parts, refreshing it in
 * place and leaving it.
 */
import { documents } from '../api/documents';
import { kvStore } from '../api/kv-store';
import { memories } from '../api/memories';
import { notes } from '../api/notes';
import { projects } from '../api/projects';
import { renderChatHeader } from '../components/ChatHeader';
import type { LibraryActions, LibraryData } from '../components/LibraryPage';
import { hideInputArea } from '../components/MessageInput';
import { cleanupNewerMessagesScrollListener, cleanupStreamingContext, hasActiveStreamingContext } from '../components/messages';
import { renderModelDropdown } from '../components/ModelSelector';
import { createLoadingLine, createPage } from '../components/PageParts';
import { closeSidebar } from '../components/SidebarDrawer';
import { setActiveConversation } from '../components/SidebarNav';
import { setStorageHash } from '../router/deeplink';
import { useStore } from '../state/store';
import { getElementById } from '../utils/dom';
import { createIconButton, REFRESH_ICON } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import { documentActions, memoryActions, noteActions } from './knowledge';
import { updateAnonymousButtonState, updateConversationCost } from './toolbar';
import { returnToChat } from './chat-start';
import { loadTrashedConversations } from './trash';

const log = createLogger('library');

/** A part of the page, or null when it could not be loaded. */
async function part<T>(name: string, load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    log.error('Failed to load a part of the Library', { part: name, error });
    return null;
  }
}

async function loadLibrary(): Promise<LibraryData> {
  const [live, deleted, noteData, documentData, deletedProjects, appData] = await Promise.all([
    part('memories', memories.listWithLimit()),
    part('deleted memories', memories.listDeleted()),
    part('notes', notes.list()),
    part('documents', documents.list()),
    part('deleted projects', projects.deleted()),
    part('app data', kvStore.getNamespaces()),
  ]);
  return {
    memories: live && { items: live.memories, deleted: deleted ?? [], limit: live.limit },
    notes: noteData,
    documents: documentData,
    deletedProjects: deletedProjects ?? [],
    appData,
  };
}

const actions: LibraryActions = {
  memory: memoryActions,
  note: noteActions,
  document: documentActions,
  appData: {
    load: (namespace) => kvStore.getKeys(namespace),
    deleteKey: (namespace, key) => kvStore.deleteKey(namespace, key),
    clear: (namespace) => kvStore.clearNamespace(namespace),
  },
  restoreProject: async (id) => {
    await projects.restore(id);
    // Not a static import: core/projects opens pages this module leaves
    const { loadProjects } = await import('./projects');
    await loadProjects();
    // Its chats left the trash with it
    void loadTrashedConversations();
  },
  onRetry: () => void refreshLibrary(),
};

/** Load everything and show it; false when the user went elsewhere meanwhile. */
async function showLibrary(navToken: number, keepPlace: boolean): Promise<void> {
  const [{ createLibraryPage, createLibraryTabs }, data] = await Promise.all([import('../components/LibraryPage'), loadLibrary()]);
  const container = getElementById<HTMLDivElement>('messages');
  if (!container || !useStore.getState().isNavigationValid(navToken)) return;
  const place = keepPlace ? container.scrollTop : 0;
  container.replaceChildren(createLibraryPage(data, actions));
  container.scrollTop = place;
  const refresh = createIconButton({ type: 'button', class: 'btn-icon library-refresh', title: 'Refresh', 'aria-label': 'Refresh' }, REFRESH_ICON);
  refresh.addEventListener('click', () => void refreshLibrary());
  renderChatHeader({ title: 'Library', actions: [refresh], tabs: createLibraryTabs() });
}

/** Load it again in place: what is on screen stays until the new data is in. */
async function refreshLibrary(): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('.library-refresh');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  await showLibrary(useStore.getState().startNavigation(), true);
}

export async function navigateToLibrary(): Promise<void> {
  log.info('Opening the Library');
  const store = useStore.getState();
  const navToken = store.startNavigation();
  setCurrentConversationForBlobs('library');
  cleanupNewerMessagesScrollListener();
  if (hasActiveStreamingContext()) cleanupStreamingContext();
  store.setActiveView('storage');
  setActiveConversation(null);
  setStorageHash();
  store.setCurrentConversation(null);
  renderModelDropdown();
  void updateConversationCost(null);
  renderChatHeader({ title: 'Library' });
  const anonymousButton = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousButton) updateAnonymousButtonState(anonymousButton, false);
  hideInputArea();
  document.querySelector('.scroll-to-bottom')?.classList.add('hidden');
  getElementById<HTMLDivElement>('messages')?.replaceChildren(createPage('library-page', [createLoadingLine('Loading the Library…')]));
  closeSidebar();
  await showLibrary(navToken, false);
}

/**
 * Leave the Library for normal chat.
 * @param clearMessages - Whether to show the start page (default: true)
 */
export function leaveLibraryView(clearMessages: boolean = true): void {
  returnToChat(clearMessages);
}
