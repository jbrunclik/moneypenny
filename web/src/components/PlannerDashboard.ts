import { createElement } from "../utils/dom";
import {
  CHECK_ICON,
  CHEVRON_DOWN_ICON,
  COPY_ICON,
  HEART_ICON,
  USERS_ICON,
  USER_ICON,
  WARNING_ICON,
  createIconButton,
  createIconElement,
  getWeatherIcon,
  setIcon,
} from "../utils/icons";
import { createLogger } from "../utils/logger";
import { createDisclosure } from "./Disclosure";
import { createEmptyState } from "./EmptyState";
import { createErrorLine, createLoadingLine } from "./PageParts";
import type {
  PlannerDashboard,
  PlannerDay,
  PlannerEvent,
  PlannerTask,
  PlannerHealthSummary,
} from "../types/api";

const log = createLogger("planner-dashboard");
const el = createElement;

export type PlanRequest =
  { task: string } | { day: string } | { fixDay: string } | { fix: PlannerEvent };

export interface DashboardActions {
  /** Load again, offered next to a source that did not answer */
  onRefresh: () => void;
  /** Find time for one task or a day's tasks, or repair reserved time that no longer fits */
  onPlan: (what: PlanRequest) => void;
  /** Choose who takes care of a shared event */
  onOwner: (event: PlannerEvent, button: Element) => void;
}

/** What the rows need to know beyond their own data. */
interface Agenda {
  actions: DashboardActions;
  /** Time set aside in the calendar, by Todoist task id */
  reserved: Map<string, { when: string; fits: boolean }>;
  /** Both sources answered: free time and deadlines are known */
  canPlan: boolean;
}

/**
 * The agenda above the planner chat: today from now on, its tasks and health,
 * tomorrow, and the days after. What is over or further away is folded.
 * The page's actions are in the top bar (core/planner-header.ts).
 */
export function createDashboardElement(
  dashboard: PlannerDashboard,
  actions: DashboardActions,
): HTMLElement {
  log.debug("Creating dashboard element", {
    days: dashboard.days.length,
    overdueTasks: dashboard.overdue_tasks.length,
  });

  const now = new Date(dashboard.server_time);
  const element = el("div", { class: "planner-dashboard-message", id: "planner-dashboard" }, [
    ...unavailableSources(dashboard, actions.onRefresh),
    ...agenda(dashboard, now, actions),
    el("div", { class: "planner-chat-divider" }, [`Planner chat · ${shortDay(now)}`]),
  ]);
  setupCopyHandlers(element);
  return element;
}

type Child = Node | string | null | false | undefined;

/** The days, or one calm line when there is nothing in any of them. */
function agenda(dashboard: PlannerDashboard, now: Date, actions: DashboardActions): Child[] {
  const { overdue_tasks: overdue, days } = dashboard;
  const health =
    dashboard.garmin_connected && dashboard.health_summary
      ? healthSection(dashboard.health_summary)
      : null;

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
      title: "No events or tasks scheduled",
      hint: "Your calendar and task list are clear!",
      variant: "success",
      className: "dashboard-empty",
    });
    return [empty, health];
  }

  // An empty day speaks only for the source that answered
  const nothing = dashboard.todoist_error
    ? "No events"
    : dashboard.calendar_error
      ? "No tasks"
      : "Nothing scheduled";
  const [today, tomorrow, ...later] = days;
  const shared: Agenda = {
    actions,
    reserved: reservedTimes(days, now),
    canPlan:
      dashboard.todoist_connected &&
      dashboard.calendar_connected &&
      !dashboard.todoist_error &&
      !dashboard.calendar_error,
  };
  return [
    !!today && daySection(today, nothing, shared, { now, overdue, health }),
    !!tomorrow && daySection(tomorrow, nothing, shared),
    later.length > 0 && laterSection(later, nothing, shared),
  ];
}

/** When each task has time set aside: "Thu 14:15–15:15" (its next block). */
function reservedTimes(days: PlannerDay[], now: Date): Agenda["reserved"] {
  const times: Agenda["reserved"] = new Map();
  for (const event of days.flatMap((day) => day.events)) {
    if (!event.task_id || !event.start || times.has(event.task_id) || isEventPast(event, now))
      continue;
    const day = new Date(event.start).toLocaleDateString(undefined, { weekday: "short" });
    times.set(event.task_id, {
      when: `${day} ${formatEventTime(event.start, event.end)}`,
      fits: !event.needs_change,
    });
  }
  return times;
}

