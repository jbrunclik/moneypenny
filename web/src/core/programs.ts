/**
 * Sports and Language: the page that lists the programs, a program's chat,
 * and creating, deleting and restarting programs. core/sports.ts and
 * core/language.ts each make one of these areas.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import type { ProgramNamespace } from '../api/programs';
import { toast } from '../components/Toast';
import { setActiveConversation, closeSidebar } from '../components/Sidebar';
import { renderMessages, updateChatTitle } from '../components/messages';
import { enableScrollOnImageLoad } from '../components/messages/image-load-scroll';
import { renderModelDropdown } from '../components/ModelSelector';
import { checkScrollButtonVisibility } from '../components/ScrollToBottom';
import { getElementById } from '../utils/dom';
import { clearConversationHash } from '../router/deeplink';
import type { Conversation, LanguageConversation, Message, QuickAction, SportsConversation } from '../types/api';
import { mountQuickActionsBar, unmountQuickActionsBar, openQuickActionsEditor } from './quick-actions';
import { createProgramsPage, type Program } from '../components/ProgramsPage';
import { showNewProgramDialog, type NewProgram } from '../components/NewProgramDialog';
import { createErrorLine, createLoadingLine, createPage } from '../components/PageParts';
import { PROGRAMS_CACHE_MS } from '../config';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import {
  ensureInputAreaVisible,
  flushComposerDraft,
  hideInputArea,
  focusMessageInput,
  refocusMessageInputAfterSend,
  shouldAutoFocusInput,
} from '../components/MessageInput';
import { sendMessage } from './messaging';
import { cleanupPreviousConversation, completeChatOpen } from './conversation-switch';
import { reconcileOutboxWithServer } from './outbox';
import { renderChatHeader } from '../components/ChatHeader';
import { createWelcomeMessage } from '../components/WelcomeMessage';
import { updateConversationCost, updateAnonymousButtonState } from './toolbar';
import { renderProgramHeader, renderProgramsHeader } from './program-header';
import { DEFAULT_CONVERSATION_TITLE } from '../types/api';

const log = createLogger('programs');

type ProgramConversation = SportsConversation | LanguageConversation;

interface ProgramApi {
  getPrograms: () => Promise<Program[]>;
  createProgram: (data: NewProgram) => Promise<unknown>;
  deleteProgram: (id: string) => Promise<void>;
  getConversation: (id: string) => Promise<ProgramConversation>;
  reset: (id: string) => Promise<unknown>;
  updateQuickActions: (id: string, actions: QuickAction[]) => Promise<Program>;
}

export interface ProgramAreaConfig {
  namespace: ProgramNamespace;
  /** The page's title, in the bar and the window */
  title: string;
  api: ProgramApi;
  setHash: (programId?: string) => void;
  /** Mark the sidebar's entry */
  setActive: (active: boolean) => void;
  /** The area's part of the store */
  cached: () => { programs: Program[] | null; fetchedAt: number | null };
  setPrograms: (programs: Program[]) => void;
  setCurrentProgram: (id: string | null) => void;
  invalidate: () => void;
}

export interface ProgramArea {
  openList: (forceRefresh?: boolean) => Promise<void>;
  openProgram: (programId: string) => Promise<void>;
  leave: () => void;
}

/** A conversation for the store: the chat's id, or the list's stand-in. */
function asConversation(title: string, { id, model, created_at, updated_at }: Pick<ProgramConversation, 'id' | 'model' | 'created_at' | 'updated_at'>): Conversation {
  return { id, title, model, created_at, updated_at, messages: [] };
}

/** An empty program chat: the coach speaks first. */
async function startSession(): Promise<void> {
  const textarea = getElementById<HTMLTextAreaElement>('message-input');
  if (!textarea) return;
  textarea.value = '[System: session-start]';
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  await sendMessage();
}

/** The program chat's history, drawn as any chat's (an empty one waits for the coach). */
function renderConversation(messages: Message[]): void {
  enableScrollOnImageLoad();
  renderMessages(messages, { welcome: false });
}

