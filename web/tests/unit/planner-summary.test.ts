import { describe, expect, it } from 'vitest';
import { agendaNote } from '@/utils/planner-summary';
import type { PlannerDashboard } from '@/types/api';

const event = (summary: string, start: string | null, end: string | null, allDay = false): object => ({
  summary,
  start,
  end,
  is_all_day: allDay,
});
const days = (...perDay: object[][]): PlannerDashboard =>
  ({ days: perDay.map((events) => ({ events })) }) as unknown as PlannerDashboard;
const now = new Date('2026-12-16T17:06:00');

describe('agendaNote', () => {
  it('is empty without data or events', () => {
    expect(agendaNote(null, now)).toBeNull();
    expect(agendaNote(days([]), now)).toBeNull();
  });

  it('prefers the event going on over the next one', () => {
    const note = agendaNote(
      days([event('Later', '2026-12-16T19:00:00', '2026-12-16T20:00:00'), event('Swim', '2026-12-16T17:00:00', '2026-12-16T18:00:00')]),
      now
    );
    expect(note).toEqual({ kind: 'now', title: 'Swim', until: new Date('2026-12-16T18:00:00') });
  });

  it('an event ending this minute is over', () => {
    expect(agendaNote(days([event('Done', '2026-12-16T16:00:00', '2026-12-16T17:06:00')]), now)).toBeNull();
  });

  it('only looks ahead to the end of today, and skips all-day events', () => {
    const tomorrow = [event('Tomorrow', '2026-12-17T08:00:00', '2026-12-17T09:00:00')];
    expect(agendaNote(days([event('Holiday', null, null, true)], tomorrow), now)).toBeNull();
    expect(agendaNote(days([event('Call', '2026-12-16T21:00:00', '2026-12-16T21:30:00')], tomorrow), now)).toEqual({
      kind: 'next',
      at: new Date('2026-12-16T21:00:00'),
    });
  });
});