/** A source that did not answer: what the page is missing because of it, and
 * a way to ask again. The source's own message only when it says how to fix
 * it (reconnect); the rest are technical and logged. */
function unavailableSources(dashboard: PlannerDashboard, onRefresh: () => void): HTMLElement[] {
  const sources: Array<[string, string | null | undefined, string]> = [
    ["Todoist", dashboard.todoist_error, "Tasks and deadlines are missing below."],
    [
      "Google Calendar",
      dashboard.calendar_error,
      "Events are missing below, so a day can look free when it is not.",
    ],
    ["Garmin", dashboard.garmin_error, "Health is missing."],
    ["Weather", dashboard.weather_error, "The forecast is missing."],
  ];
  return sources.flatMap(([source, message, missing]) =>
    message
      ? [
          createErrorLine(
            `${source} unavailable`,
            /reconnect/i.test(message) ? message : missing,
            onRefresh,
          ),
        ]
      : [],
  );
}

interface TodayParts {
  now: Date;
  overdue: PlannerTask[];
  health: HTMLElement | null;
}

/** A day: its events, then its tasks. Today also has the Now line, what is overdue, and health. */
function daySection(
  day: PlannerDay,
  nothing: string,
  shared: Agenda,
  today?: TodayParts,
): HTMLElement {
  const tasks: HTMLElement[] = [
    ...(today?.overdue ?? []).map((task) =>
      taskItem(
        task,
        task.due_date ? `Overdue · ${shortDate(task.due_date)}` : "Overdue",
        shared,
        true,
      ),
    ),
    ...day.tasks.map((task) => taskItem(task, dueOnDay(task, !!today), shared)),
  ];
  // Today and tomorrow can be planned whole; a later day in the chat
  const isNear = day.day_name === "Today" || day.day_name === "Tomorrow";
  const open = [...(today?.overdue ?? []), ...day.tasks].some(
    (task) => !shared.reserved.has(task.id),
  );
  return el("section", { class: "dashboard-day" }, [
    dayHeader(
      day,
      isNear && shared.canPlan ? planDayButton(day, shared.actions, !!today, open) : null,
    ),
    ...(today
      ? todayEvents(day.events, today.now, shared.actions)
      : [day.events.length > 0 && eventList(day.events.map((e) => eventItem(e, shared.actions)))]),
    day.events.length === 0 &&
      tasks.length === 0 &&
      el("p", { class: "dashboard-day-empty" }, [nothing]),
    tasks.length > 0 &&
      el("div", { class: "dashboard-tasks" }, [
        el("div", { class: "dashboard-tasks-header" }, [
          el("h3", {}, ["Tasks"]),
          el("span", {}, ["Todoist"]),
        ]),
        ...tasks,
      ]),
    today?.health,
  ]);
}

function eventList(items: HTMLElement[]): HTMLElement {
  return el("div", { class: "dashboard-events" }, items);
}

/** The days after tomorrow, folded. */
function laterSection(days: PlannerDay[], nothing: string, shared: Agenda): HTMLElement {
  const count = days.reduce((sum, day) => sum + day.events.length + day.tasks.length, 0);
  const range = [...new Set([days[0], days.at(-1)])]
    .flatMap((day) => (day ? [shortDay(day.date)] : []))
    .join(" – ");
  return createDisclosure(
    [`Coming up (${count})`],
    days.map((day) => daySection(day, nothing, shared)),
    {
      detail: range,
      className: "dashboard-later",
    },
  );
}

/**
 * Today from now on: all-day events, the Now line, what is under way or ahead.
 * What is over is folded below.
 */
function todayEvents(events: PlannerEvent[], now: Date, actions: DashboardActions): Child[] {
  const allDay = events.filter((event) => event.is_all_day);
  const timed = events.filter((event) => !event.is_all_day);
  const past = timed.filter((event) => isEventPast(event, now));
  const ahead = timed.filter((event) => !isEventPast(event, now));
  return [
    eventList([
      ...allDay.map((event) => eventItem(event, actions)),
      ...(timed.length > 0 || events.length === 0 ? [timeIndicator(now)] : []),
      ...ahead.map((event) => eventItem(event, actions, new Date(event.start ?? "") <= now)),
    ]),
    past.length > 0 &&
      createDisclosure(
        [`Earlier today (${past.length})`],
        [eventList(past.map((event) => eventItem(event, actions)))],
        {
          className: "dashboard-earlier",
        },
      ),
  ];
}

