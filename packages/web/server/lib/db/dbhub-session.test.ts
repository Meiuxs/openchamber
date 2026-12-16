import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { createUtf8LineReader, packageSpecFor, runDbhubSession } from './dbhub-session.js';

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

test('utf-8 lines split across chunks decode without corruption', () => {
  const reader = createUtf8LineReader(4096);
  const line = JSON.stringify({ id: 1, result: { name: 'dbhub-é🚀' } });
  const bytes = Buffer.from(`${line}\n`, 'utf8');
  const cut = bytes.indexOf(0xc3) + 1;
  expect(reader.push(bytes.subarray(0, cut))).toEqual({ overflow: false, lines: [] });
  expect(reader.push(bytes.subarray(cut))).toEqual({ overflow: false, lines: [line] });
});

test('a reader reports overflow before splitting oversized output', () => {
  const reader = createUtf8LineReader(8);
  expect(reader.push(Buffer.from('123456789\n'))).toEqual({ overflow: true, lines: [] });
});

test('a missing npx executable fails the session instead of hanging', async () => {
  const empty = await mkdtemp(path.join(os.tmpdir(), 'oc-no-npx-'));
  const previousPath = process.env.PATH;
  process.env.PATH = empty;
  try {
    const result = await runDbhubSession(
      {
        configPath: path.join(empty, 'dbhub.toml'),
        packageSpec: '@bytebase/dbhub',
        timeoutMs: 3000,
        maxStdoutBytes: 4096,
      },
      async () => 'never',
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/npx|ENOENT/i);
  } finally {
    process.env.PATH = previousPath;
    await rm(empty, { recursive: true, force: true });
  }
});
