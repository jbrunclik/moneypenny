/**
 * Agents module.
 * The Agents page: opening it, keeping it current, and what its jobs' buttons do.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { jobs } from '../api/jobs';
import { schedules } from '../api/schedules';
import { ApiError } from '../api/http';
import { toast } from '../components/Toast';
import {
  setActiveConversation,
  closeSidebar,
  setAgentsActive,
  renderConversationsList,
} from '../components/Sidebar';
import {
  updateChatTitle,
  hasActiveStreamingContext,
  cleanupStreamingContext,
  cleanupNewerMessagesScrollListener,
} from '../components/messages';
import { renderModelDropdown } from '../components/ModelSelector';
import { createErrorLine, createLoadingLine, createPage } from '../components/PageParts';
import { getElementById } from '../utils/dom';
import {
  clearConversationHash,
  setAgentsHash,
} from '../router/deeplink';
import { setCurrentConversationForBlobs } from '../utils/thumbnail-blob-urls';
import {
  ensureInputAreaVisible,
  focusMessageInput,
  shouldAutoFocusInput,
} from '../components/MessageInput';
import type { AgentDraft, Job, JobDetail, JobsOverviewResponse } from '../types/api';

import { renderChatHeader } from '../components/ChatHeader';
import { createWelcomeMessage } from '../components/WelcomeMessage';
import { renderAgentsHeader } from './agent-header';
import { updateConversationCost, updateAnonymousButtonState } from './toolbar';
import { selectConversation } from './conversation';
import { DEFAULT_CONVERSATION_TITLE } from '../types/api';

const log = createLogger('agents');

/**
 * Initialize the agents module.
 * Call this once during app initialization.
 */
export function initAgents(): void {
  // An open page shows the store's jobs: what it loads, and what the sync brings
  useStore.subscribe(
    (state) => state.commandCenterData,
    (data) => {
      if (data && useStore.getState().isAgentsView) void showPage(data);
    }
  );
  useStore.subscribe(
    (state) => ({ unread: state.commandCenterData?.total_unread, waiting: state.commandCenterData?.jobs_waiting }),
    () => {
      // Re-render sidebar when badge counts change
      renderConversationsList();
    },
    { equalityFn: (a, b) => a?.unread === b?.unread && a?.waiting === b?.waiting }
  );
}

/**
 * Reset the chat-only controls: the anonymous toggle goes off and the input
 * area and scroll button hide (the agents view is not a chat).
 */
function hideChatChrome(): void {
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, false);
  }
  const inputArea = document.querySelector<HTMLDivElement>('.input-area');
  if (inputArea) {
    inputArea.classList.add('hidden');
  }
  const scrollToBottomBtn = document.querySelector<HTMLButtonElement>('.scroll-to-bottom');
  if (scrollToBottomBtn) {
    scrollToBottomBtn.classList.add('hidden');
  }
}

const PAGE_SELECTOR = '.agents-page';

/** Put the page on screen: the same unfolded runs, scroll place and focus as before. */
async function showPage(data: JobsOverviewResponse, stale = false): Promise<void> {
  // Lazy-load the view (keeps it out of the main chunk)
  const { createAgentsPage } = await import('../components/AgentsPage');
  const messages = getElementById<HTMLDivElement>('messages');
  if (!messages || !useStore.getState().isAgentsView) return;

  const before = messages.querySelector<HTMLElement>(PAGE_SELECTOR);
  const jobOf = (el: Element): string => el.closest<HTMLElement>('[data-job-id]')?.dataset.jobId ?? '';
  const openRuns = new Set([...(before?.querySelectorAll('details.job-runs[open]') ?? [])].map(jobOf));
  const focused = before?.contains(document.activeElement) ? document.activeElement : null;
  const { scrollTop } = messages;

  const page = createAgentsPage(
    data,
    {
      onNewAgent: () => void editAgent(() => Promise.resolve([])),
      onRetryLoad: () => void refreshAgents(),
      onOpenChat: (job) => void selectConversation(job.conversation_id),
      onRun: (job) => void handleJobRun(job),
      onPause: (job) => void handleJobAction(job, () => schedules.pause(job.id), 'Schedule paused.'),
      onResume: (job) => void handleJobAction(job, () => schedules.resume(job.id), 'Schedule resumed.'),
      onCancel: (job) => void handleJobAction(job, () => schedules.remove(job.id), 'Cancelled.'),
      onEdit: (job) => void handleAgentEditById(job.id),
      onSettings: () => void openSettings(),
      // Creating the agent removes the item it takes over
      onMakeAgent: (job) => void editAgent(async () => [undefined, await schedules.agentDraft(job.id)]),
    },
    { stale, openRuns }
  );
  messages.replaceChildren(page);
  if (!before) return;
  messages.scrollTop = scrollTop;
  if (focused) {
    const selector = `[data-job-id="${CSS.escape(jobOf(focused))}"] ${focused.tagName.toLowerCase()}.${[...focused.classList].join('.')}`;
    if (jobOf(focused)) page.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }
}

