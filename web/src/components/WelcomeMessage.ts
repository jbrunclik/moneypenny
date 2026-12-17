/**
 * Welcome shown in an empty conversation: the day (with what the calendar
 * says about it), a greeting, and the last chat to go back to. Shared by the
 * initial app shell (core/startup/app-shell.ts) and the views that empty the
 * message list (renderMessages, leaving a feature page) so they can't drift
 * apart. initWelcome keeps the one on screen current as data arrives.
 *
 * In a project chat it also names the project and, once the project loads,
 * what the chat starts out knowing (its memories, documents, instructions).
 */
import { useStore } from '../state/store';
import { planner } from '../api/planner';
import { projects } from '../api/projects';
import { PLANNER_DASHBOARD_CACHE_MS } from '../config';
import { isTempConversation } from '../utils/conversation-id';
import { shownTitle } from '../utils/conversation-title';
import { createElement } from '../utils/dom';
import { AI_AVATAR, CHAT_ICON, CHEVRON_RIGHT_ICON, createIconElement } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { agendaNote, clockTime } from '../utils/planner-summary';
import { createProjectGlyph, membersText } from './project-glyph';
import type { Conversation, Project, ProjectDetail } from '../types/api';

const log = createLogger('WelcomeMessage');

const MORNING_FROM_HOUR = 5;
const AFTERNOON_FROM_HOUR = 12;
const EVENING_FROM_HOUR = 18;

/** Incognito is on for what is written next: the welcome then says nothing personal. */
function isIncognito(): boolean {
  const { currentConversation, pendingAnonymousMode, getAnonymousMode } = useStore.getState();
  return currentConversation ? getAnonymousMode(currentConversation.id) : pendingAnonymousMode;
}

/** Personal greeting (plain text); nameless in incognito, and until the user is known (the pre-auth shell). */
function greeting(now = new Date()): string {
  const hour = now.getHours();
  const part =
    hour < MORNING_FROM_HOUR || hour >= EVENING_FROM_HOUR ? 'evening' : hour < AFTERNOON_FROM_HOUR ? 'morning' : 'afternoon';
  const firstName = isIncognito() ? null : useStore.getState().user?.name.trim().split(/\s+/)[0];
  return firstName ? `Good ${part}, ${firstName}.` : `Good ${part}.`;
}

/** Whether the planner has anything to say: a calendar or a task list is connected. */
function hasPlanner(): boolean {
  const { user } = useStore.getState();
  return Boolean(user && (user.todoist_connected || user.calendar_connected));
}

/** "Wednesday, 16 December", with the event now or next; a way into the planner when there is one. */
function dateLine(now = new Date()): HTMLElement {
  const weekday = now.toLocaleDateString('en-GB', { weekday: 'long' });
  const day = `${weekday}, ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
  if (isIncognito() || !hasPlanner()) return createElement('p', { class: 'welcome-date' }, [day]);
  const note = agendaNote(useStore.getState().plannerDashboard, now);
  const agenda =
    note &&
    createElement('span', { class: 'welcome-agenda' }, [
      note.kind === 'now' ? `Now: ${note.title} until ${clockTime(note.until)}` : `Next at ${clockTime(note.at)}`,
    ]);
  return createElement('a', { class: 'welcome-date', href: '#/planner', title: 'Open Planner' }, [
    createElement('span', { class: 'welcome-date-text' }, [createElement('span', {}, [day]), agenda]),
    createIconElement('welcome-chevron', CHEVRON_RIGHT_ICON),
  ]);
}

/** The chat to go back to: the newest one the user had, agents aside. */
function lastChat(): Conversation | undefined {
  return useStore
    .getState()
    .conversations.filter((c) => !isTempConversation(c.id) && !c.is_agent && !c.is_whats_new && !c.archived)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
}

function continueLink(): HTMLElement | null {
  const chat = lastChat();
  if (!chat) return null;
  return createElement('a', { class: 'welcome-continue', href: `#/conversations/${chat.id}` }, [
    createIconElement('welcome-continue-icon', CHAT_ICON),
    createElement('span', { class: 'welcome-continue-text' }, [
      createElement('span', { class: 'welcome-continue-label' }, ['Continue · ']),
      shownTitle(chat.title),
    ]),
  ]);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "14 memories · 3 documents"; zero parts are left out ('' when both are zero). */
