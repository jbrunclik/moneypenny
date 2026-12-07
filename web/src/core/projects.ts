/**
 * Projects: loading the user's projects, opening a project's page, starting a
 * chat in it, and the page's actions (instructions, memory, documents,
 * rename, delete, leave).
 */
import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { projects } from '../api/projects';
import { memories } from '../api/memories';
import { documents } from '../api/documents';
import { downloadDocument } from './file-actions';
import { toast } from '../components/Toast';
import { showConfirm, showPrompt } from '../components/Modal';
import { closeSidebar, renderConversationsList, setActiveConversation } from '../components/Sidebar';
import {
  cleanupNewerMessagesScrollListener,
  cleanupStreamingContext,
  hasActiveStreamingContext,
  updateChatTitle,
} from '../components/messages';
import { renderModelDropdown } from '../components/ModelSelector';
import { renderChatHeader } from '../components/ChatHeader';
import { createWelcomeMessage } from '../components/WelcomeMessage';
import {
  clearMessageInput,
  ensureInputAreaVisible,
  flushComposerDraft,
  focusMessageInput,
  restoreDraftForConversation,
  setComposerPlaceholder,
  shouldAutoFocusInput,
} from '../components/MessageInput';
import { getElementById } from '../utils/dom';
import { clearConversationHash, setProjectHash } from '../router/deeplink';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import { updateAnonymousButtonState, updateConversationCost } from './toolbar';
import { APP_NAME } from '../config';
import type { BulkTrashRequest, Conversation, Person, Project, ProjectDetail } from '../types/api';
import { openShareSheet } from '../components/ShareSheet';
import type { ProjectChats, ProjectPageCallbacks } from '../components/ProjectPage';
import { openProjectPicker } from '../components/ProjectPicker';
import { renderSelectionChrome } from '../components/SidebarSelection';
import { buildBulkTrashRequest } from '../state/slices/selection';
import { isTempConversation, projectDraftKey } from '../utils/conversation-id';

const log = createLogger('projects');

/** The open project page: its next-page cursor and the store watch that re-renders its chats. */
// UI-local (F2): pagination and subscription of the page on screen
let pageCursor: string | null = null;
let pageHasMore = false;
let stopWatchingChats: (() => void) | null = null;
// UI-local (F2): the chats the page has listed, and how many joined (+) or
// left (-) since the server counted them - with pages still unloaded, the
// hero's total is that count plus this
let listedChatIds = new Set<string>();
let chatCountDelta = 0;

/** Fetch the user's projects into the store and re-render the sidebar. */
export async function loadProjects(): Promise<void> {
  try {
    const data = await projects.list();
    useStore.getState().setProjects(data.projects, data.limit);
    renderConversationsList();
  } catch (error) {
    log.error('Failed to load projects', { error });
  }
}

/** File the store's chats of a gone project back under the main list. */
function releaseChats(projectId: string): void {
  const store = useStore.getState();
  for (const conv of store.conversations.filter((c) => c.project_id === projectId)) {
    store.updateConversation(conv.id, { project_id: null });
  }
}

function getMessagesContainer(): HTMLDivElement | null {
  const container = getElementById<HTMLDivElement>('messages');
  if (!container) log.error('Messages container not found');
  return container;
}

// UI-local (F2): ends the watch that restores the composer's placeholder
let stopWatchingView: (() => void) | null = null;

/** The page's composer starts a chat in the project; any other view restores it. */
function showProjectComposer(name: string): void {
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) updateAnonymousButtonState(anonymousBtn, false);
  ensureInputAreaVisible();
  document.querySelector('.scroll-to-bottom')?.classList.add('hidden');
  setComposerPlaceholder(`Start a chat in ${name}…`);
  stopWatchingView?.();
  stopWatchingView = useStore.subscribe(
    (state) => state.isProjectView,
    (isProjectView) => {
      if (isProjectView) return;
      stopWatchingView?.();
      stopWatchingView = null;
      setComposerPlaceholder(null);
    }
  );
}

/** Leave whatever was on screen for the project page (like the storage view). */
function enterProjectView(projectId: string, title: string): void {
  // The open chat's last keystrokes are its own, not the page's
  flushComposerDraft();
  setCurrentConversationForBlobs('project-loading');
  cleanupNewerMessagesScrollListener();
  if (hasActiveStreamingContext()) {
    cleanupStreamingContext();
  }
  const store = useStore.getState();
  store.setActiveView('project');
  store.setActiveProjectId(projectId);
  setActiveConversation(null);
  setProjectHash(projectId);
  store.setCurrentConversation(null);
  updateChatTitle(title);
  renderModelDropdown();
  void updateConversationCost(null);
  renderChatHeader(null);
  showProjectComposer(title);
  restoreDraftForConversation(projectDraftKey(projectId));
  renderConversationsList();
  closeSidebar();
}

