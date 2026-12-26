import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import {
  buildChildEnv,
  createUtf8LineReader,
  packageSpecFor,
  planDbhubLaunch,
  runDbhubSession,
} from './dbhub-session.js';

test('empty defaults to the pinned version; explicit latest stays unpinned', () => {
  expect(packageSpecFor('')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.2.0' });
  expect(packageSpecFor('latest')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(packageSpecFor('2.1.0')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0' });
  expect(packageSpecFor('2.1.0-beta.1')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0-beta.1' });
});

test('an unexpected version is rejected', () => {
  const result = packageSpecFor('2.1; rm -rf /');
  expect(result.ok).toBe(false);
});

test('a resolved executable runs dbhub directly without npx or a package spec', () => {
  const plan = planDbhubLaunch({
    packageSpec: '@bytebase/dbhub@2.2.0',
    configPath: '/tmp/dbhub.toml',
    executable: '/data/tools/dbhub/2.2.0/node_modules/.bin/dbhub',
  });
  expect(plan).toEqual({
    kind: 'executable',
    executable: '/data/tools/dbhub/2.2.0/node_modules/.bin/dbhub',
    args: ['--config', '/tmp/dbhub.toml', '--transport', 'stdio'],
  });
  expect(plan.args).not.toContain('-y');
  expect(plan.args).not.toContain('@bytebase/dbhub@2.2.0');
});

test('without a local executable the npx launch keeps the package spec arguments', () => {
  const plan = planDbhubLaunch({
    packageSpec: '@bytebase/dbhub@2.1.0',
    configPath: '/tmp/dbhub.toml',
  });
  expect(plan).toEqual({
    kind: 'npx',
    executable: null,
    args: ['-y', '@bytebase/dbhub@2.1.0', '--config', '/tmp/dbhub.toml', '--transport', 'stdio'],
  });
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

test('the child environment keeps runtime entries and drops unrelated variables', () => {
  const previousSecret = process.env.OPENCHAMBER_TEST_SECRET_TOKEN;
  const previousAgent = process.env.SSH_AUTH_SOCK;
  const previousCa = process.env.NODE_EXTRA_CA_CERTS;
  process.env.OPENCHAMBER_TEST_SECRET_TOKEN = 'session-secret-1';
  process.env.SSH_AUTH_SOCK = '/tmp/agent.sock';
  process.env.NODE_EXTRA_CA_CERTS = '/tmp/ca.pem';
  try {
    const env = buildChildEnv({ OPENCHAMBER_DB_DSN: 'postgresql://u:p@h/db' });
    expect(env.OPENCHAMBER_DB_DSN).toBe('postgresql://u:p@h/db');
    expect(env.OPENCHAMBER_TEST_SECRET_TOKEN).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent.sock');
    expect(env.NODE_EXTRA_CA_CERTS).toBe('/tmp/ca.pem');
  } finally {
    if (previousSecret === undefined) delete process.env.OPENCHAMBER_TEST_SECRET_TOKEN;
    else process.env.OPENCHAMBER_TEST_SECRET_TOKEN = previousSecret;
    if (previousAgent === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = previousAgent;
    if (previousCa === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = previousCa;
  }
});

test('an aborted signal ends the session without spawning', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await runDbhubSession(
    {
      configPath: 'does-not-exist.toml',
      packageSpec: '@bytebase/dbhub',
      timeoutMs: 3000,
      maxStdoutBytes: 4096,
      signal: controller.signal,
    },
    async () => 'never',
  );
  expect(result).toEqual({ ok: false, error: 'aborted' });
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
