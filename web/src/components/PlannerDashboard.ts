import { createElement } from '../utils/dom';
import { COPY_ICON, CHECK_ICON, HEART_ICON, WARNING_ICON, createIconButton, createIconElement, getWeatherIcon, setIcon } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { createDisclosure } from './Disclosure';
import { createEmptyState } from './EmptyState';
import type { PlannerDashboard, PlannerDay, PlannerEvent, PlannerTask, PlannerHealthSummary } from '../types/api';

const log = createLogger('planner-dashboard');
const el = createElement;

/**
 * The agenda above the planner chat: today from now on, its tasks and health,
 * tomorrow, and the days after. What is over or further away is folded.
 * The page's actions are in the top bar (core/planner-header.ts).
 * @param onRefresh - Load again, offered next to a source that did not answer
 */
export function createDashboardElement(dashboard: PlannerDashboard, onRefresh: () => void): HTMLElement {
  log.debug('Creating dashboard element', {
    days: dashboard.days.length,
    overdueTasks: dashboard.overdue_tasks.length,
  });

  const now = new Date(dashboard.server_time);
  const element = el('div', { class: 'planner-dashboard-message', id: 'planner-dashboard' }, [
    ...unavailableSources(dashboard, onRefresh),
    ...agenda(dashboard, now),
    el('div', { class: 'planner-chat-divider' }, [`Planner chat · ${shortDay(now)}`]),
  ]);
  setupCopyHandlers(element);
  return element;
}

type Child = Node | string | null | false | undefined;

/** The days, or one calm line when there is nothing in any of them. */
function agenda(dashboard: PlannerDashboard, now: Date): Child[] {
  const { overdue_tasks: overdue, days } = dashboard;
  const health = dashboard.garmin_connected && dashboard.health_summary ? healthSection(dashboard.health_summary) : null;

  // Never "all clear" when a task or calendar source failed: its items are
  // unknown, not absent.
  const allClear =
    !dashboard.todoist_error &&
    !dashboard.calendar_error &&
    overdue.length === 0 &&
    days.every((day) => day.events.length === 0 && day.tasks.length === 0);
  if (allClear) {
    const empty = createEmptyState({
      icon: CHECK_ICON,
      title: 'No events or tasks scheduled',
      hint: 'Your calendar and task list are clear!',
      variant: 'success',
      className: 'dashboard-empty',
    });
    return [empty, health];
  }

  // An empty day speaks only for the source that answered
  const nothing = dashboard.todoist_error ? 'No events' : dashboard.calendar_error ? 'No tasks' : 'Nothing scheduled';
  const [today, tomorrow, ...later] = days;
  return [
    !!today && daySection(today, nothing, { now, overdue, health }),
    !!tomorrow && daySection(tomorrow, nothing),
    later.length > 0 && laterSection(later, nothing),
  ];
}

/** A source that did not answer, with a way to ask again. */
function unavailableSources(dashboard: PlannerDashboard, onRefresh: () => void): HTMLElement[] {
  const sources: Array<[string, string | null | undefined]> = [
    ['Todoist', dashboard.todoist_error],
    ['Google Calendar', dashboard.calendar_error],
    ['Garmin', dashboard.garmin_error],
    ['Weather', dashboard.weather_error],
  ];
  return sources.flatMap(([source, message]) => (message ? [errorLine(`${source} unavailable`, message, onRefresh)] : []));
}

