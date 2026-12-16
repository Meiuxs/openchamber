import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application, Request } from '../shared/http-contracts.js';
import { registerDbTestRoutes } from './db-test-routes.js';

const resolveOptionalProjectDirectory = async (req: Request) => {
  const raw = req.get('x-opencode-directory');
  if (!raw) return { directory: null, error: null };
  let value = raw;
  if (req.get('x-opencode-directory-encoding') === 'uri') {
    try { value = decodeURIComponent(raw); } catch { return { directory: null, error: 'Invalid directory encoding' }; }
  }
  if (!path.isAbsolute(value)) return { directory: null, error: 'A valid project directory is required' };
  try {
    const info = await stat(value);
    if (!info.isDirectory()) return { directory: null, error: 'Specified path is not a directory' };
    return { directory: await realpath(value), error: null };
  } catch {
    return { directory: null, error: 'Directory not found' };
  }
};

const enabled = process.env.OPENCHAMBER_DB_E2E === '1';
const e2e = enabled ? test : test.skip;
const TIMEOUT = 240_000;

const executeResponseSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  statements: z.array(z.object({
    rows: z.array(z.record(z.string(), z.json())).default([]),
    count: z.number().optional(),
  })).optional(),
});

let directory = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

const configPathOf = () => path.join(directory, '.opencode', 'dbhub', 'dbhub-e2e.toml');

const writeBinding = async (readonly: boolean): Promise<void> => {
  const dbPath = path.join(directory, 'e2e.db').replace(/\\/g, '/');
  const toml = [
    '[[sources]]',
    'id = "default"',
    `dsn = "sqlite:///${dbPath}"`,
    '',
    '[[tools]]',
    'name = "execute_sql"',
    'source = "default"',
    `readonly = ${readonly ? 'true' : 'false'}`,
    '',
  ].join('\n');
  await writeFile(configPathOf(), toml, 'utf8');
};

const execute = async (sql: string, alias = 'e2e') => {
  const response = await fetch(`${base}/api/db/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-opencode-directory': directory },
    body: JSON.stringify({ alias, sql, dbhubVersion: 'latest' }),
  });
  return { status: response.status, body: executeResponseSchema.parse(await response.json()) };
};

beforeAll(async () => {
  if (!enabled) return;
  directory = await mkdtemp(path.join(os.tmpdir(), 'openchamber-db-e2e-'));
  await mkdir(path.join(directory, '.opencode', 'dbhub'), { recursive: true });
  await writeBinding(false);
  const app: Application = express();
  registerDbTestRoutes(app, { resolveOptionalProjectDirectory });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = z.object({ port: z.number() }).safeParse(server.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  if (!directory) return;
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
});

e2e('runs a SELECT against a real dbhub and SQLite file', async () => {
  const { status, body } = await execute('SELECT 1 AS n');
  expect(status).toBe(200);
  expect(body.ok).toBe(true);
  expect(body.statements?.[0]?.rows[0]?.n).toBe(1);
  expect(body.statements?.[0]?.count).toBe(1);
}, TIMEOUT);

e2e('runs several statements in one call and returns each result', async () => {
  const { status, body } = await execute(
    'CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1); SELECT count(*) AS c FROM t;',
  );
  expect(status).toBe(200);
  expect(body.ok).toBe(true);
  expect(body.statements).toHaveLength(3);
  expect(body.statements?.[2]?.rows[0]?.c).toBe(1);
}, TIMEOUT);

e2e('a read-only binding rejects a write with READONLY_VIOLATION', async () => {
  await writeBinding(true);
  const { status, body } = await execute('INSERT INTO t VALUES (2)');
  expect(status).toBe(200);
  expect(body.ok).toBe(false);
  expect(body.code).toBe('READONLY_VIOLATION');
}, TIMEOUT);

e2e('an unknown binding is rejected before a process starts', async () => {
  const { status, body } = await execute('SELECT 1', 'missing');
  expect(status).toBe(400);
  expect(String(body.error)).toContain('does not exist');
}, TIMEOUT);

e2e('resolves a shared pointer entry through its --config', async () => {
  const sharedName = 'e2e-shared';
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'openchamber-db-e2e-data-'));
  const sharedDir = path.join(dataDir, 'dbhub-shared');
  await mkdir(sharedDir, { recursive: true });
  const sharedConfig = path.join(sharedDir, `${sharedName}.readonly.toml`);
  await writeFile(sharedConfig, await (await import('node:fs/promises')).readFile(configPathOf(), 'utf8'), 'utf8');
  const previous = process.env.OPENCHAMBER_DATA_DIR;
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  try {
    await writeFile(path.join(directory, '.opencode', 'opencode.json'), JSON.stringify({
      mcp: {
        servers: {
          [`dbhub-${sharedName}`]: {
            type: 'local',
            command: ['npx', '-y', '@bytebase/dbhub', '--config', sharedConfig, '--transport', 'stdio'],
            environment: { OPENCHAMBER_DB_SHARED: sharedName, OPENCHAMBER_DB_READONLY: '1' },
          },
        },
      },
    }), 'utf8');
    const { status, body } = await execute('SELECT 1 AS n', sharedName);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.statements?.[0]?.rows[0]?.n).toBe(1);
  } finally {
    if (previous === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previous;
    await rm(dataDir, { recursive: true, force: true });
  }
}, TIMEOUT);
