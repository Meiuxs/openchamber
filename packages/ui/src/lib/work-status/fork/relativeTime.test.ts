import { describe, expect, test } from 'bun:test';

import { forkRelativeTimeOf } from './relativeTime';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const ago = (ms: number) => NOW - ms;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

describe('relative commit time', () => {
  test('reports the coarsest whole unit that fits', () => {
    expect(forkRelativeTimeOf(ago(5 * SECOND), NOW)).toEqual({ key: 'common.relative.justNow' });
    expect(forkRelativeTimeOf(ago(3 * MINUTE), NOW)).toEqual({ key: 'common.relative.minutesAgoShort', count: 3 });
    expect(forkRelativeTimeOf(ago(5 * HOUR), NOW)).toEqual({ key: 'common.relative.hoursAgoShort', count: 5 });
    expect(forkRelativeTimeOf(ago(2 * DAY + 5 * HOUR), NOW)).toEqual({ key: 'common.relative.daysAgoShort', count: 2 });
    expect(forkRelativeTimeOf(ago(3 * WEEK), NOW)).toEqual({ key: 'common.relative.weeksAgoShort', count: 3 });
    expect(forkRelativeTimeOf(ago(800 * DAY), NOW)).toEqual({ key: 'common.relative.yearsAgoShort', count: 2 });
  });

  test('never reports a negative age for a clock that runs behind', () => {
    expect(forkRelativeTimeOf(NOW + MINUTE, NOW)).toEqual({ key: 'common.relative.justNow' });
  });

  test('reports nothing for a date that cannot be read', () => {
    expect(forkRelativeTimeOf(Number.NaN, NOW)).toBeNull();
  });
});