/** What changes around the message list when the area's page opens. */
function showPlaceholder(config: ProgramAreaConfig): void {
  const { namespace, title } = config;
  const store = useStore.getState();
  cleanupPreviousConversation(`${namespace}-loading`);
  store.setActiveView(namespace);
  config.setCurrentProgram(null);
  setActiveConversation(null);
  config.setActive(true);
  config.setHash();
  const now = new Date().toISOString();
  store.setCurrentConversation(asConversation(title, { id: `${namespace}-loading`, model: 'fast', created_at: now, updated_at: now }));
  updateChatTitle(title);
  renderModelDropdown();
  void updateConversationCost(null);
  renderProgramsHeader(title, null);
  unmountQuickActionsBar();
  const anonymousButton = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousButton) updateAnonymousButtonState(anonymousButton, false);
  hideInputArea();
  closeSidebar();
}

async function loadPrograms(config: ProgramAreaConfig, forceRefresh: boolean): Promise<Program[]> {
  const { api } = config;
  const { programs, fetchedAt } = config.cached();
  const fresh = programs !== null && Date.now() - (fetchedAt ?? 0) <= PROGRAMS_CACHE_MS;
  return fresh && !forceRefresh ? programs : api.getPrograms();
}

async function openList(config: ProgramAreaConfig, forceRefresh = false): Promise<void> {
  const { namespace, title } = config;
  log.info('Opening programs', { namespace, forceRefresh });
  const navToken = useStore.getState().startNavigation();
  showPlaceholder(config);
  const container = getElementById<HTMLDivElement>('messages');
  if (!container) return;
  container.replaceChildren(createPage('programs-page', [createLoadingLine('Loading programs…')]));

  try {
    const programs = await loadPrograms(config, forceRefresh);
    if (!useStore.getState().isNavigationValid(navToken)) return;
    if (programs !== config.cached().programs) config.setPrograms(programs);
    const onCreate = (): void => showNewProgramDialog(namespace, programs.map((p) => p.name), (data) => void create(config, data));
    // An empty page's own button is the only one
    renderProgramsHeader(title, programs.length > 0 ? onCreate : null);
    container.replaceChildren(
      createProgramsPage(namespace, programs, {
        onCreate,
        onDelete: (id) => void remove(config, id),
        onOpen: (id) => void openProgram(config, id),
      })
    );
    container.scrollTop = 0;
    checkScrollButtonVisibility();
  } catch (error) {
    log.error('Failed to load programs', { namespace, error });
    if (!useStore.getState().isNavigationValid(navToken)) return;
    container.replaceChildren(
      createPage('programs-page', [createErrorLine('Programs unavailable', 'Your programs could not be loaded.', () => void openList(config, true))])
    );
  }
}

/** The program's bar and quick actions, or a plain bar for one that is gone. */
function renderChrome(config: ProgramAreaConfig, programId: string, program: Program | undefined): void {
  const { namespace, api } = config;
  if (!program) {
    renderChatHeader(null);
    unmountQuickActionsBar();
    return;
  }
  renderProgramHeader(namespace, program, {
    onBack: () => void openList(config),
    onRestart: () => void restart(config, programId),
    onQuickActions: () => void openQuickActionsEditor(),
  });
  mountQuickActionsBar({
    namespace,
    programId,
    actions: program.quick_actions,
    save: (actions) => saveQuickActions(config, programId, actions),
    load: async () => (await api.getPrograms()).find((p) => p.id === programId)?.quick_actions ?? [],
  });
}

