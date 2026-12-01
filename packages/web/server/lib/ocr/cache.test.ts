import { expect, test } from 'vitest';

import { createOcrCache, ocrCacheKey } from './cache.js';

test('returns a cached value until it expires', () => {
  let now = 0;
  const cache = createOcrCache({ maxEntries: 2, ttlMs: 100, now: () => now });
  const key = ocrCacheKey(new Uint8Array([1]), 'image/png', ['eng']);
  cache.set(key, { text: 'hello', engine: 'http', truncated: false });
  expect(cache.get(key)?.text).toBe('hello');
  now = 101;
  expect(cache.get(key)).toBeUndefined();
});

test('evicts the least recently used entry', () => {
  const cache = createOcrCache({ maxEntries: 2, ttlMs: 1000, now: () => 0 });
  cache.set('a', { text: 'a', engine: 'http', truncated: false });
  cache.set('b', { text: 'b', engine: 'http', truncated: false });
  cache.get('a');
  cache.set('c', { text: 'c', engine: 'http', truncated: false });
  expect(cache.get('a')?.text).toBe('a');
  expect(cache.get('b')).toBeUndefined();
});