/** Load the jobs (an open page shows them); what is on screen stays when that fails. */
async function refreshAgents(): Promise<void> {
  try {
    useStore.getState().setCommandCenterData(await jobs.overview());
  } catch (error) {
    log.error('Failed to load the jobs', { error });
    const { commandCenterData, isAgentsView } = useStore.getState();
    if (!isAgentsView) return;
    if (commandCenterData) await showPage(commandCenterData, true);
    else showPlaceholder(createErrorLine('Couldn’t load the agents', 'Check the connection and try again.', () => void navigateToAgents()));
  }
}

function showPlaceholder(line: HTMLElement): void {
  getElementById<HTMLDivElement>('messages')?.replaceChildren(createPage('agents-page', [line]));
}

/**
 * Open the Agents page: the jobs as they were last seen at once, then as they
 * are now. What finishes loading after the user moved on only fills the store
 * (showPage checks the view is still open).
 */
export async function navigateToAgents(): Promise<void> {
  log.info('Navigating to agents');
  const store = useStore.getState();
  store.startNavigation(); // other views' loads still under way are dropped

  // Clean up UI state from previous conversation
  setCurrentConversationForBlobs('agents-loading');
  cleanupNewerMessagesScrollListener();
  if (hasActiveStreamingContext()) cleanupStreamingContext();

  // Update state — atomically clear all other views
  store.setActiveView('agents');
  setActiveConversation(null);
  setAgentsActive(true);
  setAgentsHash();
  store.setCurrentConversation(null);

  renderModelDropdown(); // Update model selector (will show default since no conversation)
  void updateConversationCost(null); // Clear cost display
  renderAgentsHeader(() => void editAgent(() => Promise.resolve([])));
  hideChatChrome();
  closeSidebar();

  const { commandCenterData } = useStore.getState();
  showPlaceholder(createLoadingLine('Loading the agents…'));
  const messages = getElementById<HTMLDivElement>('messages');
  if (messages) messages.scrollTop = 0;
  if (commandCenterData) await showPage(commandCenterData);
  await refreshAgents();
}

// A card answered on the page: the list and the sidebar badges follow
document.addEventListener('proposal:resolved', () => {
  if (!useStore.getState().isAgentsView) return;
  void refreshAgents();
});

/** Run a standing job now: its row says so while it runs, its runs unfold with the outcome. */
async function handleJobRun(job: Job): Promise<void> {
  log.debug('Job run triggered', { jobId: job.id });
  document.querySelector(`[data-job-id="${CSS.escape(job.id)}"] details.job-runs`)?.setAttribute('open', '');
  const { commandCenterData, setCommandCenterData } = useStore.getState();
  if (commandCenterData) {
    const running = commandCenterData.jobs.map((j) => (j.id === job.id ? { ...j, status: 'running' as const } : j));
    setCommandCenterData({ ...commandCenterData, jobs: running });
  }
  try {
    const { status } = await schedules.run(job.id);
    if (status === 'failed') toast.error(`“${job.title}” couldn’t finish.`);
    else if (status === 'approval') toast.warning(`“${job.title}” needs your yes.`);
    else toast.success(status === 'silent' ? `“${job.title}” ran: nothing new.` : `“${job.title}” is done.`);
  } catch (error) {
    log.error('Failed to run job', { error });
    // The server says why (over budget, waiting for approval, running)
    toast.error(error instanceof ApiError ? error.message : 'Couldn’t run it right now.');
  }
  await refreshAgents();
}

