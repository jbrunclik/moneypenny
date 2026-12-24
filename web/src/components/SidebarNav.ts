/**
 * The places above the chats (planner, agents, sports, language), and which
 * place or chat the sidebar marks as open.
 */

import { createElement } from '../utils/dom';
import { LANGUAGE_ICON, PLANNER_ICON, ROBOT_ICON, SPORTS_ICON, createIconElement } from '../utils/icons';
import type { IconHtml } from '../utils/icons';
import { useStore } from '../state/store';
import { cachedNavShown } from '../state/list-cache';
import type { JobsOverviewResponse, User } from '../types/api';

const el = createElement;

/**
 * Check if the planner entry should be shown.
 * Only visible when user has Todoist or Google Calendar connected.
 */
function shouldShowPlanner(user: User | null): boolean {
  if (!user) return false;
  // The user's integration flags (from /auth/me and sign-in)
  return user.todoist_connected || user.calendar_connected;
}

/** A place (planner, agents, sports, language): its icon, with any badges on it, over its label. */
function navEntry(
  name: string,
  label: string,
  icon: IconHtml,
  isActive: boolean,
  title: string,
  badges: HTMLElement[] = [],
): HTMLElement {
  const symbol = createIconElement('nav-entry-icon', icon);
  symbol.append(...badges);
  return el(
    'div',
    {
      class: `nav-entry ${name}-entry ${isActive ? 'active' : ''}`,
      'data-route': name,
      title,
      role: 'button',
      tabindex: '0',
    },
    [symbol, el('span', { class: 'nav-entry-label' }, [label])],
  );
}

/**
 * The agents entry in the sidebar's list of places. Shows three types of indicators:
 * - Purple unread badge: number of unread assistant messages
 * - Amber waiting badge: number of agents waiting for approval
 * - Red error dot: agents with failed last execution
 */
function agentsEntry(isActive: boolean, unreadCount: number, waitingCount: number, errorsCount: number): HTMLElement {
  const unreadTooltip = unreadCount === 1 ? '1 unread message' : `${unreadCount} unread messages`;
  const waitingTooltip =
    waitingCount === 1 ? '1 agent waiting for approval' : `${waitingCount} agents waiting for approval`;
  const count = (n: number): string => (n > 99 ? '99+' : String(n));
  // One badge only: waiting approvals need action, so they win; the tooltip
  // carries both.
  const badge =
    waitingCount > 0
      ? el('span', { class: 'waiting-badge', title: waitingTooltip }, [count(waitingCount)])
      : unreadCount > 0
        ? el('span', { class: 'unread-badge', title: unreadTooltip }, [count(unreadCount)])
        : null;
  const errorTooltip = errorsCount === 1 ? '1 agent failed' : `${errorsCount} agents failed`;
  const errorIndicator = errorsCount > 0 ? el('span', { class: 'error-indicator', title: errorTooltip }) : null;
  const title = ['Agents', waitingCount > 0 ? waitingTooltip : '', unreadCount > 0 ? unreadTooltip : '']
    .filter(Boolean)
    .join(' · ');
  return navEntry(
    'agents',
    'Agents',
    ROBOT_ICON,
    isActive,
    title,
    [errorIndicator, badge].filter((e): e is HTMLElement => !!e),
  );
}

/** The agents entry with the command center's unread, waiting and error counts. */
function agentsEntryWithCounts(isAgentsView: boolean, commandCenterData: JobsOverviewResponse | null): HTMLElement {
  return agentsEntry(
    isAgentsView,
    commandCenterData?.total_unread ?? 0,
    commandCenterData?.jobs_waiting ?? 0,
    commandCenterData?.jobs_with_errors ?? 0,
  );
}

/** The places above the chats: planner, agents, sports, language; none when none show. */
function navEntries(): HTMLElement[] {
  const { user, isPlannerView, isSportsView, isLanguageView, commandCenterData, ...state } = useStore.getState();
  const isAgentsView = state.isAgentsView || !!state.currentConversation?.is_agent;
  // Before sign-in finishes, the row the chat list kept on the device implies
  // (else it appears later above the list and pushes the chats down)
  const cachedNav = user ? null : cachedNavShown();
  const showPlanner = cachedNav ? cachedNav.planner : shouldShowPlanner(user);
  // Agents, sports and language: every signed-in user
  const showAgents = !!user || !!cachedNav;
  const showSports = showAgents;
  const showLanguage = showAgents;
  return [
    showPlanner && navEntry('planner', 'Planner', PLANNER_ICON, isPlannerView, 'Planner'),
    showAgents && agentsEntryWithCounts(isAgentsView, commandCenterData),
    showSports && navEntry('sports', 'Sports', SPORTS_ICON, isSportsView, 'Sports'),
    showLanguage && navEntry('language', 'Language', LANGUAGE_ICON, isLanguageView, 'Language'),
  ].filter((entry): entry is HTMLElement => !!entry);
}

/** The places as the list's first row: they scroll away with the chats. */
export function placesNav(): HTMLElement[] {
  const entries = navEntries();
  if (!entries.length) return [];
  const inert = useStore.getState().isSelecting ? { inert: '' } : {};
  return [el('nav', { id: 'sidebar-nav', class: 'sidebar-nav', 'aria-label': 'Places', ...inert }, entries)];
}

/**
 * Set active conversation in sidebar
 */
export function setActiveConversation(convId: string | null): void {
  // Remove active from all conversations
  document
    .querySelectorAll<HTMLDivElement>('.conversation-item-wrapper.active')
    .forEach((el) => el.classList.remove('active'));

  clearActiveNavEntry();

  // Add active to current conversation
  if (convId) {
    const wrapper = document.querySelector<HTMLDivElement>(`.conversation-item-wrapper[data-conv-id="${convId}"]`);
    wrapper?.classList.add('active');
    // An agent's chat belongs to Agents
    const { currentConversation, conversations } = useStore.getState();
    const open = currentConversation?.id === convId ? currentConversation : conversations.find((c) => c.id === convId);
    if (open?.is_agent) setAgentsActive(true);
  }
}

function clearActiveNavEntry(): void {
  document.querySelectorAll('.nav-entry.active').forEach((entry) => entry.classList.remove('active'));
}

/** Mark one place as the open one; marking it clears the other marks. */
function setNavEntryActive(name: 'planner' | 'agents' | 'sports' | 'language', active: boolean): void {
  const entry = document.querySelector<HTMLElement>(`.${name}-entry`);
  if (!entry) return;
  if (active) {
    document.querySelectorAll('.conversation-item-wrapper.active').forEach((row) => row.classList.remove('active'));
    clearActiveNavEntry();
  }
  entry.classList.toggle('active', active);
}

export const setPlannerActive = (active: boolean): void => setNavEntryActive('planner', active);
export const setAgentsActive = (active: boolean): void => setNavEntryActive('agents', active);
export const setSportsActive = (active: boolean): void => setNavEntryActive('sports', active);
export const setLanguageActive = (active: boolean): void => setNavEntryActive('language', active);
