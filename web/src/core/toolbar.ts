/**
 * Toolbar module.
 * Handles toolbar buttons initialization and state management.
 */

import { getSyncManager } from '../sync/SyncManager';
import { useStore } from '../state/store';
import { conversations } from '../api/conversations';
import { costs } from '../api/costs';
import { toast } from '../components/Toast';
import { refreshSpendWarning } from '../components/SpendBanner';
import { updateCompactionIndicator } from '../components/CompactionIndicator';
import { updateFactsIndicator } from '../components/FactsIndicator';
import { updateScheduleIndicator } from '../components/ScheduleIndicator';
import { getElementById, createElement } from '../utils/dom';
import { STREAM_ICON, STREAM_OFF_ICON, setIcon } from '../utils/icons';
import { logger } from '../utils/logger';

import { isTempConversation } from '../utils/conversation-id';

// UI-local (F2): the open chat's cost, shown in its More menu; refetched on every switch
let openChatCost: { convId: string; text: string } | null = null;

/** What the open chat has cost so far, or null when unknown, zero or another chat. */
export function getOpenChatCost(convId: string): string | null {
  return openChatCost?.convId === convId ? openChatCost.text : null;
}

/**
 * Update the open chat's cost.
 * Also refreshes the compaction, facts and schedules chips, which
 * change at the same moments (conversation load, end of each turn).
 */
export async function updateConversationCost(convId: string | null): Promise<void> {
  const savedId = convId && !isTempConversation(convId) ? convId : null;
  void updateCompactionIndicator(savedId);
  void updateFactsIndicator(savedId);
  void updateScheduleIndicator(savedId);

  const setCost = (text: string): void => {
    openChatCost = text && convId ? { convId, text } : null;
  };

  if (!convId || isTempConversation(convId)) {
    setCost('');
    return;
  }

  try {
    const costData = await costs.getConversationCost(convId);
    // Only show cost if it's greater than 0
    if (useStore.getState().currentConversation?.id === convId) {
      setCost(costData.cost_usd > 0 ? costData.formatted : '');
    }
    // And the spend warning (S12)
    void refreshSpendWarning();
  } catch {
    // Ignore errors - cost display is optional
    setCost('');
  }
}

/**
 * Initialize toolbar buttons (stream toggle, search toggle, imagegen toggle).
 */