/**
 * Run a standing chat's job now from its chat header. The run's result
 * arrives in the chat (its sync picks it up); the toast says what happened.
 */
export async function handleStandingRun(jobId: string): Promise<void> {
  const loadingToast = toast.loading('Running…');
  try {
    const { run, message } = await jobs.run(jobId);
    loadingToast.dismiss();
    if (run.status === 'failed') toast.error(message);
    else if (run.status === 'waiting_approval') toast.warning(message);
    else toast.success(message);
  } catch (error) {
    log.error('Failed to run standing chat', { jobId, error });
    loadingToast.dismiss();
    toast.error(error instanceof ApiError ? error.message : 'Couldn’t run it right now.');
  }
}

/** Pause, resume or cancel a job, then show the refreshed list. */
async function handleJobAction(job: Job, action: () => Promise<unknown>, done: string): Promise<void> {
  try {
    await action();
    toast.success(done);
    await refreshAgents();
  } catch (error) {
    log.error('Job action failed', { jobId: job.id, error });
    toast.error(error instanceof ApiError ? error.message : 'That didn’t work. Try again.');
  }
}

/**
 * The editor: a new agent, a chat's check becoming one, or the agent being
 * edited, whichever `load` brings. The page (or, from the agent's own chat,
 * the job list in the store) then follows; a deleted agent's chat closes.
 */
async function editAgent(load: () => Promise<[agent?: JobDetail | undefined, draft?: AgentDraft]>): Promise<void> {
  try {
    const { showAgentEditor } = await import('../components/AgentEditor');
    const result = await showAgentEditor(...(await load()));
    if (!result) return;
    log.info('Agent saved', { agentId: result === 'deleted' ? null : result.id, deleted: result === 'deleted' });
    if (useStore.getState().isAgentsView) await refreshAgents();
    else if (result === 'deleted') await navigateToAgents();
    else useStore.getState().setCommandCenterData(await jobs.overview());
    renderConversationsList();
  } catch (error) {
    log.error('Failed to open the agent editor', { error });
    toast.error(error instanceof ApiError ? error.message : 'Couldn’t load the agent. Try again.');
  }
}

/** The built-in agents' schedule is set in Settings, under Notifications. */
export async function openSettings(): Promise<void> {
  const { openSettingsPopup } = await import('../components/SettingsPopup');
  await openSettingsPopup('notifications');
}

/** Edit an agent by its id (the job's menu, the agent chat's menu). */
export function handleAgentEditById(agentId: string): Promise<void> {
  return editAgent(async () => [await jobs.get(agentId)]);
}

/**
 * Leave the agents view and return to normal chat.
 * @param clearMessages - Whether to clear messages and show welcome state (default: true)
 *                        Pass false when navigating to a specific conversation.
 */
export function leaveAgentsView(clearMessages: boolean = true): void {
  log.debug('Leaving agents view', { clearMessages });
  const store = useStore.getState();

  store.setActiveView('chat');
  setAgentsActive(false);

  // Show input area and scroll button (were hidden in agents view)
  ensureInputAreaVisible();

  // Update anonymous button state
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, store.pendingAnonymousMode);
  }

  // Only clear UI state if not navigating to a conversation
  if (clearMessages) {
    // Clear the agents hash
    clearConversationHash();

    // Clear current conversation (was in agents view)
    store.setCurrentConversation(null);

    // Reset the header title
    updateChatTitle(DEFAULT_CONVERSATION_TITLE);

    // Clear stale UI state
    renderModelDropdown();
    void updateConversationCost(null);
    renderChatHeader(null);

    // Clear messages to show welcome state
    const messagesContainer = getElementById<HTMLDivElement>('messages');
    if (messagesContainer) {
      messagesContainer.replaceChildren(createWelcomeMessage());
    }

    // Focus input after leaving agents view (respects iOS auto-focus preferences)
    if (shouldAutoFocusInput()) {
      focusMessageInput();
    }
  }
}
