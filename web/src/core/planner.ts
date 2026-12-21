/**
 * Planner module.
 * Handles planner navigation and management.
 */

import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import { planner } from '../api/planner';
import { toast } from '../components/Toast';
import {
  setActiveConversation,
  closeSidebar,
  setPlannerActive,
} from '../components/Sidebar';
import { renderMessages, updateChatTitle } from '../components/messages';
import { disableScrollOnImageLoad } from '../components/messages/image-load-scroll';
import { renderModelDropdown } from '../components/ModelSelector';
import { checkScrollButtonVisibility } from '../components/ScrollToBottom';
import { getElementById, clearElement, createElement } from '../utils/dom';
import {
  clearConversationHash,
  setPlannerHash,
} from '../router/deeplink';
import type { Conversation, Message, PlannerConversation, PlannerDashboard, Proposal } from '../types/api';
import { createDashboardElement, createDashboardLoadingElement, type DashboardActions } from '../components/PlannerDashboard';
import { createErrorLine } from '../components/PageParts';
import { PLANNER_DASHBOARD_CACHE_MS } from '../config';
import { getSyncManager } from '../sync/SyncManager';

import {
  ensureInputAreaVisible,
  flushComposerDraft,
  focusMessageInput,
  refocusMessageInputAfterSend,
  shouldAutoFocusInput,
} from '../components/MessageInput';

import { sendAppMessage } from './messaging';
import { renderChatHeader } from '../components/ChatHeader';
import { createWelcomeMessage } from '../components/WelcomeMessage';
import { askForTime, chooseOwner, planNextWeek } from './planner-actions';
import { renderPlannerHeader } from './planner-header';
import { cleanupPreviousConversation, completeChatOpen } from './conversation-switch';
import { reconcileOutboxWithServer } from './outbox';
import { updateConversationCost, updateAnonymousButtonState } from './toolbar';
import { DEFAULT_CONVERSATION_TITLE } from '../types/api';

const log = createLogger('planner');

/** Header title, model selector, cost and anonymous toggle for the planner. */
function resetChatHeaderForPlanner(): void {
  const { user } = useStore.getState();
  renderPlannerHeader({
    onPlanNextWeek: user?.todoist_connected && user.calendar_connected ? planNextWeek : null,
    onRefresh: () => void handlePlannerRefresh(),
    onClearChat: () => void handlePlannerReset(),
  });
  renderModelDropdown(); // Update model selector to show planner's model
  void updateConversationCost(null); // Clear cost display (planner has no cost yet)

  // Update anonymous button state (planner doesn't use anonymous mode)
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, false);
  }
}

/** The conversation shown while the planner loads. */
function plannerPlaceholderConversation(): Conversation {
  return {
    id: 'planner-loading',
    title: 'Planner',
    model: 'fast',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    messages: [],
  };
}

/** The current-conversation entry for the loaded planner conversation (messages render separately). */
function plannerConversationOf(convResponse: PlannerConversation): Conversation {
  return {
    id: convResponse.id,
    title: 'Planner',
    model: convResponse.model,
    created_at: convResponse.created_at || new Date().toISOString(),
    updated_at: convResponse.updated_at || new Date().toISOString(),
    messages: [],
  };
}

const dashboardActions: DashboardActions = {
  onRefresh: () => void handlePlannerRefresh(),
  onPlan: askForTime,
  onOwner: (event, button) => chooseOwner(event, button, showDashboard, () => void updateDashboard()),
};

/** Put a newer dashboard where the old one is; what is being read stays where it is. */
function showDashboard(dashboard: PlannerDashboard): void {
  const store = useStore.getState();
  store.setPlannerDashboard(dashboard);
  const current = getElementById<HTMLElement>('planner-dashboard');
  const messages = getElementById<HTMLDivElement>('messages');
  if (!store.isPlannerView || !current || !messages) return;
  const isAbove = current.getBoundingClientRect().bottom <= messages.getBoundingClientRect().top;
  const before = { height: messages.scrollHeight, top: messages.scrollTop };
  current.replaceWith(createDashboardElement(dashboard, dashboardActions));
  messages.scrollTop = isAbove ? before.top + messages.scrollHeight - before.height : before.top;
}

