import { describe, it, expect } from 'vitest';
import { dayKey, isTodayAt, isYesterdayAt, longDay, shortDate } from '../../../web/src/next/dates';

describe('dates', () => {
  const d = new Date(2026, 11, 17, 9, 5);
  it('formats like the old date-fns patterns', () => {
    expect(dayKey(d)).toBe('2026-12-17');
    expect(shortDate(d)).toBe('Dec 17');
    expect(longDay(d)).toBe('Thursday 17 December');
  });
  it('knows today and yesterday across a month edge', () => {
    const now = new Date(2027, 0, 1, 0, 30);
    expect(isTodayAt(new Date(2027, 0, 1, 23, 0), now)).toBe(true);
    expect(isYesterdayAt(new Date(2026, 11, 31, 1, 0), now)).toBe(true);
    expect(isYesterdayAt(new Date(2026, 11, 30), now)).toBe(false);
  });
});