export function formatProjectStats(memories: number, documents: number): string {
  const parts = [
    memories > 0 && plural(memories, 'memory', 'memories'),
    documents > 0 && plural(documents, 'document', 'documents'),
  ].filter(Boolean);
  return parts.join(' · ');
}

/** The project of the chat on screen, when it is in one the store knows. */
function currentProject(): Project | undefined {
  const state = useStore.getState();
  const projectId = state.currentConversation?.project_id;
  return projectId ? state.projects.find((p) => p.id === projectId) : undefined;
}

/** Add what the project knows; nothing when the welcome has left the page meanwhile. */
function fillProjectKnowledge(welcome: HTMLElement, detail: ProjectDetail): void {
  if (!welcome.isConnected) return;
  const stats = formatProjectStats(detail.memories.length, detail.documents.length);
  const firstLine = detail.instructions.split('\n').find((line) => line.trim())?.trim();
  welcome.querySelector('.welcome-head')?.append(
    ...[
      stats && createElement('p', { class: 'welcome-project-stats' }, [stats]),
      firstLine && createElement('p', { class: 'welcome-project-instructions' }, [firstLine]),
    ].filter((node): node is HTMLParagraphElement => Boolean(node))
  );
}

function projectWelcome(project: Project): HTMLDivElement {
  const welcome = createElement('div', { class: 'welcome-message welcome-message--project' }, [
    createElement('div', { class: 'welcome-head' }, [
      createProjectGlyph(),
      createElement('a', { class: 'welcome-project-name', href: `#/projects/${project.id}` }, [project.name]),
      project.shared &&
        createElement('p', { class: 'welcome-project-members' }, [
          membersText(project, useStore.getState().user?.id),
        ]),
      createElement('h2', {}, [greeting()]),
    ]),
  ]);
  projects
    .get(project.id)
    .then((detail) => fillProjectKnowledge(welcome, detail))
    .catch((error: unknown) => log.warn('Project for the welcome failed to load', { error, projectId: project.id }));
  return welcome;
}

// UI-local (F2): one planner request at a time
let agendaLoading = false;

/** Bring the planner's data up to date for the date line; the server caches it. */
function loadAgenda(): void {
  const { plannerDashboard, plannerDashboardLastFetch } = useStore.getState();
  const age = Date.now() - (plannerDashboardLastFetch ?? 0);
  if (agendaLoading || !hasPlanner() || (plannerDashboard && age < PLANNER_DASHBOARD_CACHE_MS)) return;
  agendaLoading = true;
  planner
    .getDashboard()
    .then((dashboard) => useStore.getState().setPlannerDashboard(dashboard))
    .catch((error: unknown) => log.warn('Planner for the welcome failed to load', { error }))
    .finally(() => {
      agendaLoading = false;
    });
}

/** The welcome element: the app shell's, and a message list being emptied. */
export function createWelcomeMessage(): HTMLDivElement {
  const project = currentProject();
  if (project) return projectWelcome(project);
  loadAgenda();
  return createElement('div', { class: 'welcome-message' }, [
    createElement('div', { class: 'welcome-head' }, [
      createIconElement('welcome-face', AI_AVATAR),
      dateLine(),
      createElement('h2', {}, [greeting()]),
    ]),
    isIncognito() ? null : continueLink(),
  ]);
}

/** Redraw the plain welcome on screen; a project's own loads once and stays. */
function refreshWelcome(): void {
  const welcome = document.querySelector('.welcome-message:not(.welcome-message--project)');
  welcome?.replaceWith(createWelcomeMessage());
}

/** Keep the welcome current: the user, their last chat, the calendar, the time of day. */
export function initWelcome(): void {
  useStore.subscribe(
    (state) =>
      [
        state.user, state.conversations, state.plannerDashboard,
        state.pendingAnonymousMode, state.anonymousModeByConversation,
      ] as const,
    refreshWelcome,
    { equalityFn: (a, b) => a.every((value, i) => value === b[i]) }
  );
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshWelcome();
  });
}
