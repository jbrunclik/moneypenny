/**
 * The Agents page: what waits for the user's yes, one row per job - items set
 * from chats and standing jobs (agents) - with its schedule, next run and
 * recent runs, and the week in a line.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentsPage, type AgentsPageHandlers } from '@/components/AgentsPage';
import type { Job, JobRun, JobsOverviewResponse, RunProposal } from '@/types/api';

function job(extra: Partial<Job> = {}): Job {
  return {
    id: 'j1',
    kind: 'recurring',
    standing: true,
    area: 'agents',
    title: 'Coach',
    conversation_id: 'c1',
    conversation_title: 'Agent: Coach',
    when: 'every day at 20:00',
    ends: 'until cancelled',
    status: 'active',
    paused_reason: null,
    next_run_at: '2026-11-09T19:00:00.000000+00:00',
    system_type: null,
    editable: true,
    unread_count: 0,
    has_pending_approval: false,
    cost_7d_display: '0.12 Kč',
    runs_7d: 5,
    recent_runs: [],
    ...extra,
  };
}

function run(extra: Partial<JobRun> = {}): JobRun {
  return { status: 'completed', trigger_type: 'scheduled', started_at: '2026-11-08T19:00:00.000000+00:00', error: null, cost_display: '0.12 Kč', ...extra };
}

function payload(extra: Partial<JobsOverviewResponse> = {}): JobsOverviewResponse {
  return {
    jobs: [],
    pending_approvals: [],
    stats: { days: 7, total_runs: 0, total_completed: 0, total_failed: 0, total_cost_display: '' },
    total_unread: 0,
    jobs_waiting: 0,
    jobs_with_errors: 0,
    ...extra,
  };
}

type Handlers = { [K in keyof AgentsPageHandlers]: ReturnType<typeof vi.fn> };

function handlers(): Handlers {
  return {
    onOpenChat: vi.fn(),
    onRun: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onCancel: vi.fn(),
    onEdit: vi.fn(),
    onSettings: vi.fn(),
    onMakeAgent: vi.fn(),
    onNewAgent: vi.fn(),
    onRetryLoad: vi.fn(),
  };
}

const text = (el: ParentNode | undefined, selector: string) => el?.querySelector(selector)?.textContent?.trim();

/** The page on screen, its rows, and what a row's More menu offers. */
function show(data: Partial<JobsOverviewResponse>, options = {}) {
  const h = handlers();
  const page = createAgentsPage(payload(data), h as unknown as AgentsPageHandlers, options);
  document.body.replaceChildren(page);
  const rows = [...page.querySelectorAll<HTMLElement>('.job-row')];
  const menu = (row = 0): HTMLElement[] => {
    rows[row]?.querySelector<HTMLElement>('.job-more')?.click();
    return [...document.querySelectorAll<HTMLElement>('.action-sheet-item')];
  };
  const choose = (label: string, row = 0) =>
    menu(row)
      .find((item) => item.textContent?.trim() === label)
      ?.click();
  return { h, page, rows, menu, choose };
}

const labels = (items: HTMLElement[]) => items.map((item) => item.textContent?.trim());

beforeEach(() => {
  document.body.replaceChildren();
});