/** Replace the loading state with the dashboard and the planner messages, scrolled to the top. */
function renderPlannerContent(
  messagesContainer: HTMLDivElement,
  dashboard: PlannerDashboard,
  messages: Message[]
): void {
  // The history as any chat's, staying at the top (no image-load scroll either)
  disableScrollOnImageLoad();
  renderMessages(messages, { welcome: false, skipScrollToBottom: true });
  // The dashboard heads the list, and the planner opens on it
  messagesContainer.prepend(createDashboardElement(dashboard, dashboardActions));
  messagesContainer.scrollTop = 0;
}

/** Show the load failure in the dashboard area. */
function showPlannerLoadError(messagesContainer: HTMLDivElement): void {
  clearElement(messagesContainer);
  messagesContainer.appendChild(
    createElement('div', { class: 'planner-dashboard-message' }, [
      createErrorLine('Planner unavailable', 'Your day could not be loaded.', () => void handlePlannerRefresh()),
    ])
  );
}

/**
 * Navigate to the planner view.
 * The planner reuses the existing messages container and input area.
 * Dashboard is rendered as a special element at the top that scrolls with messages.
 *
 * Uses the navigation token pattern for race condition prevention:
 * 1. Call startNavigation() to get a token before async operations
 * 2. After async completes, check isNavigationValid(token) before rendering
 * 3. If invalid, another navigation started - abort without rendering
 */
export async function navigateToPlanner(forceRefresh: boolean = false): Promise<void> {
  log.info('Navigating to planner', { forceRefresh });
  const store = useStore.getState();

  // Get navigation token to detect if user navigates away during async operations
  // See docs/features/agents.md section "Routing Race Condition Prevention"
  const navToken = store.startNavigation();

  // Leave the previous chat as any chat screen does (its draft, stream, listeners)
  cleanupPreviousConversation('planner-loading');

  // If coming from agents or storage view, unhide the input area (they hide it)
  if (store.isAgentsView || store.isStorageView) {
    ensureInputAreaVisible();
  }

  // Update state — atomically clear all other views
  store.setActiveView('planner');
  setActiveConversation(null);
  setPlannerActive(true);
  setPlannerHash();

  // Set a placeholder conversation immediately to prevent race condition
  // This will be replaced with the real conversation once loaded
  store.setCurrentConversation(plannerPlaceholderConversation());

  resetChatHeaderForPlanner();

  // Get messages container
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (!messagesContainer) {
    log.error('Messages container not found');
    return;
  }

  // Clear messages and show loading state
  clearElement(messagesContainer);
  messagesContainer.appendChild(createDashboardLoadingElement());

  closeSidebar();

  // Load dashboard and conversation in parallel
  try {
    const cacheAge = Date.now() - (store.plannerDashboardLastFetch || 0);
    const cachedDashboard = store.plannerDashboard;
    const needsDashboardRefresh = !cachedDashboard || cacheAge > PLANNER_DASHBOARD_CACHE_MS;

    const [dashboard, convResponse] = await Promise.all([
      needsDashboardRefresh ? planner.getDashboard(forceRefresh) : Promise.resolve(cachedDashboard),
      planner.getConversation(),
    ]);

    // Check if user navigated away during the async fetch
    // This prevents a race condition where planner data renders on agents view
    // Uses navigation token pattern - if token changed, another navigation started
    if (!useStore.getState().isNavigationValid(navToken)) {
      log.info('User navigated away from planner during load, aborting render', { navToken });
      return;
    }

    // Update store
    if (needsDashboardRefresh) {
      store.setPlannerDashboard(dashboard);
    }
    store.setPlannerConversation(convResponse);
    getSyncManager()?.notePlannerLoaded();

    // Replace placeholder with real planner conversation
    store.setCurrentConversation(plannerConversationOf(convResponse));

    // Update model selector with the actual planner model (may differ from placeholder)
    renderModelDropdown();

    // Clear loading state and render dashboard + messages
    // Unconfirmed sends come back (failed ones with Retry), as on any chat's load
    const messages = reconcileOutboxWithServer(convResponse.id, convResponse.messages);
    // In the store as any chat's (Edit, Regenerate and sync read it there); the
    // planner sends its whole day's history, so it is one complete page
    store.setMessages(convResponse.id, messages, {
      older_cursor: null,
      newer_cursor: null,
      has_older: false,
      has_newer: false,
      total_count: messages.length,
    });
    renderPlannerContent(messagesContainer, dashboard, messages);
    const { streaming_message_id, lost_reply } = convResponse;
    completeChatOpen({ ...plannerConversationOf(convResponse), messages, streaming_message_id, lost_reply });

    // Check scroll button visibility after rendering planner
    checkScrollButtonVisibility();

    // If was_reset is true, the conversation was auto-reset
    if (convResponse.was_reset) {
      toast.info('A new day: the planner chat starts fresh.');
    }

    // Trigger proactive analysis if conversation is empty
    if (convResponse.messages.length === 0) {
      await triggerProactiveAnalysis(convResponse);
    }

    // Focus input after successful render (respects iOS auto-focus preferences)
    if (shouldAutoFocusInput()) {
      refocusMessageInputAfterSend();
    }
  } catch (error) {
    log.error('Failed to load planner', { error });
    showPlannerLoadError(messagesContainer);
  }
}