/** Add a page of the project's chats to the store (the main list's pages leave them out). */
function storeChats(conversations: Conversation[]): void {
  const store = useStore.getState();
  for (const conv of conversations) {
    if (!store.conversations.some((c) => c.id === conv.id)) store.addConversation(conv);
  }
}

/** The project's saved chats as the store holds them, newest first (renames, pins, deletes included). */
function projectChats(projectId: string): ProjectChats {
  const conversations = useStore
    .getState()
    .conversations.filter((c) => c.project_id === projectId && !c.archived && !isTempConversation(c.id))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { conversations, hasMore: pageHasMore };
}

async function loadPage(projectId: string): Promise<{ detail: ProjectDetail; chats: ProjectChats }> {
  const [detail, page] = await Promise.all([projects.get(projectId), projects.conversations(projectId)]);
  storeChats(page.conversations);
  pageCursor = page.pagination.next_cursor ?? null;
  pageHasMore = page.pagination.has_more;
  const chats = projectChats(projectId);
  listedChatIds = new Set(chats.conversations.map((c) => c.id));
  chatCountDelta = 0;
  return { detail, chats };
}

/** Count the chats that joined or left the list since the last render (deleted, moved, newly sent). */
function followChatCount(conversations: Conversation[]): void {
  const ids = new Set(conversations.map((c) => c.id));
  for (const id of listedChatIds) if (!ids.has(id)) chatCountDelta -= 1;
  for (const id of ids) if (!listedChatIds.has(id)) chatCountDelta += 1;
  listedChatIds = ids;
}

/** Re-render the page's chat list whenever the store's chats change (actions, sync). */
function watchProjectChats(detail: ProjectDetail): void {
  const { project } = detail;
  stopWatchingChats?.();
  stopWatchingChats = useStore.subscribe(
    (state) => state.conversations,
    () => {
      const state = useStore.getState();
      if (!state.isProjectView || state.activeProjectId !== project.id) return;
      void Promise.all([import('../components/ProjectPage'), import('../components/project-hero')]).then(
        ([{ renderProjectChats }, { renderHeroMeta, projectChatTotal }]) => {
          const chats = projectChats(project.id);
          const callbacks = pageCallbacks(project);
          followChatCount(chats.conversations);
          const total = projectChatTotal({ ...project, chat_count: project.chat_count + chatCountDelta }, chats);
          document
            .querySelector('.project-page .project-chats')
            ?.replaceWith(renderProjectChats(chats, callbacks, total));
          document
            .querySelector('.project-page .project-hero-meta')
            ?.replaceWith(renderHeroMeta(detail, chats.conversations, callbacks, { total }));
        }
      );
    }
  );
}

/** Open a project's page in the main area. */
export async function navigateToProject(projectId: string): Promise<void> {
  log.info('Navigating to project', { projectId });
  const store = useStore.getState();
  const navToken = store.startNavigation();
  const known = store.projects.find((p) => p.id === projectId);
  enterProjectView(projectId, known?.name ?? 'Project');
  const container = getMessagesContainer();
  if (!container) return;
  const { renderProjectPage, renderProjectLoading } = await import('../components/ProjectPage');
  container.replaceChildren(renderProjectLoading());
  let loaded: { detail: ProjectDetail; chats: ProjectChats };
  try {
    loaded = await loadPage(projectId);
  } catch (error) {
    log.error('Failed to load project', { error, projectId });
    if (!useStore.getState().isNavigationValid(navToken)) return;
    toast.error('This project is not available.');
    useStore.getState().removeProject(projectId);
    leaveProjectView();
    return;
  }
  if (!useStore.getState().isNavigationValid(navToken)) return;
  useStore.getState().upsertProject(loaded.detail.project);
  updateChatTitle(loaded.detail.project.name);
  setComposerPlaceholder(`Start a chat in ${loaded.detail.project.name}…`);
  renderConversationsList();
  container.replaceChildren(renderProjectPage(loaded.detail, loaded.chats, pageCallbacks(loaded.detail.project)));
  container.scrollTop = 0;
  watchProjectChats(loaded.detail);
}

/**
 * Leave the project page for normal chat.
 * @param clearMessages - Whether to show the welcome state (default: true)
 */