describe('a job', () => {
  it('says when it runs and when next; a chat item also where it lives', () => {
    const { rows } = show({
      jobs: [job(), job({ id: 'j2', standing: false, area: 'chat', kind: 'watcher', when: 'checks daily', title: "the school's job board", conversation_title: 'School', editable: false })],
    });
    expect(text(rows[0], '.job-name')).toBe('Coach');
    expect(text(rows[0], '.job-schedule')).toBe('Every day at 20:00');
    expect(text(rows[0], '.job-next')).toMatch(/^Next runMon 9 Nov, \d{2}:00$/);
    expect(text(rows[1], '.job-schedule')).toBe('Checks daily · in “School”');
  });

  it('opens its chat by its name', () => {
    const { h, rows } = show({ jobs: [job()] });
    rows[0]?.querySelector<HTMLElement>('.job-open')?.click();
    expect(h.onOpenChat).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'c1' }));
  });

  it('keeps the server order, but what the user paused goes last', () => {
    const { rows } = show({
      jobs: [
        job({ id: 'broken', status: 'paused', paused_reason: 'failures' }),
        job({ id: 'mine', status: 'paused', paused_reason: 'disabled' }),
        job({ id: 'ok' }),
        job({ id: 'waiting', has_pending_approval: true }),
      ],
    });
    expect(rows.map((r) => r.dataset.jobId)).toEqual(['broken', 'ok', 'waiting', 'mine']);
    expect(rows.map((r) => text(r, '.job-state'))).toEqual(['Paused after failing', undefined, 'Waiting for you', 'Paused']);
    expect(text(rows[3], '.job-next-label')).toBe('If resumed');
  });

  it('runs, or resumes when paused; one waiting or running does neither', () => {
    const { h, rows } = show({
      jobs: [job({ id: 'a' }), job({ id: 'w', has_pending_approval: true }), job({ id: 'r', status: 'running' }), job({ id: 'p', status: 'paused', paused_reason: 'disabled' })],
    });
    const button = (i: number) => rows[i]?.querySelector<HTMLButtonElement>('.job-actions .btn');
    button(0)?.click();
    expect(h.onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(button(1)).toBeNull();
    expect([button(2)?.textContent, button(2)?.disabled]).toEqual(['Running…', true]);
    button(3)?.click();
    expect(h.onResume).toHaveBeenCalledWith(expect.objectContaining({ id: 'p' }));
  });

  it('an agent is edited and paused in its menu, never cancelled there', () => {
    const { h, menu, choose } = show({ jobs: [job()] });
    expect(labels(menu())).toEqual(['Open chat', 'Edit agent', 'Pause schedule']);
    choose('Edit agent');
    choose('Pause schedule');
    expect(h.onEdit).toHaveBeenCalled();
    expect(h.onPause).toHaveBeenCalled();
  });

  it('a chat item can become an agent or be cancelled; a reminder only cancelled', () => {
    const item = { standing: false, area: 'chat' as const, editable: false };
    const { h, rows, menu, choose } = show({
      jobs: [job({ id: 'watch', kind: 'watcher', ...item }), job({ id: 'bell', kind: 'reminder', when: 'Fri 13 Nov 2026 18:00', ...item })],
    });
    expect(labels(menu(0))).toEqual(['Open chat', 'Make it an agent', 'Pause schedule', 'Cancel']);
    choose('Make it an agent');
    expect(h.onMakeAgent).toHaveBeenCalledWith(expect.objectContaining({ id: 'watch' }));
    expect(labels(menu(1))).toEqual(['Open chat', 'Cancel']);
    choose('Cancel', 1);
    expect(h.onCancel).toHaveBeenCalledWith(expect.objectContaining({ id: 'bell' }));
    expect(text(rows[1], '.job-schedule')).toMatch(/^Once/);
    expect(rows[1]?.querySelector('.job-runs')).toBeNull();
  });

  it('a built-in job says so and is changed in Settings', () => {
    const { h, rows, menu, choose } = show({ jobs: [job({ system_type: 'daily_briefing', editable: false })] });
    expect(text(rows[0], '.job-schedule')).toContain('Built-in');
    expect(labels(menu())).toEqual(['Open chat', 'Change in Settings', 'Pause schedule']);
    choose('Change in Settings');
    expect(h.onSettings).toHaveBeenCalled();
  });

  it('counts new messages', () => {
    const { rows } = show({ jobs: [job({ unread_count: 120 }), job({ id: 'j2' })] });
    expect(text(rows[0], '.job-unread')).toBe('99+');
    expect(rows[1]?.querySelector('.job-unread')).toBeNull();
  });
});

