/**
 * Cron schedules in the browser: what is valid, the words for one and back,
 * and the next run in the job's own time zone.
 */
import { describe, expect, it } from 'vitest';
import { describeCron, isValidCron, nextCronRun, parseScheduleText, simpleSchedule } from '@/utils/cron';

describe('isValidCron', () => {
  it('takes five fields within their ranges', () => {
    for (const cron of ['0 9 * * *', '*/15 8-18 * * 1-5', '0 12 1-7 * 1', '30 6 29 2 *', '0 9 * * 7', '5 0/6 * * *']) {
      expect(isValidCron(cron), cron).toBe(true);
    }
    for (const cron of ['', '99 * * * *', '0 24 * * *', '0 9 * *', '0 9 * * * *', '0 9 0 * *', '*/0 * * * *', 'a b c d e', '5-2 * * * *']) {
      expect(isValidCron(cron), cron).toBe(false);
    }
  });
});

describe('nextCronRun', () => {
  // Wednesday 16 December 2026, 17:06 in Prague
  const now = new Date('2026-12-16T16:06:00Z');
  const next = (cron: string, zone = 'Europe/Prague', from = now) => nextCronRun(cron, zone, from)?.toISOString();

  it('is the next time the clock shows it in the job’s zone', () => {
    expect(next('30 6 * * *')).toBe('2026-12-17T05:30:00.000Z');
    expect(next('0 18 * * *')).toBe('2026-12-16T17:00:00.000Z');
    expect(next('0 17 * * 5')).toBe('2026-12-18T16:00:00.000Z');
    expect(next('6 17 * * *')).toBe('2026-12-17T16:06:00.000Z'); // this very minute is past
    expect(next('0 9 * * *', 'Asia/Tokyo')).toBe('2026-12-17T00:00:00.000Z');
  });

  it('keeps the hour when the clocks change', () => {
    expect(next('0 9 * * *', 'Europe/Prague', new Date('2027-03-27T12:00:00Z'))).toBe('2027-03-28T07:00:00.000Z');
  });

  it('matches either day field when both are set, and can be never', () => {
    expect(next('0 9 20 * 5')).toBe('2026-12-18T08:00:00.000Z');
    expect(next('0 9 30 2 *')).toBeUndefined();
    expect(next('0 9 29 2 *')).toBe('2028-02-29T08:00:00.000Z');
  });
});

describe('words', () => {
  it('reads days and times', () => {
    expect(parseScheduleText('Friday at 17:00')).toBe('0 17 * * 5');
    expect(parseScheduleText('every day at 6:30')).toBe('30 6 * * *');
    expect(parseScheduleText('weekdays at 9am')).toBe('0 9 * * 1-5');
    expect(parseScheduleText('Mon, Wed and Fri at 7.15 pm')).toBe('15 19 * * 1,3,5');
    expect(parseScheduleText('0 9 1 * *')).toBe('0 9 1 * *');
  });

  it('does not guess', () => {
    for (const text of ['', 'Friday afternoon', 'Friday', 'every other day at 9:00', 'Friday at 25:00', '17:00', 'Friday at 13pm']) {
      expect(parseScheduleText(text), text).toBeNull();
    }
  });

  it('says a schedule so that it reads back the same', () => {
    for (const cron of ['0 9 * * *', '0 17 * * 5', '30 8 * * 1-5', '0 10 * * 0,6', '0 7 * * 1,3', '0 12 1 * *']) {
      expect(parseScheduleText(describeCron(cron)), cron).toBe(cron);
    }
    expect(describeCron('0 9 * * 1-5')).toBe('Weekdays at 09:00');
  });

  it('is simple only with one time of day and no dates', () => {
    expect(simpleSchedule('0 17 * * 5')).toEqual({ time: '17:00', weekdays: [5] });
    expect(simpleSchedule('0 8,20 * * *')).toBeNull();
    expect(simpleSchedule('0 8 1 * *')).toBeNull();
  });
});
