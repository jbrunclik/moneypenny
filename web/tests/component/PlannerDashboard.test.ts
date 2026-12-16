/**
 * Tests for the planner dashboard rendering.
 */
import { describe, it, expect, vi } from 'vitest';
import { createDashboardElement } from '@/components/PlannerDashboard';
import type { PlannerDashboard, PlannerDay, PlannerTask } from '@/types/api';

function day(date: string, overrides: Partial<PlannerDay> = {}): PlannerDay {
  return { date, day_name: 'Monday', events: [], tasks: [], weather: null, ...overrides };
}

function dashboard(overrides: Partial<PlannerDashboard> = {}): PlannerDashboard {
  return {
    days: [day('2026-10-09'), day('2026-10-10')],
    overdue_tasks: [],
    todoist_connected: true,
    calendar_connected: true,
    garmin_connected: false,
    weather_connected: false,
    todoist_error: null,
    calendar_error: null,
    garmin_error: null,
    weather_error: null,
    weather_location: null,
    health_summary: null,
    server_time: '2026-10-09T08:00:00',
    ...overrides,
  };
}

function render(d: PlannerDashboard): HTMLElement {
  return createDashboardElement(d, () => {});
}

describe('PlannerDashboard empty state', () => {
  it('says all clear when both sources loaded and nothing is scheduled', () => {
    expect(render(dashboard()).querySelector('.dashboard-empty')).not.toBeNull();
  });

  it('shows the empty state alone, not a "Nothing scheduled" line per day too', () => {
    const el = render(dashboard());
    expect(el.querySelector('.dashboard-day-empty')).toBeNull();
    expect(el.querySelector('.dashboard-empty')).not.toBeNull();
  });

  it('does not claim all clear when a task or calendar source failed', () => {
    for (const errors of [
      { todoist_error: 'Token expired' },
      { calendar_error: 'API rate limit exceeded' },
    ]) {
      const el = render(dashboard(errors));
      expect(el.querySelector('.dashboard-error')).not.toBeNull();
      expect(el.querySelector('.dashboard-empty')).toBeNull();
    }
  });
});

describe('PlannerDashboard sources', () => {
  it('offers Retry next to a source that did not answer', () => {
    const onRefresh = vi.fn();
    const el = createDashboardElement(dashboard({ todoist_error: 'Token expired' }), onRefresh);
    const line = el.querySelector('.dashboard-error')!;
    expect(line.querySelector('strong')!.textContent).toBe('Todoist unavailable');
    expect(line.textContent).toContain('Token expired');
    line.querySelector('button')!.click();
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('an empty day speaks only for the source that answered', () => {
    const empty = (errors: Partial<PlannerDashboard>) => render(dashboard(errors)).querySelector('.dashboard-day-empty')!.textContent;
    expect(empty({ todoist_error: 'x' })).toBe('No events');
    expect(empty({ calendar_error: 'x' })).toBe('No tasks');
  });

  it('puts health on one folded row, with the two numbers that set the day', () => {
    const el = render(
      dashboard({
        garmin_connected: true,
        health_summary: {
          training_readiness: { score: 74, level: 'HIGH' },
          sleep: { duration_hours: 7.2, quality: 'GOOD' },
          resting_hr: 51,
        } as unknown as PlannerDashboard['health_summary'],
        todoist_error: 'x',
      })
    );
    const health = el.querySelector<HTMLDetailsElement>('.dashboard-health')!;
    expect(health.open).toBe(false);
    expect(health.querySelector('.disclosure-detail')!.textContent).toBe('Readiness 74 · Sleep 7.2 h');
    expect([...health.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual(['74 · High', '7.2 h · Good', '51 bpm']);
  });
});

describe('PlannerDashboard tasks', () => {
  const task: PlannerTask = {
    id: 't1',
    content: 'Pay rent',
    description: '',
    due_date: null,
    due_string: null,
    priority: 1,
    project_name: null,
    section_name: null,
    labels: [],
    is_recurring: false,
    url: null,
  };

  it('lists overdue tasks first, in today, with their date', () => {
    const d = dashboard({
      days: [day('2026-10-09', { tasks: [task] }), day('2026-10-10')],
      overdue_tasks: [{ ...task, id: 't0', content: 'Send the form', due_date: '2026-10-07', project_name: 'Admin' }],
    });
    const rows = [...render(d).querySelector('.dashboard-day')!.querySelectorAll<HTMLElement>('.planner-item-task')];
    expect(rows.map((row) => row.querySelector('.planner-item-title')!.textContent)).toEqual(['Send the form', 'Pay rent']);
    expect(rows[0]!.dataset.overdue).toBe('true');
    expect(rows[0]!.querySelector('.planner-item-due')!.textContent).toMatch(/^Due .*7/);
    expect(rows[1]!.querySelector('.planner-item-due')!.textContent).toBe('Due today');
  });

  it('folds the days after tomorrow under one row with their count', () => {
    const d = dashboard({
      days: [day('2026-10-09'), day('2026-10-10'), day('2026-10-11', { tasks: [task] })],
    });
    const later = render(d).querySelector<HTMLDetailsElement>('.dashboard-later')!;
    expect(later.open).toBe(false);
    expect(later.querySelector('.disclosure-label')!.textContent).toBe('Coming up (1)');
  });
});

describe('PlannerDashboard today timeline', () => {
  const event = (id: string, start: string, end: string, isAllDay = false) =>
    ({
      id,
      summary: id,
      description: null,
      start,
      end,
      is_all_day: isAllDay,
      location: null,
    }) as unknown as PlannerDay['events'][number];

  /** Today's event rows and the Now line in order; what is over, behind a bar. */
  function timeline(events: PlannerDay['events']): string[] {
    const el = render(dashboard({ days: [day('2026-10-09', { events }), day('2026-10-10')] }));
    const today = el.querySelector('.dashboard-day')!;
    return [...today.querySelectorAll<HTMLElement>('.planner-item-event, .time-indicator')].map((n) => {
      if (n.classList.contains('time-indicator')) return 'NOW';
      const title = n.querySelector('.planner-item-title')!.textContent!;
      if (n.closest('.dashboard-earlier')) return `earlier:${title}`;
      return n.dataset.current ? `current:${title}` : title;
    });
  }

  it('shows what is ahead under the Now line and folds what is over', () => {
    const order = timeline([
      event('Standup', '2026-10-09T07:00:00', '2026-10-09T07:30:00'),
      event('Lunch', '2026-10-09T12:00:00', '2026-10-09T13:00:00'),
    ]);
    expect(order).toEqual(['NOW', 'Lunch', 'earlier:Standup']);
  });

  it('marks the event under way', () => {
    expect(timeline([event('Swim', '2026-10-09T07:30:00', '2026-10-09T08:30:00')])).toEqual(['NOW', 'current:Swim']);
  });

  it('keeps all-day events above the Now line', () => {
    const order = timeline([
      event('Holiday', '2026-10-09', '2026-10-10', true),
      event('Lunch', '2026-10-09T12:00:00', '2026-10-09T13:00:00'),
    ]);
    expect(order).toEqual(['Holiday', 'NOW', 'Lunch']);
  });

  it('shows no Now line among only all-day events', () => {
    expect(timeline([event('Holiday', '2026-10-09', '2026-10-10', true)])).toEqual(['Holiday']);
  });
});