export function leaveProjectView(clearMessages: boolean = true): void {
  // Text typed on the page stays the page's (its slot), whatever opens next
  flushComposerDraft();
  stopWatchingChats?.();
  stopWatchingChats = null;
  const store = useStore.getState();
  store.setActiveView('chat');
  store.setActiveProjectId(null);
  ensureInputAreaVisible();
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, store.pendingAnonymousMode);
  }
  renderConversationsList();
  if (!clearMessages) return;
  // No chat owns the composer now: the page's text stays in its slot, not here
  clearMessageInput();
  clearConversationHash();
  store.setCurrentConversation(null);
  updateChatTitle(APP_NAME);
  renderModelDropdown();
  void updateConversationCost(null);
  renderChatHeader(null);
  getElementById<HTMLDivElement>('messages')?.replaceChildren(createWelcomeMessage());
  if (shouldAutoFocusInput()) {
    focusMessageInput();
  }
}

/** Ask for a name and create a project; returns it, or null when cancelled or refused. */
async function promptNewProject(): Promise<Project | null> {
  const name = (await showPrompt({ title: 'New project', message: 'Name the project', placeholder: 'e.g. Home, Bikes, a client' }))?.trim();
  if (!name) return null;
  try {
    const project = await projects.create({ name });
    useStore.getState().upsertProject(project);
    renderConversationsList();
    return project;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Failed to create the project.');
    return null;
  }
}

/** The sidebar's New project: create it and open its page. */
export async function createProjectAndOpen(): Promise<void> {
  const project = await promptNewProject();
  if (project) await navigateToProject(project.id);
}

/** The page's in-place rename (the edit already shows the new name). */
async function renameProject(project: Project, name: string): Promise<void> {
  try {
    useStore.getState().upsertProject(await projects.update(project.id, { name }));
    updateChatTitle(name);
    if (useStore.getState().activeProjectId === project.id) setComposerPlaceholder(`Start a chat in ${name}…`);
    renderConversationsList();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Failed to rename the project.');
    // put the old name back
    await navigateToProject(project.id);
  }
}

/** The owner's Share: who has access, adding a family member or removing one (after a confirm). */
async function shareProject(project: Project): Promise<void> {
  let people: Person[];
  try {
    people = await projects.people();
  } catch {
    toast.error('Could not load the family members.');
    return;
  }
  if (people.length === 0) {
    toast.info('There is no one else to share with.');
    return;
  }
  const { user, projects: list } = useStore.getState();
  openShareSheet({
    projectName: project.name,
    owner: { name: user?.name ?? 'You', picture: user?.picture },
    people,
    memberIds: new Set(list.find((p) => p.id === project.id)?.member_ids ?? project.member_ids),
    onAdd: (person) => addMember(project, person),
    onRemove: (person) => removeMember(project, person),
  });
}

async function addMember(project: Project, person: Person): Promise<boolean> {
  try {
    useStore.getState().upsertProject(await projects.addMember(project.id, person.id));
  } catch {
    toast.error(`Could not share the project with ${person.name}.`);
    return false;
  }
  await navigateToProject(project.id);
  return true;
}

