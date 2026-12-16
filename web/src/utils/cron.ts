/**
 * Cron schedules in the browser: check one, say it in words, read one from
 * words ("Friday at 17:00"), and find when it next runs in a time zone.
 * Times the words cannot express go to the server (api/assist.ts).
 */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_MS = 86_400_000;
/** How far ahead to look: a 29 February is at most eight years away */
const SEARCH_DAYS = 366 * 8;

interface CronFields {
  minutes: number[];
  hours: number[];
  days: number[];
  months: number[];
  weekdays: number[];
  /** Cron's own rule: with both day fields set, either one matching is enough */
  eitherDay: boolean;
}

/** One field as its values in order, or null when it is not valid. */
function parseField(field: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const [, first, last, every] = match;
    const step = every === undefined ? 1 : Number(every);
    const from = first === undefined ? min : Number(first);
    const to = last !== undefined ? Number(last) : first === undefined || every !== undefined ? max : from;
    if (step < 1 || from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function parseCron(cron: string): CronFields | null {
  const [minute, hour, day, month, weekday, ...rest] = cron.trim().split(/\s+/);
  if (minute === undefined || hour === undefined || day === undefined || month === undefined || weekday === undefined || rest.length) return null;
  const minutes = parseField(minute, 0, 59);
  const hours = parseField(hour, 0, 23);
  const days = parseField(day, 1, 31);
  const months = parseField(month, 1, 12);
  const weekdays = parseField(weekday, 0, 7); // 7 is Sunday too
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  return { minutes, hours, days, months, weekdays: weekdays.map((d) => d % 7), eitherDay: day !== '*' && weekday !== '*' };
}

export function isValidCron(cron: string): boolean {
  return parseCron(cron) !== null;
}

/** How far the zone's clock is ahead of UTC at an instant. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(instant);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute')) - Math.floor(instant / 60_000) * 60_000;
}

/** The instant a zone's clock shows this time (given as if it were UTC). */
function zonedInstant(wallClock: number, timeZone: string): number {
  const first = wallClock - zoneOffsetMs(wallClock, timeZone);
  return wallClock - zoneOffsetMs(first, timeZone);
}

function runsOn(fields: CronFields, day: Date): boolean {
  if (!fields.months.includes(day.getUTCMonth() + 1)) return false;
  const date = fields.days.includes(day.getUTCDate());
  const weekday = fields.weekdays.includes(day.getUTCDay());
  return fields.eitherDay ? date || weekday : date && weekday;
}

/** When the schedule next runs; null when it never does (30 February) or is not valid. */
export function nextCronRun(cron: string, timeZone: string, now: Date = new Date()): Date | null {
  const fields = parseCron(cron);
  if (!fields) return null;
  const wallNow = now.getTime() + zoneOffsetMs(now.getTime(), timeZone);
  const today = Math.floor(wallNow / DAY_MS) * DAY_MS;
  for (let offset = 0; offset <= SEARCH_DAYS; offset++) {
    const day = today + offset * DAY_MS;
    if (!runsOn(fields, new Date(day))) continue;
    const times = fields.hours.flatMap((hour) => fields.minutes.map((minute) => hour * 60 + minute));
    const next = times.map((time) => zonedInstant(day + time * 60_000, timeZone)).find((instant) => instant > now.getTime());
    if (next !== undefined) return new Date(next);
  }
  return null;
}

/** One time of day on every day or on some weekdays: what the simple fields can show. */
export interface SimpleSchedule {
  time: string;
  /** null: every day */
  weekdays: number[] | null;
}

export function simpleSchedule(cron: string): SimpleSchedule | null {
  const fields = parseCron(cron);
  const [, , day, month, weekday] = cron.trim().split(/\s+/);
  const hour = fields?.hours[0];
  const minute = fields?.minutes[0];
  if (!fields || hour === undefined || minute === undefined || day !== '*' || month !== '*') return null;
  if (fields.hours.length !== 1 || fields.minutes.length !== 1) return null;
  return { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, weekdays: weekday === '*' ? null : fields.weekdays };
}

export function toCron({ time, weekdays }: SimpleSchedule): string {
  const [hour, minute] = time.split(':').map(Number);
  // The form the server has words for
  const days = weekdays?.join(',').replace('1,2,3,4,5', '1-5') ?? '*';
  return `${minute} ${hour} * * ${days}`;
}

/** The schedule in the words parseScheduleText reads, or the cron itself. */
export function describeCron(cron: string): string {
  const simple = simpleSchedule(cron);
  if (!simple) return cron;
  const { time, weekdays } = simple;
  if (!weekdays) return `Every day at ${time}`;
  const key = [...weekdays].sort().join(',');
  if (key === '1,2,3,4,5') return `Weekdays at ${time}`;
  if (key === '0,6') return `Weekends at ${time}`;
  return `${weekdays.map((d) => DAY_NAMES[d]).join(' and ')} at ${time}`;
}

function parseDays(text: string): number[] | null | undefined {
  if (/^(day|daily)$/.test(text)) return null;
  if (/^weekdays?$/.test(text)) return [1, 2, 3, 4, 5];
  if (/^weekends?$/.test(text)) return [0, 6];
  const days = text.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((name) =>
    name.length < 3 ? -1 : DAY_NAMES.findIndex((day) => day.toLowerCase().startsWith(name.replace(/s$/, '')))
  );
  return days.includes(-1) ? undefined : days;
}

/** A cron read from words ("every weekday at 9", "Friday at 17:00") or typed as one; null when not understood. */
export function parseScheduleText(text: string): string | null {
  const input = text.trim().toLowerCase();
  if (isValidCron(input)) return input;
  const match = /^(?:every\s+|on\s+)?(.+?)\s+(?:at\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/.exec(input);
  if (!match) return null;
  const [, dayText = '', hourText, minuteText = '0', half] = match;
  const weekdays = parseDays(dayText);
  let hour = Number(hourText);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'pm' ? 12 : 0);
  }
  if (weekdays === undefined || hour > 23 || Number(minuteText) > 59) return null;
  return toCron({ time: `${hour}:${minuteText}`, weekdays });
}