export function initToolbarButtons(): void {
  const store = useStore.getState();
  const streamBtn = getElementById<HTMLButtonElement>('stream-btn');
  const searchBtn = getElementById<HTMLButtonElement>('search-btn');
  const imagegenBtn = getElementById<HTMLButtonElement>('imagegen-btn');

  // The switches live in a menu behind the options button
  const optionsBtn = getElementById<HTMLButtonElement>('toolbar-options-btn');
  const togglesPanel = document.querySelector<HTMLDivElement>('.toolbar-toggles');
  if (optionsBtn && togglesPanel) {
    const setOpen = (open: boolean): void => {
      togglesPanel.classList.toggle('open', open);
      optionsBtn.setAttribute('aria-expanded', String(open));
    };
    optionsBtn.addEventListener('click', () => setOpen(!togglesPanel.classList.contains('open')));
    // Capture: the model button stops its click, and only one menu is open
    // at a time. A choice closes the menu too: what it set shows in the box
    document.addEventListener(
      'click',
      (e) => {
        if (!optionsBtn.contains(e.target as Node)) setOpen(false);
      },
      { capture: true }
    );
    optionsBtn.parentElement?.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !togglesPanel.classList.contains('open')) return;
      e.stopPropagation();
      setOpen(false);
      optionsBtn.focus();
    });
  }

  // Initialize stream button state from store
  if (streamBtn) {
    updateStreamButtonState(streamBtn, store.streamingEnabled);
    streamBtn.addEventListener('click', () => {
      const currentState = useStore.getState().streamingEnabled;
      const newState = !currentState;
      useStore.getState().setStreamingEnabled(newState);
      updateStreamButtonState(streamBtn, newState);
    });
  }

  // Initialize search button (one-shot toggle for web_search tool)
  if (searchBtn) {
    updateSearchButtonState(searchBtn, store.forceTools.includes('web_search'));
    searchBtn.addEventListener('click', () => {
      useStore.getState().toggleForceTool('web_search');
      const isActive = useStore.getState().forceTools.includes('web_search');
      updateSearchButtonState(searchBtn, isActive);
    });
  }

  // Initialize image generation button (one-shot toggle for generate_image tool)
  if (imagegenBtn) {
    updateImagegenButtonState(imagegenBtn, store.forceTools.includes('generate_image'));
    imagegenBtn.addEventListener('click', () => {
      useStore.getState().toggleForceTool('generate_image');
      const isActive = useStore.getState().forceTools.includes('generate_image');
      updateImagegenButtonState(imagegenBtn, isActive);
    });
  }

  // Initialize anonymous mode button (per-conversation toggle)
  const anonymousBtn = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousBtn) {
    const currentConvId = store.currentConversation?.id;
    const isAnonymous = currentConvId
      ? store.getAnonymousMode(currentConvId)
      : store.pendingAnonymousMode;
    updateAnonymousButtonState(anonymousBtn, isAnonymous);
    anonymousBtn.addEventListener('click', () => {
      const state = useStore.getState();
      const convId = state.currentConversation?.id;
      if (!convId) {
        // On a project's page a send starts a chat in the project: never anonymous
        if (state.isProjectView) {
          toast.info("An anonymous chat can’t be in a project. Start it outside the project.");
          return;
        }
        // No conversation exists, store as pending anonymous mode
        const newState = !state.pendingAnonymousMode;
        state.setPendingAnonymousMode(newState);
        updateAnonymousButtonState(anonymousBtn, newState);
        return;
      }
      const currentState = state.getAnonymousMode(convId);
      const newState = !currentState;
      // An anonymous chat is never in a project (it would get no project memory)
      if (newState && state.currentConversation?.project_id) {
        toast.info("An anonymous chat can’t be in a project. Remove this chat from the project first.");
        return;
      }
      state.setAnonymousMode(convId, newState);
      updateAnonymousButtonState(anonymousBtn, newState);
      // Temp conversations don't exist server-side yet - the flag travels
      // with the first chat request instead (sendMessage migrates it to the
      // persisted ID), so there is nothing to persist and the call would 404.
      if (isTempConversation(convId)) {
        return;
      }
      // Persist so the setting survives a reload. Optimistic, but rolled back
      // on failure: without the rollback a failed write left the session UI
      // claiming a state the server never stored (the server ORs its flag, so
      // the divergence surfaced only when turning anonymous OFF - the UI said
      // memory-enabled while the server kept the conversation anonymous).
      getSyncManager()?.noteLocalChange(convId);
      void conversations
        .setAnonymousMode(convId, newState)
        // Again once committed: a poll started during the request must not
        // revert the toggle (privacy-relevant - a send would use the old flag)
        .then(() => getSyncManager()?.noteLocalChange(convId))
        .catch((error: unknown) => {
        logger.error('Failed to persist anonymous mode', { error });
        useStore.getState().setAnonymousMode(convId, currentState);
        updateAnonymousButtonState(anonymousBtn, currentState);
        toast.error('Couldn’t change anonymous mode. Try again.');
      });
    });
  }
}

/**
 * Update stream button visual state.
 */
function updateStreamButtonState(btn: HTMLButtonElement, enabled: boolean): void {
  btn.classList.toggle('active', enabled);
  btn.setAttribute('aria-pressed', String(enabled));
  // Keep the label span - the menu shows it
  setIcon(btn, enabled ? STREAM_ICON : STREAM_OFF_ICON);
  btn.append(createElement('span', { class: 'toolbar-toggle-label' }, ['Streaming']));
  btn.title = enabled ? 'Streaming enabled (click to disable)' : 'Streaming disabled (click to enable)';
}

/**
 * Update search button visual state.
 */
function updateSearchButtonState(btn: HTMLButtonElement, active: boolean): void {
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', String(active));
  btn.title = active ? 'Web search will be used for next message' : 'Force web search for next message';
}

/**
 * Update image generation button visual state.
 */
function updateImagegenButtonState(btn: HTMLButtonElement, active: boolean): void {
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', String(active));
  btn.title = active ? 'Image generation will be used for next message' : 'Force image generation for next message';
}

/**
 * Update anonymous mode button visual state.
 */
export function updateAnonymousButtonState(btn: HTMLButtonElement, active: boolean): void {
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', String(active));
  btn.title = active ? 'Anonymous mode enabled - memory and integrations disabled' : 'Anonymous mode - disable memory and integrations';
}

/**
 * A loaded chat's saved anonymous mode, in the store and on the button (a
 * chat screen of its own, the planner or a program, as opening any chat does).
 */
export function adoptAnonymousMode(convId: string, active: boolean): void {
  useStore.getState().setAnonymousMode(convId, active);
  const anonymousButton = getElementById<HTMLButtonElement>('anonymous-btn');
  if (anonymousButton) updateAnonymousButtonState(anonymousButton, active);
}

/**
 * Reset force tools and update UI after message is sent.
 */
export function resetForceTools(): void {
  const searchBtn = getElementById<HTMLButtonElement>('search-btn');
  const imagegenBtn = getElementById<HTMLButtonElement>('imagegen-btn');
  useStore.getState().clearForceTools();
  if (searchBtn) {
    updateSearchButtonState(searchBtn, false);
  }
  if (imagegenBtn) {
    updateImagegenButtonState(imagegenBtn, false);
  }
}
