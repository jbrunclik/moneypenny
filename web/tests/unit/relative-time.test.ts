/**
 * Unit tests for relative-time formatting and date grouping.
 */
import { describe, it, expect } from 'vitest';
import { formatAgo, formatCalendarDay, formatMoment,
  monthSoFar, formatRelativeTime, groupForDate, localToday, zoneCity } from '@/utils/relative-time';

const NOW = new Date('2026-08-18T12:00:00Z');

describe('formatRelativeTime', () => {
  it.each([
    ['2026-08-18T11:59:40Z', 'now'],
    ['2026-08-18T11:55:00Z', '5m'],
    ['2026-08-18T09:00:00Z', '3h'],
    ['2026-08-16T12:00:00Z', '2d'],
    ['2026-07-28T12:00:00Z', '3w'],
    ['2026-04-18T12:00:00Z', '4mo'],
    ['2025-08-01T12:00:00Z', '1y'],
  ])('%s -> %s', (iso, expected) => {
    expect(formatRelativeTime(iso, NOW)).toBe(expected);
  });
});

describe('groupForDate', () => {
  it.each([
    // Wide margins to stay timezone-safe
    ['2026-08-18T11:00:00Z', 'Today'],
    ['2026-08-17T10:00:00Z', 'Yesterday'],
    ['2026-08-13T12:00:00Z', 'Previous 7 days'],
    ['2026-07-25T12:00:00Z', 'Previous 30 days'],
    ['2026-01-01T12:00:00Z', 'Older'],
  ])('%s -> %s', (iso, expected) => {
    expect(groupForDate(iso, NOW)).toBe(expected);
  });
});

describe('formatAgo', () => {
  it.each([
    ['2026-08-18T11:59:40Z', 'just now'],
    ['2026-08-18T11:58:30Z', '1 minute ago'],
    ['2026-08-18T09:00:00Z', '3 hours ago'],
    ['2026-08-16T12:00:00Z', '2 days ago'],
    ['2026-08-11T12:00:00Z', '1 week ago'],
    ['2026-07-28T12:00:00Z', '3 weeks ago'],
    ['2026-04-18T12:00:00Z', '4 months ago'],
    ['2025-08-01T12:00:00Z', '1 year ago'],
  ])('%s -> %s', (iso, expected) => {
    expect(formatAgo(iso, NOW)).toBe(expected);
  });
});

describe('calendar days', () => {
  it('reads a date without moving it across timezones', () => {
    expect(formatCalendarDay('2027-12-31')).toBe('31 December 2027');
  });
  it("gives today's local date, padded", () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('the month so far', () => {
  it('runs from its first day to today', () => {
    expect(monthSoFar(new Date(2026, 11, 16))).toBe('1–16 December 2026');
    expect(monthSoFar(new Date(2026, 0, 1))).toBe('1 January 2026');
  });
});

describe('a moment ahead', () => {
  it('is a day and a time on the given clock', () => {
    const moment = new Date('2026-12-18T16:00:00Z');
    expect(formatMoment(moment, 'Europe/Prague')).toBe('Fri 18 Dec, 17:00');
    expect(formatMoment(moment, 'America/New_York')).toBe('Fri 18 Dec, 11:00');
  });

  it('names a time zone by its city', () => {
    expect(['Europe/Prague', 'America/New_York', 'UTC'].map(zoneCity)).toEqual(['Prague', 'New York', 'UTC']);
  });
});
