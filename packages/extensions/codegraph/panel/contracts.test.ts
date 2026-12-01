import { describe, expect, test } from 'bun:test';

import { createLatestOnly, errorMessage } from './contracts';

describe('errorMessage', () => {
  test('reads the message out of a failure body', () => {
    expect(errorMessage(JSON.stringify({ ok: false, error: { code: 'bad', message: 'query is required' } }))).toBe('query is required');
  });

  test('returns null for malformed JSON instead of throwing', () => {
    expect(errorMessage('<html>gateway error</html>')).toBeNull();
    expect(errorMessage(null)).toBeNull();
  });
});

describe('createLatestOnly', () => {
  test('keeps only the newest run current', () => {
    const latest = createLatestOnly();
    const first = latest.start();
    const second = latest.start();

    expect(latest.isCurrent(first)).toBe(false);
    expect(latest.isCurrent(second)).toBe(true);
  });
});
