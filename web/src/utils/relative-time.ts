/**
 * Relative-time formatting and date grouping for the conversation list.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Compact relative time: "now", "5m", "3h", "2d", "3w", "4mo", "1y".
 */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const diff = now.getTime() - new Date(iso).getTime();
  if (diff < MINUTE_MS) return 'now';
  if (diff < HOUR_MS) return `${Math.floor(diff / MINUTE_MS)}m`;
  if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)}h`;
  if (diff < 7 * DAY_MS) return `${Math.floor(diff / DAY_MS)}d`;
  if (diff < 30 * DAY_MS) return `${Math.floor(diff / (7 * DAY_MS))}w`;
  if (diff < 365 * DAY_MS) return `${Math.floor(diff / (30 * DAY_MS))}mo`;
  return `${Math.floor(diff / (365 * DAY_MS))}y`;
}

/**
 * Date-group label for sidebar sections (local-time day boundaries).
 */
export function groupForDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Calendar arithmetic, not -24h: a day next to a DST change is 23 or 25 hours
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date >= startOfToday) return 'Today';
  if (date >= startOfYesterday) return 'Yesterday';
  if (date >= new Date(startOfToday.getTime() - 7 * DAY_MS)) return 'Previous 7 days';
  if (date >= new Date(startOfToday.getTime() - 30 * DAY_MS)) return 'Previous 30 days';
  return 'Older';
}

/** A past moment as its day ("Today", "Yesterday", "Mon 14 Dec") and its time. */
export function formatDayTime(iso: string, now: Date = new Date()): { day: string; time: string } {
  const date = new Date(iso);
  const group = groupForDate(iso, now);
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return {
    day:
      group === 'Today' || group === 'Yesterday'
        ? group
        : date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year }).replace(',', ''),
    time: date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
  };
}

const AGO_STEPS: [limitMs: number, unitMs: number, unit: string][] = [
  [HOUR_MS, MINUTE_MS, 'minute'],
  [DAY_MS, HOUR_MS, 'hour'],
  [7 * DAY_MS, DAY_MS, 'day'],
  [30 * DAY_MS, 7 * DAY_MS, 'week'],
  [365 * DAY_MS, 30 * DAY_MS, 'month'],
  [Infinity, 365 * DAY_MS, 'year'],
];

/** How long ago, in words: "just now", "2 days ago", "1 month ago". */
export function formatAgo(iso: string, now: Date = new Date()): string {
  const diff = now.getTime() - new Date(iso).getTime();
  if (diff < MINUTE_MS) return 'just now';
  const [, unitMs, unit] = AGO_STEPS.find(([limitMs]) => diff < limitMs) ?? [0, DAY_MS, 'day'];
  const count = Math.floor(diff / unitMs);
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** A calendar date ("YYYY-MM-DD") as "31 December 2027". Local noon, so no timezone moves it a day. */
export function formatCalendarDay(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Today as "YYYY-MM-DD" in local time, to compare with calendar dates. */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A moment to come, on a zone's clock (the device's without one): "Fri 18 Dec, 17:00". */
export function formatMoment(moment: Date | string, timeZone?: string): string {
  return new Date(moment)
    .toLocaleString('en-GB', {
      ...(timeZone ? { timeZone } : {}),
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
    .replace(/^(\w+),/, '$1');
}

/** A time zone by its city: "Prague", "New York". */
export function zoneCity(timeZone: string): string {
  return timeZone.split('/').pop()?.replaceAll('_', ' ') ?? timeZone;
}

/** A calendar date ("YYYY-MM-DD") as "16 Dec". */
export function formatDay(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A month (1 to 12) by its name. */
export function monthName(month: number): string {
  return new Date(2000, month - 1, 1).toLocaleDateString('en-GB', { month: 'long' });
}

/** The month up to today: "1–16 December 2026". */
export function monthSoFar(now: Date = new Date()): string {
  const day = now.getDate();
  return `${day === 1 ? '1' : `1–${day}`} ${monthName(now.getMonth() + 1)} ${now.getFullYear()}`;
}
