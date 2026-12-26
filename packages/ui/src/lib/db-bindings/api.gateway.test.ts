import { describe, expect, test } from 'bun:test';

import { parseDbStatePayload } from './api';

describe('parseDbStatePayload gateway availability', () => {
  test('defaults to available when the server omits gateway', () => {
    const state = parseDbStatePayload({ ok: true, bindings: [] });
    expect(state?.gateway).toEqual({ available: true });
  });

  test('parses an unavailable runtime with its reason', () => {
    const state = parseDbStatePayload({
      ok: true,
      bindings: [],
      gateway: { available: false, reason: 'external OpenCode' },
    });
    expect(state?.gateway).toEqual({ available: false, reason: 'external OpenCode' });
  });
});
