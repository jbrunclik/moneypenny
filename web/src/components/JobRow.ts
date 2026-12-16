/**
 * One job on the Agents page: what it is and when it runs, its last runs
 * folded under it, and Run now (or Resume) with the rest in a More menu.
 */
import type { Job, JobRun } from '../types/api';
import { createElement } from '../utils/dom';
import {
  CHAT_ICON,
  CHECK_ICON,
  CLOCK_ICON,
  DELETE_ICON,
  EDIT_ICON,
  LANGUAGE_ICON,
  MORE_ICON,
  PAUSE_ICON,
  ROBOT_ICON,
  SETTINGS_ICON,
  SPORTS_ICON,
  WARNING_ICON,
  createIconButton,
  createIconElement,
  type IconHtml,
} from '../utils/icons';
import { formatDayTime, formatMoment } from '../utils/relative-time';
import { showActionSheet, type SheetAction } from './ActionSheet';
import { createDisclosure } from './Disclosure';
import { SCHEDULE_KIND_ICONS } from './messages/delivery-label';

/** What a job's row asks of its controller (core/agents.ts) */
export interface JobRowHandlers {
  onOpenChat: (job: Job) => void;
  onRun: (job: Job) => void;
  onPause: (job: Job) => void;
  onResume: (job: Job) => void;
  onCancel: (job: Job) => void;
  onEdit: (job: Job) => void;
  /** A built-in job's schedule is set there */
  onSettings: () => void;
  /** A chat's watcher or recurring check becomes a full agent (the editor, prefilled) */
  onMakeAgent: (job: Job) => void;
}

const AREA_ICONS: Record<string, IconHtml> = { agents: ROBOT_ICON, sports: SPORTS_ICON, language: LANGUAGE_ICON };

const FAILED_RUN_CLASS = 'job-run--failed';

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const repeats = (job: Job): boolean => job.kind === 'watcher' || job.kind === 'recurring';

/** Its state when that is not simply "active", and whether it is trouble. */
function jobState(job: Job): { text: string; tone: 'error' | 'warning' | 'neutral' } | null {
  if (job.has_pending_approval) return { text: 'Waiting for you', tone: 'warning' };
  if (job.status !== 'paused') return null;
  return job.paused_reason === 'failures' ? { text: 'Paused after failing', tone: 'error' } : { text: 'Paused', tone: 'neutral' };
}

function scheduleLine(job: Job): string {
  const when = repeats(job) ? job.when.replaceAll('`', '') : 'once';
  const parts = [capitalized(when)];
  if (job.system_type !== null) parts.push('Built-in');
  if (job.area === 'chat') parts.push(`in “${job.conversation_title}”`);
  return parts.join(' · ');
}

const RUN_RESULT: Record<string, { text: string; icon: IconHtml }> = {
  completed: { text: 'Completed', icon: CHECK_ICON },
  failed: { text: 'Failed', icon: WARNING_ICON },
  running: { text: 'Running…', icon: CLOCK_ICON },
  waiting_approval: { text: 'Waiting for you', icon: CLOCK_ICON },
};

function runEntry(run: JobRun, onRetry: (() => void) | null): HTMLElement {
  const failed = run.status === 'failed';
  const { day, time } = formatDayTime(run.started_at);
  const result = RUN_RESULT[run.status] ?? { text: run.status, icon: CLOCK_ICON };
  const retry = !!onRetry && createElement('button', { type: 'button', class: 'btn btn-link btn-sm job-run-retry' }, ['Retry']);
  if (onRetry && retry) retry.addEventListener('click', onRetry);
  return createElement('li', { class: `job-run${failed ? ` ${FAILED_RUN_CLASS}` : ''}`, ...(failed ? { tabindex: '-1' } : {}) }, [
    createElement('time', { class: 'job-run-time', datetime: run.started_at }, [`${day}, ${time}`]),
    createElement('span', { class: 'job-run-result' }, [createIconElement('job-run-icon', result.icon), result.text]),
    createElement('span', { class: 'job-run-cost' }, [run.cost_display ?? '—']),
    failed &&
      createElement('div', { class: 'job-run-reason' }, [
        createElement('span', {}, [run.error || 'The run couldn’t finish.']),
        retry,
      ]),
  ]);
}

/** The job's newest runs. Only the last one, failed, is worth trying again. */
function recentRuns(job: Job, handlers: JobRowHandlers, open: boolean): HTMLElement | null {
  if (!job.standing) return null;
  const canRun = job.status === 'active' && !job.has_pending_approval;
  const failed = job.recent_runs.filter((run) => run.status === 'failed').length;
  const runs = job.recent_runs.map((run, index) => runEntry(run, index === 0 && canRun ? () => handlers.onRun(job) : null));
  return createDisclosure(
    [
      'Recent runs',
      createElement('span', { class: 'visually-hidden' }, [` of ${job.title}`]),
      failed > 0 && createElement('span', { class: 'job-runs-failed' }, [`${failed} failed`]),
    ],
    [
      runs.length > 0
        ? createElement('ol', { class: 'job-run-log', 'aria-label': 'Recent runs' }, runs)
        : createElement('p', { class: 'job-runs-none' }, ['No runs yet.']),
    ],
    { className: 'job-runs', open }
  );
}

