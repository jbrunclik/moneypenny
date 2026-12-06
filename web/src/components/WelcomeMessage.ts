/**
 * Welcome message shown in an empty conversation. Shared by the initial
 * app shell (core/startup/app-shell.ts) and the views that empty the message
 * list (renderMessages, leaving a feature page) so they can't drift apart.
 *
 * In a project chat it also names the project and, once the project loads,
 * what the chat starts out knowing (its memories, documents, instructions).
 */
import { useStore } from '../state/store';
import { projects } from '../api/projects';
import { createElement } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { createProjectGlyph, membersText } from './project-glyph';
import type { Project, ProjectDetail } from '../types/api';

const log = createLogger('WelcomeMessage');

/** Personal greeting (plain text); nameless until the user is known (the pre-auth shell). */
function greeting(): string {
  const firstName = useStore.getState().user?.name.trim().split(/\s+/)[0];
  return firstName ? `What’s on your mind, ${firstName}?` : 'What’s on your mind?';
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
  welcome.append(
    ...[
      stats && createElement('p', { class: 'welcome-project-stats' }, [stats]),
      firstLine && createElement('p', { class: 'welcome-project-instructions' }, [firstLine]),
    ].filter((node): node is HTMLParagraphElement => Boolean(node))
  );
}

function projectWelcome(project: Project): HTMLDivElement {
  const welcome = createElement('div', { class: 'welcome-message welcome-message--project' }, [
    createProjectGlyph('sm'),
    createElement('a', { class: 'welcome-project-name', href: `#/projects/${project.id}` }, [project.name]),
    project.shared &&
      createElement('p', { class: 'welcome-project-members' }, [
        membersText(project, useStore.getState().user?.id),
      ]),
    createElement('h2', {}, [greeting()]),
  ]);
  projects
    .get(project.id)
    .then((detail) => fillProjectKnowledge(welcome, detail))
    .catch((error: unknown) => log.warn('Project for the welcome failed to load', { error, projectId: project.id }));
  return welcome;
}

/** The welcome element: the app shell's, and a message list being emptied. */
export function createWelcomeMessage(): HTMLDivElement {
  const project = currentProject();
  if (project) return projectWelcome(project);
  const welcome = document.createElement('div');
  welcome.className = 'welcome-message';
  const heading = document.createElement('h2');
  heading.textContent = greeting();
  welcome.appendChild(heading);
  return welcome;
}
