/**
 * The Sports and Language pages: one row per program (its icon, name and last
 * session), Continue or Start, and a More menu. The title and New program are
 * in the top bar (core/program-header.ts).
 */
import type { ProgramNamespace } from '../api/programs';
import type { LanguageProgram, SportsProgram } from '../types/api';
import { createElement } from '../utils/dom';
import { DELETE_ICON, LANGUAGE_ICON, MORE_ICON, PLUS_ICON, SPORTS_ICON, createIconButton, createIconElement, type IconHtml } from '../utils/icons';
import { formatDayTime } from '../utils/relative-time';
import { showActionSheet } from './ActionSheet';
import { createEmptyState } from './EmptyState';
import { showConfirm } from './Modal';
import { createPage } from './PageParts';

export type Program = SportsProgram | LanguageProgram;

interface ProgramsPageHandlers {
  onCreate: () => void;
  onDelete: (id: string) => void;
  onOpen: (id: string) => void;
}

const EMPTY: Record<ProgramNamespace, { icon: IconHtml; title: string; hint: string }> = {
  sports: {
    icon: SPORTS_ICON,
    title: 'No training programs yet',
    hint: 'Create a program to start training with your coach.',
  },
  language: {
    icon: LANGUAGE_ICON,
    title: 'No language programs yet',
    hint: 'Create a program to start practising with your tutor.',
  },
};

/** "Last session · Yesterday, 18:40 · 12 sessions" (phones show the day only). */
function lastSession({ last_session_at: at, session_count: count }: Program): HTMLElement {
  if (!at || count === 0) return createElement('span', { class: 'program-detail' }, ['No sessions yet']);
  const { day, time } = formatDayTime(at);
  return createElement('span', { class: 'program-detail' }, [
    `Last session · ${day}`,
    createElement('span', { class: 'program-detail-more' }, [`, ${time} · ${count} ${count === 1 ? 'session' : 'sessions'}`]),
  ]);
}

async function confirmDelete(program: Program, onDelete: (id: string) => void): Promise<void> {
  const confirmed = await showConfirm({
    title: 'Delete program?',
    subject: program.name,
    message: ', its chat and everything saved about it will be deleted. This can’t be undone.',
    confirmLabel: 'Delete program',
    danger: true,
  });
  if (confirmed) onDelete(program.id);
}

function programRow(program: Program, primary: boolean, { onOpen, onDelete }: ProgramsPageHandlers): HTMLElement {
  const identity = createElement('button', { type: 'button', class: 'program-open' }, [
    createElement('span', { class: 'program-glyph', 'aria-hidden': 'true' }, [program.emoji]),
    createElement('span', { class: 'program-text' }, [createElement('span', { class: 'program-name' }, [program.name]), lastSession(program)]),
  ]);
  const action = program.has_conversation ? 'Continue' : 'Start';
  const start = createElement(
    'button',
    { type: 'button', class: `btn btn-sm program-start ${primary ? 'btn-primary' : 'btn-secondary'}`, 'aria-label': `${action} ${program.name}` },
    [action]
  );
  for (const button of [identity, start]) button.addEventListener('click', () => onOpen(program.id));

  const more = createIconButton(
    { type: 'button', class: 'btn-icon program-more', 'aria-label': `More actions for ${program.name}`, 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => {
    showActionSheet(
      program.name,
      [{ label: 'Delete program', icon: DELETE_ICON, danger: true, onSelect: () => void confirmDelete(program, onDelete) }],
      { anchor: more }
    );
  });
  return createElement('li', { class: 'page-row program-row', 'data-program-id': program.id }, [identity, start, more]);
}

/** The program practised last: the one its Continue button stands out for. None before any session. */
function latest(programs: Program[]): Program | undefined {
  return programs.reduce<Program | undefined>(
    (best, program) => ((program.last_session_at ?? '') > (best?.last_session_at ?? '') ? program : best),
    undefined
  );
}

export function createNewProgramButton(onCreate: () => void, className: string): HTMLButtonElement {
  const button = createElement('button', { type: 'button', class: className, 'aria-label': 'New program' }, [
    createIconElement('chat-header-link-icon', PLUS_ICON),
    createElement('span', {}, ['New program']),
  ]);
  button.addEventListener('click', onCreate);
  return button;
}

export function createProgramsPage(namespace: ProgramNamespace, programs: Program[], handlers: ProgramsPageHandlers): HTMLElement {
  if (programs.length === 0) {
    const cta = createNewProgramButton(handlers.onCreate, 'btn btn-primary btn-sm');
    return createPage('programs-page', [createEmptyState({ ...EMPTY[namespace], cta })]);
  }
  const primary = latest(programs);
  return createPage('programs-page', [
    createElement(
      'ul',
      { class: 'page-list' },
      programs.map((program) => programRow(program, program === primary, handlers))
    ),
  ]);
}
