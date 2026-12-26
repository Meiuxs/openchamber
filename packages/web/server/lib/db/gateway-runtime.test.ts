import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { JsonObject } from '../shared/json-values.js';
import type { Application } from '../shared/http-contracts.js';
import { createDbhubGatewayRuntime } from './gateway-runtime.js';
import { saveProjectBinding } from './service.js';

let root = '';
let project = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-gw-routes-'));
  project = path.join(root, 'repo');
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(project, '.opencode'), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  const env = { ...process.env, OPENCHAMBER_DATA_DIR: dataDir };
  const saved = await saveProjectBinding({
    directory: project,
    env,
    input: {
      alias: 'orders',
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      username: 'svc',
      password: 'CANARY_GATEWAY_PASS_18',
      sslMode: '',
      readonly: false,
      dbhubVersion: '2.2.0',
    },
  });
  expect(saved.ok).toBe(true);
  const app: Application = express();
  const runtime = createDbhubGatewayRuntime({ instanceDir: path.join(root, 'instance') });
  runtime.registerRoutes(app, express, {
    authorizeRequest: (req) => req.headers.authorization === 'Bearer gateway-test-token',
    resolveSessionDirectory: async () => project,
    readSettings: () => ({ defaultMaxRows: 200 }),
  });
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = z.object({ port: z.number() }).safeParse(instance.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
  const entries = await runtime.pluginEntries();
  expect(entries).toHaveLength(1);
  const source = await readFile(path.join(String(entries[0]), 'index.js'), 'utf8');
  expect(source).toContain('dbhub_list_sources');
  expect(source).not.toContain('CANARY_GATEWAY_PASS_18');
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  delete process.env.OPENCHAMBER_DATA_DIR;
  if (root) await rm(root, { recursive: true, force: true });
});

const post = (route: string, body: JsonObject, authorized = true) => {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (authorized) headers.set('Authorization', 'Bearer gateway-test-token');
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
};

const listPayloadSchema = z.object({ ok: z.boolean().optional(), data: z.object({
  sources: z.array(z.object({ alias: z.string().optional(), endpoint: z.string().optional() })).optional(),
}).optional() });
const outcomeSchema = z.object({ ok: z.boolean().optional(), code: z.string().optional() });
const askSchema = z.object({
  status: z.string().optional(),
  token: z.string().optional(),
  approval: z.object({ action: z.string().optional(), resources: z.array(z.string()).optional() }).optional(),
});

test('gateway routes require the local callback token', async () => {
  const unauthorized = await post('/api/openchamber/dbhub/tool', {
    tool: 'dbhub_list_sources',
    args: {},
    sessionID: 'ses_1',
  }, false);
  expect(unauthorized.status).toBe(401);

  const unauthorizedApproval = await post('/api/openchamber/dbhub/approval', { token: 'x' }, false);
  expect(unauthorizedApproval.status).toBe(401);
});

test('list_sources returns metadata without credentials and rejects malformed bodies', async () => {
  const response = await post('/api/openchamber/dbhub/tool', {
    tool: 'dbhub_list_sources',
    args: {},
    sessionID: 'ses_1',
  });
  expect(response.status).toBe(200);
  const body = listPayloadSchema.parse(await response.json());
  expect(body.ok).toBe(true);
  expect(body.data?.sources?.[0]?.alias).toBe('orders');
  expect(body.data?.sources?.[0]?.endpoint).toBe('db.internal:5432/orders');
  expect(JSON.stringify(body)).not.toContain('CANARY_GATEWAY_PASS_18');

  const malformed = await post('/api/openchamber/dbhub/tool', { tool: 'dbhub_list_sources' });
  expect(malformed.status).toBe(400);
});

test('write requests return an approval prompt and unknown tokens fail closed', async () => {
  const write = await post('/api/openchamber/dbhub/tool', {
    tool: 'dbhub_execute_sql',
    args: { sql: 'UPDATE orders SET x = 1' },
    sessionID: 'ses_1',
  });
  expect(write.status).toBe(200);
  const ask = askSchema.parse(await write.json());
  expect(ask.status).toBe('approval_required');
  expect(ask.approval?.action).toBe('dbhub_execute_sql');
  expect(ask.approval?.resources?.[0]).toContain('orders');
  expect(JSON.stringify(ask)).not.toContain('CANARY_GATEWAY_PASS_18');

  const denied = await post('/api/openchamber/dbhub/approval', { token: ask.token, approved: false, reason: 'denied' });
  expect(denied.status).toBe(200);
  const deniedBody = outcomeSchema.parse(await denied.json());
  expect(deniedBody.ok).toBe(false);
  expect(deniedBody.code).toBe('write_denied');

  const expired = await post('/api/openchamber/dbhub/approval', { token: 'not-a-token', approved: true });
  const expiredBody = outcomeSchema.parse(await expired.json());
  expect(expiredBody.code).toBe('approval_expired');
});
