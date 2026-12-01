import { expect, test } from 'vitest';

import { packageSpecFor } from './dbhub-session.js';

test('latest and pinned versions map to an npx package spec', () => {
  expect(packageSpecFor('')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(packageSpecFor('latest')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(packageSpecFor('2.1.0')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0' });
  expect(packageSpecFor('2.1.0-beta.1')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0-beta.1' });
});

test('an unexpected version is rejected', () => {
  const result = packageSpecFor('2.1; rm -rf /');
  expect(result.ok).toBe(false);
});