async function removeMember(project: Project, person: Person): Promise<boolean> {
  const confirmed = await showConfirm({
    title: `Remove ${person.name}?`,
    message: `${person.name}'s chats in the project go back to their chat list. What they added to its memory stays.`,
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!confirmed) return false;
  try {
    await projects.removeMember(project.id, person.id);
  } catch {
    toast.error(`Could not remove ${person.name}.`);
    return false;
  }
  await loadProjects();
  await navigateToProject(project.id);
  return true;
}

async function deleteProject(project: Project): Promise<void> {
  const confirmed = await showConfirm({
    title: 'Delete project?',
    message: 'Its chats go back to your chat list (and the other members\'), and its memory and documents can be restored for 30 days.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await projects.remove(project.id);
  } catch {
    toast.error('Failed to delete the project.');
    return;
  }
  useStore.getState().removeProject(project.id);
  releaseChats(project.id);
  // The page's unsent text goes with the project (a pending save first, or it refills the slot)
  flushComposerDraft();
  useStore.getState().setConversationDraft(projectDraftKey(project.id), '');
  leaveProjectView();
  toast.success('Project deleted.');
}

async function leaveProject(project: Project): Promise<void> {
  const userId = useStore.getState().user?.id;
  if (!userId) return;
  const confirmed = await showConfirm({
    title: 'Leave project?',
    message: 'Your chats in it go back to your chat list. What you added to its memory stays with the project.',
    confirmLabel: 'Leave',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await projects.removeMember(project.id, userId);
  } catch {
    toast.error('Failed to leave the project.');
    return;
  }
  useStore.getState().removeProject(project.id);
  releaseChats(project.id);
  // The page's unsent text goes with the project (a pending save first, or it refills the slot)
  flushComposerDraft();
  useStore.getState().setConversationDraft(projectDraftKey(project.id), '');
  leaveProjectView();
}

async function loadMoreChats(project: Project): Promise<void> {
  if (!pageCursor) return;
  try {
    const page = await projects.conversations(project.id, pageCursor);
    pageCursor = page.pagination.next_cursor ?? null;
    pageHasMore = page.pagination.has_more;
    // Already in the server's count: listed before the store adds them
    for (const conv of page.conversations) listedChatIds.add(conv.id);
    storeChats(page.conversations); // the watch re-renders the list
  } catch (error) {
    log.error('Failed to load more project chats', { error });
  }
}

function pageCallbacks(project: Project): ProjectPageCallbacks {
  return {
    onLoadMoreChats: () => void loadMoreChats(project),
    onSaveInstructions: async (instructions) => {
      try {
        await projects.update(project.id, { instructions });
      } catch (error) {
        toast.error('Failed to save the instructions.');
        throw error;
      }
    },
    onRename: (name) => void renameProject(project, name),
    onShare: () => void shareProject(project),
    onDelete: () => void deleteProject(project),
    onLeave: () => void leaveProject(project),
    onDeleteMemory: async (memoryId) => {
      await memories.delete(memoryId);
      toast.success('Memory deleted.');
    },
    onSetMemoryProtected: async (memoryId, isProtected) => {
      await memories.setProtected(memoryId, isProtected);
    },
    onRestoreMemory: async (memoryId) => {
      await memories.restore(memoryId);
    },
    onRestorePreviousMemory: async (memoryId) => memories.restorePrevious(memoryId),
    onDeleteDocument: async (documentId) => {
      await documents.delete(documentId);
      toast.success('Document deleted.');
    },
    onRestoreDocument: async (documentId) => {
      await documents.restore(documentId);
    },
    onDownloadDocument: (documentId, fileName) => void downloadDocument(documentId, fileName),
  };
}

/** Choose a project (or create one) and move the chat into it. */
export function moveChatFromMenu(conversationId: string): void {
  const store = useStore.getState();
  const conv = store.conversations.find((c) => c.id === conversationId);
  openProjectPicker({
    title: 'Move to project',
    projects: store.projects,
    currentProjectId: conv?.project_id,
    onPick: (projectId) => void moveWithToast(conversationId, projectId),
    onNew: () =>
      void promptNewProject().then((project) => project && moveWithToast(conversationId, project.id)),
    onRemove: () => void moveWithToast(conversationId, null),
  });
}

async function moveWithToast(conversationId: string, projectId: string | null): Promise<void> {
  const previous = useStore.getState().conversations.find((c) => c.id === conversationId)?.project_id ?? null;
  if (!(await moveChatToProject(conversationId, projectId))) return;
  const name = useStore.getState().projects.find((p) => p.id === projectId)?.name;
  const undo = { label: 'Undo', onClick: () => void moveChatToProject(conversationId, previous) };
  toast.success(name ? `Moved to ${name}.` : 'Taken out of the project.', { action: undo });
}

/** The chat menu's Remove from project. */
export function removeChatFromProject(conversationId: string): void {
  void moveWithToast(conversationId, null);
}

/** Selection mode's Move to project: every selected chat into one project. */
export async function bulkMoveSelectedToProject(): Promise<void> {
  const store = useStore.getState();
  const body = buildBulkTrashRequest(store);
  if (!body) return;
  openProjectPicker({
    title: 'Move to project',
    projects: store.projects,
    onPick: (projectId) => void bulkMove(body, projectId),
    onNew: () => void promptNewProject().then((project) => project && bulkMove(body, project.id)),
  });
}

async function bulkMove(body: BulkTrashRequest, projectId: string): Promise<void> {
  let moved: string[];
  try {
    moved = await projects.bulkMove({ ...body, project_id: projectId });
  } catch {
    toast.error('Could not move the chats.');
    return;
  }
  const store = useStore.getState();
  for (const id of moved) store.updateConversation(id, { project_id: projectId });
  store.endSelection();
  renderSelectionChrome();
  renderConversationsList();
  const name = store.projects.find((p) => p.id === projectId)?.name ?? 'the project';
  const undo = {
    label: 'Undo',
    onClick: () => void projects.bulkMove({ ids: moved, project_id: null }).then((back) => {
      for (const id of back) useStore.getState().updateConversation(id, { project_id: null });
      renderConversationsList();
    }),
  };
  toast.success(`Moved ${moved.length} ${moved.length === 1 ? 'chat' : 'chats'} to ${name}.`, { action: undo });
}

/** Move a chat into a project (or out, with null); the store and sidebar follow. */
export async function moveChatToProject(conversationId: string, projectId: string | null): Promise<boolean> {
  try {
    await projects.moveChat(conversationId, projectId);
  } catch {
    toast.error(projectId ? 'Could not move the chat into the project.' : 'Could not take the chat out of the project.');
    return false;
  }
  useStore.getState().updateConversation(conversationId, { project_id: projectId });
  renderConversationsList();
  return true;
}
