import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { classifyProbeFailure, probeBinding } from './probe.js';
import type { ResolvedDbBinding } from './types.js';

const bindingOf = (overrides: Partial<ResolvedDbBinding> = {}): ResolvedDbBinding => ({
  bindingId: 'dbh_a1b2c3d4',
  alias: 'orders',
  engine: 'postgresql',
  host: 'db.internal',
  port: '5432',
  database: 'orders',
  username: 'svc_agent',
  password: 'probe-secret-1',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  shared: false,
  sharedSlug: null,
  directory: '',
  ...overrides,
});

test('startup failures are not mistaken for connection failures', () => {
  expect(classifyProbeFailure('Could not locate npx on PATH. Install Node.js.')).toBe('startup');
  expect(classifyProbeFailure('npm error code ECONNREFUSED while fetching')).toBe('startup');
  expect(classifyProbeFailure('dbhub exited before answering')).toBe('startup');
});

test('connection and authentication failures classify as connection', () => {
  expect(classifyProbeFailure('connect ECONNREFUSED 10.0.0.9:3306')).toBe('connection');
  expect(classifyProbeFailure("Access denied for user 'app'@'10.1.1.1'")).toBe('connection');
  expect(classifyProbeFailure('Failed to connect to database')).toBe('connection');
  expect(classifyProbeFailure('self-signed certificate in chain')).toBe('connection');
});

test('SSH tunnel failures classify as connection', () => {
  expect(classifyProbeFailure('All configured authentication methods failed')).toBe('connection');
  expect(classifyProbeFailure('ssh: handshake failed: unable to authenticate')).toBe('connection');
});

test('probe timeouts and configuration errors classify distinctly', () => {
  expect(classifyProbeFailure('SQL execution timed out', 'SQL execution timed out')).toBe('timeout');
  expect(classifyProbeFailure('The database request was cancelled')).toBe('timeout');
  expect(classifyProbeFailure('operation timed out after 25000ms')).toBe('timeout');
  expect(classifyProbeFailure('Invalid dbhub configuration file')).toBe('config');
  expect(classifyProbeFailure('The database binding is missing a stored secret')).toBe('config');
});

test('an unsupported dbhub version fails as a config probe without spawning', async () => {
  const result = await probeBinding({ binding: bindingOf({ dbhubVersion: '0.9.0' }) });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe('config');
  expect(result.error).toMatch(/1\.0\.0/);

  const invalid = await probeBinding({ binding: bindingOf({ dbhubVersion: 'latest; rm -rf /' }) });
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) expect(invalid.kind).toBe('config');
});

test('SQLite rejects account credentials as a config error', async () => {
  const result = await probeBinding({
    binding: bindingOf({ engine: 'sqlite', database: 'orders.db', username: 'app' }),
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe('config');
  expect(result.error).toMatch(/SQLite/);
});

test('a probe failure reports a scrubbed diagnostic without leaking the secret', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'oc-probe-data-'));
  const emptyPath = await mkdtemp(path.join(os.tmpdir(), 'oc-probe-no-npx-'));
  const previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  const previousPath = process.env.PATH;
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  process.env.PATH = emptyPath;
  const secret = 'probe-secret-1';
  try {
    const result = await probeBinding({
      binding: bindingOf({ password: secret }),
      timeoutMs: 3000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe('startup');
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain(secret);
    expect((result.error ?? '').length).toBeLessThanOrEqual(600);
    const remaining = await readdir(path.join(dataDir, 'dbhub', 'tmp'));
    expect(remaining.filter((name) => name.endsWith('.toml'))).toEqual([]);
  } finally {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
    process.env.PATH = previousPath;
    await rm(emptyPath, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
});