/**
 * Trigger proactive analysis for the planner.
 * This sends an automatic first message to get LLM insights on the user's schedule.
 */
async function triggerProactiveAnalysis(convResponse: { id: string; model: string }): Promise<void> {
  log.info('Triggering proactive analysis for planner');
  const store = useStore.getState();

  // Set the planner conversation as current so sendMessage uses it
  const plannerConv: Conversation = {
    id: convResponse.id,
    title: 'Planner',
    model: convResponse.model,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    messages: [],
  };
  store.setCurrentConversation(plannerConv);

  await sendAppMessage('Start my planning session', { action: { type: 'planner_start' } });
}

/**
 * Load the planner's data again, past every cache.
 */
async function handlePlannerRefresh(): Promise<void> {
  log.debug('Planner refresh clicked');
  const store = useStore.getState();

  // Invalidate frontend cache and re-navigate with force refresh
  store.invalidatePlannerCache();
  await navigateToPlanner(true); // Force backend to bypass cache too
}

/** Read the sources again and update the agenda in place. */
async function updateDashboard(): Promise<void> {
  try {
    showDashboard(await planner.getDashboard(true));
  } catch (error) {
    log.warn('Failed to update the dashboard', { error });
  }
}

// A delete or a plan approved on its card: the dashboard was read before the
// approval (no agent turn follows a tap), so show what it changed
const DASHBOARD_PROPOSALS = new Set(['chat_change', 'time_blocks']);
document.addEventListener('proposal:resolved', (event) => {
  const resolved = (event as CustomEvent<Proposal>).detail;
  if (!useStore.getState().isPlannerView || !DASHBOARD_PROPOSALS.has(resolved.kind) || resolved.state !== 'approved') return;
  void updateDashboard();
});

/**
 * Leave the planner view and return to normal chat.
 */
export function leavePlannerView(): void {
  log.debug('Leaving planner view');
  // Its draft is the planner chat's, saved before the chat stops being current
  flushComposerDraft();
  const store = useStore.getState();

  store.setActiveView('chat');
  setPlannerActive(false);

  // Clear the planner hash
  clearConversationHash();

  // Clear current conversation (was planner)
  store.setCurrentConversation(null);

  // Reset the header title
  updateChatTitle(DEFAULT_CONVERSATION_TITLE);

  // Clear stale UI state from planner
  renderModelDropdown(); // Reset to default model display
  void updateConversationCost(null); // Clear cost display
  renderChatHeader(null);

  // Update anonymous button state (reset to pending state)
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    updateAnonymousButtonState(anonymousBtn, store.pendingAnonymousMode);
  }

  // Clear messages to show welcome state
  const messagesContainer = getElementById<HTMLDivElement>('messages');
  if (messagesContainer) {
    messagesContainer.replaceChildren(createWelcomeMessage());
  }

  // Ensure input area is visible and focus input after leaving planner
  ensureInputAreaVisible();
  if (shouldAutoFocusInput()) {
    focusMessageInput();
  }
}

/**
 * Reset the planner conversation (clear all messages) and trigger fresh analysis.
 * Called from the top bar's menu, confirmed there.
 */
async function handlePlannerReset(): Promise<void> {
  const store = useStore.getState();

  try {
    // Reset conversation on server
    await planner.reset();

    // Clear the stored planner conversation
    store.setPlannerConversation(null);

    // Invalidate dashboard cache
    store.invalidatePlannerCache();

    toast.success('Planner chat cleared.');

    // Re-navigate to planner (will fetch fresh data and trigger proactive analysis)
    await navigateToPlanner();
  } catch (error) {
    log.error('Failed to reset planner', { error });
    toast.error('Couldn’t clear the planner chat.');
  }
}