/** A problem in the agenda's place: what is missing, why, and Retry. */
export function errorLine(title: string, message: string, onRetry: () => void): HTMLElement {
  const retry = el('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, ['Retry']);
  retry.addEventListener('click', onRetry);
  return el('div', { class: 'dashboard-error', role: 'alert' }, [
    createIconElement('dashboard-error-icon', WARNING_ICON),
    el('div', { class: 'dashboard-error-text' }, [el('strong', {}, [title]), el('span', {}, [message])]),
    retry,
  ]);
}

interface TodayParts {
  now: Date;
  overdue: PlannerTask[];
  health: HTMLElement | null;
}

/** A day: its events, then its tasks. Today also has the Now line, what is overdue, and health. */
function daySection(day: PlannerDay, nothing: string, today?: TodayParts): HTMLElement {
  const tasks: HTMLElement[] = [
    ...(today?.overdue ?? []).map((task) => taskItem(task, task.due_date ? `Due ${shortDate(task.due_date)}` : 'Overdue', true)),
    ...day.tasks.map((task) => taskItem(task, today ? 'Due today' : '')),
  ];
  return el('section', { class: 'dashboard-day' }, [
    dayHeader(day),
    ...(today ? todayEvents(day.events, today.now) : [day.events.length > 0 && eventList(day.events.map((e) => eventItem(e)))]),
    day.events.length === 0 && tasks.length === 0 && el('p', { class: 'dashboard-day-empty' }, [nothing]),
    tasks.length > 0 &&
      el('div', { class: 'dashboard-tasks' }, [
        el('div', { class: 'dashboard-tasks-header' }, [el('h3', {}, ['Tasks']), el('span', {}, ['Todoist'])]),
        ...tasks,
      ]),
    today?.health,
  ]);
}

function eventList(items: HTMLElement[]): HTMLElement {
  return el('div', { class: 'dashboard-events' }, items);
}

/** The days after tomorrow, folded. */
function laterSection(days: PlannerDay[], nothing: string): HTMLElement {
  const count = days.reduce((sum, day) => sum + day.events.length + day.tasks.length, 0);
  const range = [...new Set([days[0], days.at(-1)])].flatMap((day) => (day ? [shortDay(day.date)] : [])).join(' – ');
  return createDisclosure([`Coming up (${count})`], days.map((day) => daySection(day, nothing)), {
    detail: range,
    className: 'dashboard-later',
  });
}

/**
 * Today from now on: all-day events, the Now line, what is under way or ahead.
 * What is over is folded below.
 */
function todayEvents(events: PlannerEvent[], now: Date): Child[] {
  const allDay = events.filter((event) => event.is_all_day);
  const timed = events.filter((event) => !event.is_all_day);
  const past = timed.filter((event) => isEventPast(event, now));
  const ahead = timed.filter((event) => !isEventPast(event, now));
  return [
    eventList([
      ...allDay.map((event) => eventItem(event)),
      ...(timed.length > 0 || events.length === 0 ? [timeIndicator(now)] : []),
      ...ahead.map((event) => eventItem(event, new Date(event.start ?? '') <= now)),
    ]),
    past.length > 0 &&
      createDisclosure([`Earlier today (${past.length})`], [eventList(past.map((event) => eventItem(event)))], {
        className: 'dashboard-earlier',
      }),
  ];
}

/** "Today · Wed 16 Dec", the weather beside it. */
function dayHeader(day: PlannerDay): HTMLElement {
  const named = day.day_name === 'Today' || day.day_name === 'Tomorrow';
  return el('header', { class: 'dashboard-day-header' }, [
    el('h2', { class: 'dashboard-day-name' }, [day.day_name]),
    el('span', { class: 'dashboard-day-meta' }, [named ? shortDay(day.date) : shortDate(day.date)]),
    weatherBadge(day),
  ]);
}

/** The copy-to-clipboard button at the end of a row. */
function copyButton(): HTMLButtonElement {
  return createIconButton(
    { class: 'planner-item-copy', title: 'Copy to clipboard', 'aria-label': 'Copy to clipboard' },
    COPY_ICON
  );
}

/**
 * An event: its time, what it is and where, and whose calendar it is from.
 * @param isCurrent - Under way now
 */
function eventItem(event: PlannerEvent, isCurrent = false): HTMLElement {
  const time = event.is_all_day ? 'All day' : formatEventTime(event.start, event.end);
  const isPrimaryCalendar = !event.calendar_id || event.calendar_id === 'primary';
  const location =
    !!event.location &&
    el(
      'a',
      {
        class: 'planner-item-location',
        href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}`,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      [event.location]
    );
  return el(
    'div',
    {
      class: 'planner-item planner-item-event',
      ...(isCurrent ? { 'data-current': 'true' } : {}),
      'data-copy-text': buildEventCopyText(event),
    },
    [
      el('span', { class: 'planner-item-time' }, [time]),
      el('div', { class: 'planner-item-body' }, [el('span', { class: 'planner-item-title' }, [event.summary]), location]),
      !isPrimaryCalendar && !!event.calendar_summary && el('span', { class: 'planner-item-source' }, [event.calendar_summary]),
      copyButton(),
    ]
  );
}

/** A task: its ring (the colour is the Todoist priority), and when it is due. */
function taskItem(task: PlannerTask, due: string, isOverdue = false): HTMLElement {
  return el(
    'div',
    {
      class: 'planner-item planner-item-task',
      'data-priority': String(task.priority),
      ...(isOverdue ? { 'data-overdue': 'true' } : {}),
      'data-copy-text': buildTaskCopyText(task),
    },
    [
      el('span', { class: 'planner-task-ring', 'aria-hidden': 'true' }),
      el('span', { class: 'planner-item-title' }, [task.content]),
      el('span', { class: 'planner-item-source' }, [
        !!task.project_name && el('span', { class: 'planner-item-project' }, [task.project_name]),
        !!due && el('span', { class: 'planner-item-due' }, [due]),
      ]),
      copyButton(),
    ]
  );
}

/** Garmin's numbers, folded; the two that set the day are on the row itself. */
function healthSection(health: PlannerHealthSummary): HTMLElement | null {
  const readiness = health.training_readiness;
  const rows: Array<[string, string]> = [];
  const summary: string[] = [];
  if (readiness?.score != null) {
    const score = String(Math.round(readiness.score));
    rows.push(['Readiness', withLevel(score, readiness.level)]);
    summary.push(`Readiness ${score}`);
  }
  if (health.sleep?.duration_hours != null) {
    const hours = `${health.sleep.duration_hours} h`;
    rows.push(['Sleep', withLevel(hours, health.sleep.quality)]);
    summary.push(`Sleep ${hours}`);
  }
  if (health.resting_hr != null) rows.push(['Resting heart rate', `${health.resting_hr} bpm`]);
  if (health.body_battery != null) rows.push(['Body Battery', String(health.body_battery)]);
  if (health.stress_avg != null) rows.push(['Stress', String(Math.round(health.stress_avg))]);
  if (health.steps_today != null) rows.push(['Steps', health.steps_today.toLocaleString()]);
  if (rows.length === 0) return null;

  const list = el('dl', { class: 'dashboard-health-list' }, rows.map(([label, value]) => el('div', {}, [el('dt', {}, [label]), el('dd', {}, [value])])));
  return createDisclosure([createIconElement('dashboard-health-icon', HEART_ICON), 'Health'], [list], {
    detail: summary.join(' · ') || 'Garmin',
    className: 'dashboard-health',
  });
}

/** "74 · High": the level as a word, however the source writes it. */
function withLevel(value: string, level: string | null | undefined): string {
  if (!level) return value;
  const words = level.toLowerCase().replaceAll('_', ' ');
  return `${value} · ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * The weather badge of a day header (null without a forecast).
 */
function weatherBadge(day: PlannerDay): HTMLElement | null {
  if (!day.weather) return null;
  const w = day.weather;
  if (w.temperature_high == null && w.temperature_low == null) return null;

  const tempLow = w.temperature_low != null ? `${Math.round(w.temperature_low)}°` : '';
  const tempHigh = w.temperature_high != null ? `${Math.round(w.temperature_high)}°` : '';
  const tempRange = tempLow && tempHigh ? `${tempLow}/${tempHigh}` : tempLow || tempHigh;
  const precip = w.precipitation > 0 ? ` ${w.precipitation.toFixed(1)} mm` : '';

  return el('span', { class: 'weather-badge' }, [
    createIconElement('weather-badge-icon', getWeatherIcon(w.symbol_code)),
    el('span', { class: 'weather-badge-temp' }, [tempRange]),
    !!precip && el('span', { class: 'weather-badge-precip' }, [precip]),
  ]);
}

/**
 * The time indicator ("Now" line) for today's section.
 */
function timeIndicator(now: Date): HTMLElement {
  const timeStr = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return el('div', { class: 'time-indicator' }, [
    el('span', { class: 'time-indicator-label' }, [`Now · ${timeStr}`]),
    el('div', { class: 'time-indicator-line' }),
  ]);
}

/**
 * Check if an event has ended (is in the past).
 */
function isEventPast(event: PlannerEvent, now: Date): boolean {
  if (event.is_all_day) return false; // All-day events don't dim
  const endStr = event.end || event.start;
  if (!endStr) return false;
  const endDate = new Date(endStr);
  return endDate < now;
}

/** "16 Dec" */
function shortDate(date: string | Date): string {
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Wed 16 Dec" */
function shortDay(date: string | Date): string {
  return `${new Date(date).toLocaleDateString(undefined, { weekday: 'short' })} ${shortDate(date)}`;
}

/**
 * Format event time range.
 */
function formatEventTime(start?: string | null, end?: string | null): string {
  if (!start) return '';

  const startDate = new Date(start);
  const startTime = startDate.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  if (!end) return startTime;

  const endDate = new Date(end);
  const endTime = endDate.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  return `${startTime}–${endTime}`;
}

/**
 * Build copy text for an event.
 */
function buildEventCopyText(event: PlannerEvent): string {
  let text = event.summary;

  if (event.is_all_day) {
    text += ' (All day)';
  } else if (event.start) {
    const time = formatEventTime(event.start, event.end);
    text += ` at ${time}`;
  }

  if (event.location) {
    text += ` - ${event.location}`;
  }

  return text;
}

/**
 * Build copy text for a task.
 */
function buildTaskCopyText(task: PlannerTask): string {
  let text = task.content;

  if (task.project_name) {
    text += ` (${task.project_name})`;
  }

  if (task.due_string) {
    text += ` - Due: ${task.due_string}`;
  }

  return text;
}

/**
 * Set up click-to-copy handlers for all planner items.
 */
function setupCopyHandlers(container: HTMLElement): void {
  const copyItem = async (e: MouseEvent): Promise<void> => {
    const target = e.target as HTMLElement;
    const copyBtn = target.closest('.planner-item-copy');

    if (!copyBtn) return;

    const plannerItem = copyBtn.closest('.planner-item');
    if (!plannerItem) return;

    const copyText = plannerItem.getAttribute('data-copy-text');
    if (!copyText) return;

    try {
      await navigator.clipboard.writeText(copyText);

      // Show success feedback
      setIcon(copyBtn, CHECK_ICON);
      copyBtn.classList.add('copied');

      setTimeout(() => {
        setIcon(copyBtn, COPY_ICON);
        copyBtn.classList.remove('copied');
      }, 2000);

      log.debug('Copied to clipboard', { length: copyText.length });
    } catch (err) {
      log.error('Failed to copy to clipboard', { error: err });
    }
  };
  container.addEventListener('click', (e) => {
    void copyItem(e);
  });
}

/** The line shown while the sources answer. */
export function createDashboardLoadingElement(): HTMLElement {
  return el('div', { class: 'planner-dashboard-message loading', id: 'planner-dashboard', role: 'status' }, [
    el('span', { class: 'dashboard-loading-light', 'aria-hidden': 'true' }),
    'Loading your day…',
  ]);
}
