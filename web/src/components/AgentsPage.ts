/**
 * The Agents page: what waits for the user's yes, then every job - standing
 * jobs (agents) and items set in chats - and what the week's runs came to.
 * The server orders the jobs (needs attention first, then soonest); the ones
 * the user paused go last. Styles: components/agents.css.
 */
import type { Job, JobsOverviewResponse, RunProposal } from '../types/api';
import { createElement } from '../utils/dom';
import { CLOCK_ICON, ROBOT_ICON, WARNING_ICON, createIconElement } from '../utils/icons';
import { formatDayTime, zoneCity } from '../utils/relative-time';
import { createEmptyState } from './EmptyState';
import { createJobRow, focusFailedRun, type JobRowHandlers } from './JobRow';
import { createNewAgentButton } from './NewAgentButton';
import { createErrorLine, createPage, sectionHead } from './PageParts';
import { renderProposalCard } from './messages/proposal-card';

export interface AgentsPageHandlers extends JobRowHandlers {
  onNewAgent: () => void;
  onRetryLoad: () => void;
}

interface AgentsPageOptions {
  /** Jobs whose runs are unfolded */
  openRuns?: ReadonlySet<string>;
  /** The list on screen could not be refreshed */
  stale?: boolean;
}

/** A run waiting on its card: which agent asks and when, then the card itself
 *  (answered like any proposal card; docs/features/proposals.md). */
function request(approval: RunProposal): HTMLElement {
  const { day, time } = formatDayTime(approval.created_at);
  return createElement('article', { class: 'agents-request' }, [
    createElement('div', { class: 'agents-request-source' }, [
      createElement('strong', {}, [approval.job_name]),
      createElement('time', { datetime: approval.created_at }, [`${day}, ${time}`]),
    ]),
    renderProposalCard(approval),
  ]);
}

function jobsSection(jobs: Job[], handlers: AgentsPageHandlers, openRuns: ReadonlySet<string>): HTMLElement {
  const pausedByUser = (job: Job): boolean => job.status === 'paused' && job.paused_reason !== 'failures';
  const ordered = [...jobs.filter((job) => !pausedByUser(job)), ...jobs.filter(pausedByUser)];
  const zone = zoneCity(Intl.DateTimeFormat().resolvedOptions().timeZone);
  return createElement('section', { class: 'agents-jobs' }, [
    sectionHead('Jobs', createElement('span', { class: 'agents-zone' }, [createIconElement('agents-zone-icon', CLOCK_ICON), `${zone} time`])),
    createElement(
      'ul',
      { class: 'page-list' },
      ordered.map((job) => createJobRow(job, handlers, openRuns.has(job.id)))
    ),
  ]);
}

/** The week in one line; the failed count leads to the newest failed run it can show. */
function weekLine(stats: JobsOverviewResponse['stats'], page: () => HTMLElement): HTMLElement | null {
  if (stats.total_runs <= 0) return null;
  const failed = createElement('button', { type: 'button', class: 'agents-week-failed' }, [
    createIconElement('agents-week-icon', WARNING_ICON),
    `${stats.total_failed} failed`,
  ]);
  failed.addEventListener('click', () => focusFailedRun(page()));
  return createElement('div', { class: 'agents-week' }, [
    createElement('span', {}, [`Last ${stats.days} days`]),
    createElement('span', {}, [`${stats.total_runs} run${stats.total_runs === 1 ? '' : 's'}`]),
    stats.total_failed > 0 && createElement('span', {}, [failed]),
    createElement('span', { title: 'What the jobs’ own runs cost' }, [stats.total_cost_display]),
  ]);
}

export function createAgentsPage(
  data: JobsOverviewResponse,
  handlers: AgentsPageHandlers,
  { openRuns = new Set(), stale = false }: AgentsPageOptions = {}
): HTMLElement {
  const approvals = data.pending_approvals;
  const page: HTMLElement = createPage('agents-page', [
    stale && createErrorLine('Couldn’t refresh the jobs', 'This is the list from before.', handlers.onRetryLoad),
    approvals.length > 0 &&
      createElement('section', { class: 'agents-needs' }, [sectionHead('Needs you', ''), ...approvals.map(request)]),
    data.jobs.length > 0
      ? jobsSection(data.jobs, handlers, openRuns)
      : createEmptyState({
          icon: ROBOT_ICON,
          title: 'Nothing scheduled yet',
          hint: 'Agents, reminders and checks you set up show here.',
          cta: createNewAgentButton(handlers.onNewAgent, 'btn btn-primary btn-sm'),
          className: 'agents-empty',
        }),
    weekLine(data.stats, () => page),
  ]);
  return page;
}
