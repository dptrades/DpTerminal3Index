import { describe, expect, it } from 'vitest';
import {
  getLastMarketCloseTimestamp,
  isCacheStaleOffHours,
  isMarketHoliday,
} from '@/lib/refresh-utils';
import { calculateNextOpen, getMarketStatus } from '@/lib/market';

describe('isMarketHoliday', () => {
  it('calculates Memorial Day as strictly the last Monday of May (including 5-Monday Mays like 2027)', () => {
    // May 2027 has Mondays on May 3, 10, 17, 24, 31 — Memorial Day is May 31, NOT May 24
    expect(isMarketHoliday(new Date(2027, 4, 24))).toBe(false);
    expect(isMarketHoliday(new Date(2027, 4, 31))).toBe(true);
    // May 2026 Memorial Day is May 25
    expect(isMarketHoliday(new Date(2026, 4, 25))).toBe(true);
  });

  it('handles New Year observed on Dec 31 Friday when Jan 1 falls on Saturday (2028 -> Dec 31, 2027)', () => {
    expect(isMarketHoliday(new Date(2027, 11, 31))).toBe(true);
    expect(isMarketHoliday(new Date(2026, 11, 31))).toBe(false); // Thursday in 2026
  });

  it('handles Good Friday across multiple years and observed July 4th', () => {
    expect(isMarketHoliday(new Date(2026, 3, 3))).toBe(true);  // Good Friday 2026
    expect(isMarketHoliday(new Date(2027, 2, 26))).toBe(true); // Good Friday 2027
    expect(isMarketHoliday(new Date(2026, 6, 3))).toBe(true);  // July 4 observed Friday
    expect(isMarketHoliday(new Date(2026, 0, 19))).toBe(true); // MLK Day 2026
    expect(isMarketHoliday(new Date(2026, 1, 16))).toBe(true); // Presidents Day 2026
    expect(isMarketHoliday(new Date(2026, 8, 7))).toBe(true);  // Labor Day 2026
    expect(isMarketHoliday(new Date(2026, 10, 26))).toBe(true); // Thanksgiving 2026
  });
});

describe('getMarketStatus & calculateNextOpen', () => {
  it('returns today as nextOpen during pre-market on a normal weekday', () => {
    // Wednesday 2026-06-10 08:00 ET (EDT = UTC-4 -> 12:00Z)
    const preMarketUtc = new Date('2026-06-10T12:00:00Z');
    const status = getMarketStatus(preMarketUtc);
    expect(status.session).toBe('PRE');
    expect(status.isOpen).toBe(false);
    expect(status.nextOpen).toContain('Jun 10');
  });

  it('identifies regular hours and advances past weekends cleanly', () => {
    // Wednesday 2026-06-10 11:00 ET (15:00Z)
    const regUtc = new Date('2026-06-10T15:00:00Z');
    expect(getMarketStatus(regUtc).session).toBe('REG');
    expect(getMarketStatus(regUtc).isOpen).toBe(true);

    // Saturday 2026-06-13 12:00 ET -> next open Monday Jun 15
    const satEst = new Date(2026, 5, 13, 12, 0, 0);
    expect(calculateNextOpen(satEst)).toContain('Jun 15');
  });
});

describe('getLastMarketCloseTimestamp & isCacheStaleOffHours', () => {
  it('resolves today 16:00 ET after market close on a trading weekday (EDT)', () => {
    // Wed 2026-06-10 20:00 ET (EDT = UTC-4 -> 2026-06-11T00:00:00Z)
    const now = new Date('2026-06-11T00:00:00Z');
    const lastClose = getLastMarketCloseTimestamp(now);
    expect(new Date(lastClose).toISOString()).toBe('2026-06-10T20:00:00.000Z');
  });

  it('resolves previous trading day 16:00 ET during pre-market on a weekday (EST)', () => {
    // Wed 2026-01-14 08:00 ET (EST = UTC-5 -> 2026-01-14T13:00:00Z) -> Tue 2026-01-13 16:00 EST (21:00Z)
    const now = new Date('2026-01-14T13:00:00Z');
    const lastClose = getLastMarketCloseTimestamp(now);
    expect(new Date(lastClose).toISOString()).toBe('2026-01-13T21:00:00.000Z');
  });

  it('resolves Friday 16:00 ET over the weekend and after Monday market holidays', () => {
    // Sun 2026-06-14 12:00 ET -> Fri 2026-06-12 16:00 EDT (20:00Z)
    expect(new Date(getLastMarketCloseTimestamp(new Date('2026-06-14T16:00:00Z'))).toISOString()).toBe(
      '2026-06-12T20:00:00.000Z'
    );

    // Memorial Day Mon 2026-05-25 18:00 ET -> Fri 2026-05-22 16:00 EDT (20:00Z)
    expect(new Date(getLastMarketCloseTimestamp(new Date('2026-05-25T22:00:00Z'))).toISOString()).toBe(
      '2026-05-22T20:00:00.000Z'
    );
  });

  it('distinguishes post-close fresh caches from pre-close or multi-day stale caches', () => {
    const sunday = new Date('2026-06-14T16:00:00Z');
    const fridayClose = Date.parse('2026-06-12T20:00:00.000Z');

    expect(isCacheStaleOffHours(fridayClose - 60_000, sunday)).toBe(true);
    expect(isCacheStaleOffHours(fridayClose + 60_000, sunday)).toBe(false);
    expect(isCacheStaleOffHours(Date.parse('2026-06-01T20:00:00.000Z'), sunday)).toBe(true);
    expect(isCacheStaleOffHours(0, sunday)).toBe(true);
  });
});