async function openProgram(config: ProgramAreaConfig, programId: string): Promise<void> {
  const { namespace, title, api } = config;
  log.info('Opening program', { namespace, programId });
  const store = useStore.getState();
  const navToken = store.startNavigation();
  cleanupPreviousConversation(`${namespace}-loading`);
  store.setActiveView(namespace);
  // Its placeholder until the chat arrives: a send meanwhile is refused,
  // not posted to the chat shown before (messaging.ts isSendBlocked)
  const now = new Date().toISOString();
  store.setCurrentConversation(asConversation(title, { id: `${namespace}-loading`, model: 'fast', created_at: now, updated_at: now }));
  config.setCurrentProgram(programId);
  config.setHash(programId);
  ensureInputAreaVisible();
  const container = getElementById<HTMLDivElement>('messages');
  if (!container) return;
  container.replaceChildren(createPage('programs-page', [createLoadingLine('Opening program…')]));

  try {
    const conversation = await api.getConversation(programId);
    if (!useStore.getState().isNavigationValid(navToken)) return;
    // Not cached after a page reload
    let { programs } = config.cached();
    if (!programs) {
      programs = await api.getPrograms();
      config.setPrograms(programs);
    }
    const program = programs.find((p) => p.id === programId);
    const name = program?.name ?? title;
    store.setCurrentConversation(asConversation(name, conversation));
    setCurrentConversationForBlobs(conversation.id);
    updateChatTitle(name);
    renderModelDropdown();
    renderChrome(config, programId, program);
    void updateConversationCost(conversation.id);
    // Unconfirmed sends come back (failed ones with Retry), as on any chat's load
    const messages = reconcileOutboxWithServer(conversation.id, conversation.messages);
    // The newest page; older ones load on scroll (completeChatOpen)
    store.setMessages(conversation.id, messages, conversation.message_pagination);
    renderConversation(messages);
    const { streaming_message_id, lost_reply } = conversation;
    completeChatOpen({ ...asConversation(name, conversation), messages, streaming_message_id, lost_reply });
    if (conversation.messages.length === 0) await startSession();
    if (shouldAutoFocusInput()) refocusMessageInputAfterSend();
  } catch (error) {
    log.error('Failed to open program', { namespace, error });
    if (!useStore.getState().isNavigationValid(navToken)) return;
    container.replaceChildren(
      createPage('programs-page', [createErrorLine('Program unavailable', 'Its chat could not be loaded.', () => void openProgram(config, programId))])
    );
  }
}

async function create(config: ProgramAreaConfig, data: NewProgram): Promise<void> {
  const { namespace, api } = config;
  try {
    await api.createProgram(data);
    config.invalidate();
    await openList(config, true);
  } catch (error) {
    log.error('Failed to create program', { namespace, error });
    toast.error('Couldn’t save this program. Try again.');
  }
}

async function remove(config: ProgramAreaConfig, id: string): Promise<void> {
  const { namespace, api } = config;
  try {
    await api.deleteProgram(id);
    toast.success('Program deleted.');
    config.invalidate();
    await openList(config, true);
  } catch (error) {
    log.error('Failed to delete program', { namespace, error });
    toast.error('Couldn’t delete this program. Try again.');
  }
}

/** Persist quick actions and refresh the cached program list. */
async function saveQuickActions(config: ProgramAreaConfig, programId: string, actions: QuickAction[]): Promise<QuickAction[]> {
  const { api } = config;
  const updated = await api.updateQuickActions(programId, actions);
  config.setPrograms((config.cached().programs ?? []).map((p) => (p.id === updated.id ? updated : p)));
  return updated.quick_actions;
}

async function restart(config: ProgramAreaConfig, programId: string): Promise<void> {
  const { namespace, api } = config;
  try {
    await api.reset(programId);
    await openProgram(config, programId);
  } catch (error) {
    log.error('Failed to restart program chat', { namespace, error });
    toast.error('Couldn’t clear this chat. Try again.');
  }
}

/** Back to the normal chat's start page. */
function leave(config: ProgramAreaConfig): void {
  // Its draft is the program chat's, saved before the chat stops being current
  flushComposerDraft();
  const store = useStore.getState();
  store.setActiveView('chat');
  config.setCurrentProgram(null);
  config.setActive(false);
  clearConversationHash();
  store.setCurrentConversation(null);
  updateChatTitle(DEFAULT_CONVERSATION_TITLE);
  renderModelDropdown();
  void updateConversationCost(null);
  renderChatHeader(null);
  unmountQuickActionsBar();
  const anonymousButton = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousButton) updateAnonymousButtonState(anonymousButton, store.pendingAnonymousMode);
  getElementById<HTMLDivElement>('messages')?.replaceChildren(createWelcomeMessage());
  ensureInputAreaVisible();
  if (shouldAutoFocusInput()) focusMessageInput();
}

export function createProgramArea(config: ProgramAreaConfig): ProgramArea {
  return {
    openList: (forceRefresh) => openList(config, forceRefresh),
    openProgram: (programId) => openProgram(config, programId),
    leave: () => leave(config),
  };
}
