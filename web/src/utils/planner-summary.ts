/**
 * Today's calendar in one phrase, for the new-chat page.
 */
import type { PlannerDashboard } from '../types/api';

export type AgendaNote = { kind: 'now'; title: string; until: Date } | { kind: 'next'; at: Date };

/** The event going on now, or the next one to start today; null when neither. */
export function agendaNote(dashboard: PlannerDashboard | null, now: Date): AgendaNote | null {
  const events = (dashboard?.days ?? [])
    .flatMap((day) => day.events)
    .filter((event) => !event.is_all_day && event.start && event.end)
    .map((event) => ({ title: event.summary, start: new Date(event.start ?? ''), end: new Date(event.end ?? '') }))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const current = events.filter((event) => event.start <= now && now < event.end).at(-1);
  if (current) return { kind: 'now', title: current.title, until: current.end };
  const next = events.find((event) => event.start > now && event.start.toDateString() === now.toDateString());
  return next ? { kind: 'next', at: next.start } : null;
}

/** "17:00", on the reader's own clock. */
export function clockTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