/** Asks for time for what the day still has open, or for the repair of its plan. */
function planDayButton(
  day: PlannerDay,
  actions: DashboardActions,
  isPrimary: boolean,
  hasOpenTasks: boolean,
): HTMLElement | null {
  // A single one that no longer fits has its own Fix
  const isBroken = day.events.filter((event) => event.needs_change).length > 1;
  if (!isBroken && !hasOpenTasks) return null;
  const button = el(
    "button",
    {
      type: "button",
      class: `btn btn-${isPrimary ? "primary" : "secondary"} btn-sm dashboard-plan-day`,
    },
    [isBroken ? "Fix plan" : `Plan ${day.day_name.toLowerCase()}`],
  );
  button.addEventListener("click", () =>
    actions.onPlan(isBroken ? { fixDay: day.day_name } : { day: day.day_name }),
  );
  return button;
}

/** "Today · Wed 16 Dec", the weather beside it, planning at the end. */
function dayHeader(day: PlannerDay, planButton: HTMLElement | null): HTMLElement {
  const named = day.day_name === "Today" || day.day_name === "Tomorrow";
  // Day, date and weather wrap within their own column: the button never
  // pushes the weather onto a line of its own (Astra design QA, Dec 18 2026)
  return el("header", { class: "dashboard-day-header" }, [
    el("div", { class: "dashboard-day-title" }, [
      el("h2", { class: "dashboard-day-name" }, [day.day_name]),
      el("span", { class: "dashboard-day-meta" }, [
        named ? shortDay(day.date) : shortDate(day.date),
      ]),
      weatherBadge(day),
    ]),
    planButton,
  ]);
}

/** The copy-to-clipboard button at the end of a row. */
function copyButton(): HTMLButtonElement {
  return createIconButton(
    { class: "planner-item-copy", title: "Copy to clipboard", "aria-label": "Copy to clipboard" },
    COPY_ICON,
  );
}

/**
 * An event: its time, what it is and where, and whose calendar it is from or,
 * on a shared one, who takes care of it.
 * @param isCurrent - Under way now
 */
