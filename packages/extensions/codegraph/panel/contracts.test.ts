import { describe, expect, test } from 'bun:test';

import { createLatestOnly, errorFailure, errorMessage } from './contracts';

describe('errorMessage', () => {
  test('reads the message out of a failure body', () => {
    expect(errorMessage(JSON.stringify({ ok: false, error: { code: 'bad', message: 'query is required' } }))).toBe('query is required');
  });

  test('returns null for malformed JSON instead of throwing', () => {
    expect(errorMessage('<html>gateway error</html>')).toBeNull();
    expect(errorMessage(null)).toBeNull();
  });
});

describe('errorFailure', () => {
  test('keeps the code so the panel can choose its own wording', () => {
    expect(errorFailure(JSON.stringify({ ok: false, error: { code: 'node-unsupported', message: 'Node 26' } })))
      .toEqual({ code: 'node-unsupported', message: 'Node 26' });
    expect(errorFailure(null)).toBeNull();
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