describe('recent runs', () => {
  const failed = run({ status: 'failed', error: 'Garmin login expired' });

  it('unfold with each outcome, reason and cost', () => {
    const { rows } = show({ jobs: [job({ recent_runs: [failed, run({ cost_display: null })] })] });
    const details = rows[0]?.querySelector<HTMLDetailsElement>('.job-runs');
    expect(details?.open).toBe(false);
    expect(text(details ?? undefined, 'summary')).toContain('1 failed');
    const runs = [...(details?.querySelectorAll('.job-run') ?? [])];
    expect(runs.map((r) => [text(r, '.job-run-result'), text(r, '.job-run-cost')])).toEqual([
      ['Failed', '0.12 Kč'],
      ['Completed', '—'],
    ]);
    expect(text(runs[0], '.job-run-reason')).toContain('Garmin login expired');
  });

  it('only the last run can be tried again, and not while paused', () => {
    const { h, page } = show({
      jobs: [job({ id: 'now', recent_runs: [failed, failed] }), job({ id: 'recovered', recent_runs: [run(), failed] }), job({ id: 'paused', status: 'paused', paused_reason: 'failures', recent_runs: [failed] })],
    });
    const retries = [...page.querySelectorAll<HTMLElement>('.job-run-retry')];
    expect(retries).toHaveLength(1);
    retries[0]?.click();
    expect(h.onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'now' }));
  });

  it('stay unfolded where they were, and say when there are none', () => {
    const { rows } = show({ jobs: [job({ id: 'a' }), job({ id: 'b' })] }, { openRuns: new Set(['b']) });
    expect(rows.map((r) => r.querySelector<HTMLDetailsElement>('.job-runs')?.open)).toEqual([false, true]);
    expect(text(rows[1], '.job-runs-none')).toBe('No runs yet.');
  });
});

describe('the page', () => {
  it('asks for what waits first, with the card of the agent’s chat', () => {
    const approval = {
      id: 'ap1',
      kind: 'agent_action',
      summary: 'Todoist: add task',
      details: [{ label: 'Content', value: 'Buy milk' }],
      options: [{ label: 'Approve', description: '' }],
      state: 'pending',
      chosen: null,
      result: null,
      job_id: 'j1',
      job_name: 'Coach',
      conversation_id: 'c1',
      created_at: '2026-11-08T19:00:00.000000+00:00',
    } as RunProposal;
    const { page } = show({ jobs: [job({ has_pending_approval: true })], pending_approvals: [approval] });
    const request = page.querySelector('.agents-request');
    expect(request?.textContent).toContain('Coach');
    expect(request?.querySelector('.proposal-card[data-proposal-id="ap1"]')).not.toBeNull();
    expect([...(request?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual(['Approve', 'Not now']);
    expect(page.firstElementChild?.contains(request ?? null)).toBe(true);
  });

  it('sums up the week; its failed count goes to the newest failed run', () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const at = (day: number) => `2026-11-0${day}T19:00:00.000000+00:00`;
    const { page } = show({
      jobs: [
        job({ id: 'older', recent_runs: [run({ status: 'failed', started_at: at(3) })] }),
        job({ id: 'newer', recent_runs: [run({ started_at: at(8) }), run({ status: 'failed', started_at: at(6) })] }),
      ],
      stats: { days: 7, total_runs: 4, total_completed: 2, total_failed: 2, total_cost_display: '1.20 Kč' },
    });
    expect([...page.querySelectorAll('.agents-week > span')].map((s) => s.textContent?.trim())).toEqual(['Last 7 days', '4 runs', '2 failed', '1.20 Kč']);
    page.querySelector<HTMLElement>('.agents-week-failed')?.click();
    expect(document.activeElement?.closest<HTMLElement>('.job-row')?.dataset.jobId).toBe('newer');
    expect(document.activeElement?.closest('details')?.open).toBe(true);
  });

  it('has no week line without runs', () => {
    expect(show({ jobs: [job()] }).page.querySelector('.agents-week')).toBeNull();
  });

  it('is empty with New agent and no suggestions', () => {
    const { h, page } = show({});
    expect(text(page, '.agents-empty')).toContain('Nothing scheduled yet');
    page.querySelector<HTMLElement>('.agents-empty .btn')?.click();
    expect(h.onNewAgent).toHaveBeenCalled();
  });

  it('says when the list is the one from before', () => {
    const { h, page } = show({ jobs: [job()] }, { stale: true });
    page.querySelector<HTMLElement>('.error-line .btn')?.click();
    expect(h.onRetryLoad).toHaveBeenCalled();
    expect(page.querySelector('.job-row')).not.toBeNull();
  });
});