function menuActions(job: Job, handlers: JobRowHandlers): SheetAction[] {
  const actions: SheetAction[] = [{ label: 'Open chat', icon: CHAT_ICON, onSelect: () => handlers.onOpenChat(job) }];
  if (job.editable) actions.push({ label: 'Edit agent', icon: EDIT_ICON, onSelect: () => handlers.onEdit(job) });
  if (job.system_type !== null) actions.push({ label: 'Change in Settings', icon: SETTINGS_ICON, onSelect: handlers.onSettings });
  if (!job.standing && repeats(job)) {
    actions.push({ label: 'Make it an agent', icon: ROBOT_ICON, onSelect: () => handlers.onMakeAgent(job) });
  }
  if (repeats(job) && job.status === 'active') {
    actions.push({ label: 'Pause schedule', icon: PAUSE_ICON, startsGroup: true, onSelect: () => handlers.onPause(job) });
  }
  // An agent's own job is deleted with the agent (its editor); anything else
  // set in a chat - an agent's chat included - can be cancelled here
  if (!job.editable && job.system_type === null) {
    actions.push({ label: 'Cancel', icon: DELETE_ICON, danger: true, startsGroup: true, onSelect: () => handlers.onCancel(job) });
  }
  return actions;
}

/** The one button a row shows: what would make the job run. */
function mainAction(job: Job, handlers: JobRowHandlers): HTMLButtonElement | null {
  const make = (className: string, label: string, onClick: () => void): HTMLButtonElement => {
    const button = createElement('button', { type: 'button', class: `btn btn-secondary btn-sm ${className}`, 'aria-label': `${label}: ${job.title}` }, [label]);
    button.addEventListener('click', onClick);
    return button;
  };
  if (job.status === 'running') {
    const running = make('job-run-now', 'Running…', () => {});
    running.disabled = true;
    return running;
  }
  if (job.status === 'paused') return repeats(job) ? make('job-resume', 'Resume', () => handlers.onResume(job)) : null;
  return job.standing && !job.has_pending_approval ? make('job-run-now', 'Run now', () => handlers.onRun(job)) : null;
}

export function createJobRow(job: Job, handlers: JobRowHandlers, openRuns: boolean): HTMLElement {
  const state = jobState(job);
  const open = createElement('button', { type: 'button', class: 'job-open', 'aria-label': `Open the chat of ${job.title}` }, [
    createElement('span', { class: 'job-name' }, [
      capitalized(job.title),
      job.unread_count > 0 && createElement('span', { class: 'job-unread', title: 'New messages' }, [job.unread_count > 99 ? '99+' : String(job.unread_count)]),
    ]),
    createElement('span', { class: 'job-schedule' }, [
      !!state && createElement('span', { class: `job-state job-state--${state.tone}` }, [state.text]),
      scheduleLine(job),
    ]),
  ]);
  open.addEventListener('click', () => handlers.onOpenChat(job));

  const more = createIconButton(
    { type: 'button', class: 'btn-icon job-more', title: 'More', 'aria-label': `More actions for ${job.title}`, 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => showActionSheet(job.title, menuActions(job, handlers), { anchor: more }));

  return createElement('li', { class: 'page-row job-row', 'data-job-id': job.id }, [
    createIconElement('job-icon', AREA_ICONS[job.area] ?? SCHEDULE_KIND_ICONS[job.kind]),
    open,
    createElement('div', { class: 'job-next' }, [
      !!job.next_run_at && createElement('span', { class: 'job-next-label' }, [job.status === 'paused' ? 'If resumed' : 'Next run']),
      !!job.next_run_at && createElement('time', { datetime: job.next_run_at }, [formatMoment(job.next_run_at)]),
    ]),
    createElement('div', { class: 'job-actions' }, [mainAction(job, handlers), more]),
    recentRuns(job, handlers, openRuns),
  ]);
}

/** Unfold the newest failed run the page shows and go to it. */
export function focusFailedRun(page: HTMLElement): void {
  const failed = [...page.querySelectorAll<HTMLElement>(`.${FAILED_RUN_CLASS}`)];
  const started = (run: HTMLElement): string => run.querySelector('time')?.dateTime ?? '';
  const newest = failed.sort((a, b) => started(b).localeCompare(started(a)))[0];
  if (!newest) return;
  newest.closest('details')?.setAttribute('open', '');
  newest.focus({ preventScroll: true });
  newest.scrollIntoView({ block: 'nearest' });
}
