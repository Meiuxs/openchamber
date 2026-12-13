type ForkRelativeTime =
  | { key: 'common.relative.justNow' }
  | {
    key:
      | 'common.relative.minutesAgoShort'
      | 'common.relative.hoursAgoShort'
      | 'common.relative.daysAgoShort'
      | 'common.relative.weeksAgoShort'
      | 'common.relative.yearsAgoShort';
    count: number;
  };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const YEAR = 365 * DAY;

export const forkRelativeTimeOf = (at: number, now: number): ForkRelativeTime | null => {
  if (!Number.isFinite(at)) return null;
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return { key: 'common.relative.justNow' };
  if (elapsed < HOUR) return { key: 'common.relative.minutesAgoShort', count: Math.floor(elapsed / MINUTE) };
  if (elapsed < DAY) return { key: 'common.relative.hoursAgoShort', count: Math.floor(elapsed / HOUR) };
  if (elapsed < WEEK) return { key: 'common.relative.daysAgoShort', count: Math.floor(elapsed / DAY) };
  if (elapsed < YEAR) return { key: 'common.relative.weeksAgoShort', count: Math.floor(elapsed / WEEK) };
  return { key: 'common.relative.yearsAgoShort', count: Math.floor(elapsed / YEAR) };
};