function eventItem(event: PlannerEvent, actions: DashboardActions, isCurrent = false): HTMLElement {
  const time = event.is_all_day ? "All day" : formatEventTime(event.start, event.end);
  const isPrimaryCalendar = !event.calendar_id || event.calendar_id === "primary";
  const location =
    !!event.location &&
    el(
      "a",
      {
        class: "planner-item-location",
        href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}`,
        target: "_blank",
        rel: "noopener noreferrer",
      },
      [event.location],
    );
  return el(
    "div",
    {
      class: "planner-item planner-item-event",
      ...(isCurrent ? { "data-current": "true" } : {}),
      ...(event.task_id ? { "data-reserved": "true" } : {}),
      ...(event.needs_change ? { "data-misfit": "true" } : {}),
      ...(event.takes_my_time === false ? { "data-someone-else": "true" } : {}),
      "data-copy-text": buildEventCopyText(event),
    },
    [
      el("span", { class: "planner-item-time" }, [time]),
      el("div", { class: "planner-item-body" }, [
        el("span", { class: "planner-item-title" }, [event.summary]),
        misfitNote(event),
        location,
      ]),
      event.needs_change
        ? fixButton(event, actions)
        : event.members?.length
          ? ownerButton(event, actions)
          : !isPrimaryCalendar &&
            !!event.calendar_summary &&
            el("span", { class: "planner-item-source" }, [event.calendar_summary]),
      copyButton(),
    ],
  );
}

/** Why reserved time no longer fits, under its title. */
function misfitNote(event: PlannerEvent): HTMLElement | null {
  if (!event.needs_change) return null;
  return el("span", { class: "planner-item-misfit" }, [
    createIconElement("planner-item-misfit-icon", WARNING_ICON),
    event.needs_change,
  ]);
}

/** Asks for another time for it, or to give it up. */
function fixButton(event: PlannerEvent, actions: DashboardActions): HTMLElement {
  const verb = event.task_done ? "Release" : "Fix";
  const button = el(
    "button",
    {
      type: "button",
      class: "planner-item-plan planner-item-fix",
      "aria-label": `${verb} the time reserved for ${event.summary}`,
    },
    [verb],
  );
  button.addEventListener("click", () => actions.onPlan({ fix: event }));
  return button;
}

/** Who takes care of a shared event; tapping it changes that. */
function ownerButton(event: PlannerEvent, actions: DashboardActions): HTMLElement {
  const members = event.members ?? [];
  const owners = members.filter((member) => event.owner_ids?.includes(member.id));
  const isEveryone = owners.length === 0 || owners.length === members.length;
  const who = isEveryone ? "Everyone" : owners.map((owner) => owner.name).join(", ");
  const button = el(
    "button",
    {
      type: "button",
      class: "planner-item-owner",
      "aria-haspopup": "menu",
      "aria-label": `${who} takes care of ${event.summary}. Change`,
    },
    [
      createIconElement("planner-item-owner-icon", isEveryone ? USERS_ICON : USER_ICON),
      el("span", { class: "planner-item-owner-name" }, [who]),
      createIconElement("planner-item-owner-caret", CHEVRON_DOWN_ICON),
    ],
  );
  button.addEventListener("click", () => actions.onOwner(event, button));
  return button;
}

/** When a task of a shown day is due: its time when it has one. */
function dueOnDay(task: PlannerTask, isToday: boolean): string {
  const time = task.due_date?.includes("T") ? formatEventTime(task.due_date) : "";
  if (!isToday) return time && `Due ${time}`;
  return task.due_date || task.due_string ? `Due today${time && ` ${time}`}` : "No due date";
}

/** Asks for time for this task. */
function planTaskButton(task: PlannerTask, actions: DashboardActions): HTMLElement {
  const button = el(
    "button",
    { type: "button", class: "planner-item-plan", "aria-label": `Find time for ${task.content}` },
    ["Plan"],
  );
  button.addEventListener("click", () => actions.onPlan({ task: task.content }));
  return button;
}

/** "Reserved Thu 14:15–15:15", with a warning when that no longer fits. */
function reservedNote({ when, fits }: { when: string; fits: boolean }): HTMLElement {
  const text = `Reserved ${when}`;
  if (fits)
    return el("span", { class: "planner-item-reserved", title: "Reserved in your calendar" }, [
      text,
    ]);
  return el(
    "span",
    { class: "planner-item-reserved is-misfit", title: "This time no longer fits" },
    [createIconElement("planner-item-misfit-icon", WARNING_ICON), text],
  );
}

/** A task: its dot (the colour is the Todoist priority), when it is due, and its time. */
function taskItem(
  task: PlannerTask,
  due: string,
  { actions, reserved, canPlan }: Agenda,
  isOverdue = false,
): HTMLElement {
  const time = reserved.get(task.id);
  return el(
    "div",
    {
      class: "planner-item planner-item-task",
      "data-priority": String(task.priority),
      ...(isOverdue ? { "data-overdue": "true" } : {}),
      "data-copy-text": buildTaskCopyText(task),
    },
    [
      el("span", { class: "planner-task-ring", "aria-hidden": "true" }),
      task.priority > 1 &&
        el("span", { class: "visually-hidden planner-task-priority" }, [`Priority ${5 - task.priority}`]),
      el("span", { class: "planner-item-title" }, [task.content]),
      el("span", { class: "planner-item-source" }, [
        task.priority > 1 &&
          el("span", { class: "planner-item-priority", "aria-hidden": "true" }, [`P${5 - task.priority}`]),
        !!task.project_name && el("span", { class: "planner-item-project" }, [task.project_name]),
        !!due && el("span", { class: "planner-item-due" }, [due]),
        !!time && reservedNote(time),
      ]),
      canPlan && !time && planTaskButton(task, actions),
      copyButton(),
    ],
  );
}

/** Garmin's numbers, folded; the two that set the day are on the row itself. */
function healthSection(health: PlannerHealthSummary): HTMLElement | null {
  const readiness = health.training_readiness;
  const rows: Array<[string, string]> = [];
  const summary: string[] = [];
  if (readiness?.score != null) {
    const score = String(Math.round(readiness.score));
    rows.push(["Readiness", withLevel(score, readiness.level)]);
    summary.push(`Readiness ${score}`);
  }
  if (health.sleep?.duration_hours != null) {
    const hours = `${health.sleep.duration_hours} h`;
    rows.push(["Sleep", withLevel(hours, health.sleep.quality)]);
    summary.push(`Sleep ${hours}`);
  }
  if (health.resting_hr != null) rows.push(["Resting heart rate", `${health.resting_hr} bpm`]);
  if (health.body_battery != null) rows.push(["Body Battery", String(health.body_battery)]);
  if (health.stress_avg != null) rows.push(["Stress", String(Math.round(health.stress_avg))]);
  if (health.steps_today != null) rows.push(["Steps", health.steps_today.toLocaleString()]);
  if (rows.length === 0) return null;

  const list = el(
    "dl",
    { class: "dashboard-health-list" },
    rows.map(([label, value]) => el("div", {}, [el("dt", {}, [label]), el("dd", {}, [value])])),
  );
  return createDisclosure(
    [createIconElement("dashboard-health-icon", HEART_ICON), "Health"],
    [list],
    {
      detail: summary.join(" · ") || "Garmin",
      className: "dashboard-health",
    },
  );
}

/** "74 · High": the level as a word, however the source writes it. */
function withLevel(value: string, level: string | null | undefined): string {
  if (!level) return value;
  const words = level.toLowerCase().replaceAll("_", " ");
  return `${value} · ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * The weather badge of a day header (null without a forecast).
 */
function weatherBadge(day: PlannerDay): HTMLElement | null {
  if (!day.weather) return null;
  const w = day.weather;
  if (w.temperature_high == null && w.temperature_low == null) return null;

  const tempLow = w.temperature_low != null ? `${Math.round(w.temperature_low)}°` : "";
  const tempHigh = w.temperature_high != null ? `${Math.round(w.temperature_high)}°` : "";
  const tempRange = tempLow && tempHigh ? `${tempLow}/${tempHigh}` : tempLow || tempHigh;
  const precip = w.precipitation > 0 ? ` ${w.precipitation.toFixed(1)} mm` : "";

  return el("span", { class: "weather-badge" }, [
    createIconElement("weather-badge-icon", getWeatherIcon(w.symbol_code)),
    el("span", { class: "weather-badge-temp" }, [tempRange]),
    !!precip && el("span", { class: "weather-badge-precip" }, [precip]),
  ]);
}

/**
 * The time indicator ("Now" line) for today's section.
 */
function timeIndicator(now: Date): HTMLElement {
  const timeStr = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return el("div", { class: "time-indicator" }, [
    el("span", { class: "time-indicator-label" }, [`Now · ${timeStr}`]),
    el("div", { class: "time-indicator-line" }),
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
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Wed 16 Dec" */
function shortDay(date: string | Date): string {
  return `${new Date(date).toLocaleDateString(undefined, { weekday: "short" })} ${shortDate(date)}`;
}

/**
 * Format event time range.
 */
function formatEventTime(start?: string | null, end?: string | null): string {
  if (!start) return "";

  const startDate = new Date(start);
  const startTime = startDate.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  if (!end) return startTime;

  const endDate = new Date(end);
  const endTime = endDate.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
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
    text += " (All day)";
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
    const copyBtn = target.closest(".planner-item-copy");

    if (!copyBtn) return;

    const plannerItem = copyBtn.closest(".planner-item");
    if (!plannerItem) return;

    const copyText = plannerItem.getAttribute("data-copy-text");
    if (!copyText) return;

    try {
      await navigator.clipboard.writeText(copyText);

      // Show success feedback
      setIcon(copyBtn, CHECK_ICON);
      copyBtn.classList.add("copied");

      setTimeout(() => {
        setIcon(copyBtn, COPY_ICON);
        copyBtn.classList.remove("copied");
      }, 2000);

      log.debug("Copied to clipboard", { length: copyText.length });
    } catch (err) {
      log.error("Failed to copy to clipboard", { error: err });
    }
  };
  container.addEventListener("click", (e) => {
    void copyItem(e);
  });
}

/** The line shown while the sources answer. */
export function createDashboardLoadingElement(): HTMLElement {
  return el("div", { class: "planner-dashboard-message", id: "planner-dashboard" }, [
    createLoadingLine("Loading your day…"),
  ]);
}
