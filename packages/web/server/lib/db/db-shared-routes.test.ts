import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';

import type { Application } from '../shared/http-contracts.js';
import { registerDbSharedRoutes } from './db-shared-routes.js';

const toml = (readonly: boolean) => [
  '[[sources]]', 'id = "default"', 'dsn = "mysql://u:p@db.local:3306/orders"', '',
  '[[tools]]', 'name = "execute_sql"', 'source = "default"', `readonly = ${readonly ? 'true' : 'false'}`, '',
].join('\n');

const body = (overrides: Record<string, unknown> = {}) => ({
  alias: 'orders',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '',
  tomlReadonly: toml(true),
  tomlReadwrite: toml(false),
  ...overrides,
});

let dir = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-routes-'));
  process.env.OPENCHAMBER_DATA_DIR = dir;
  const app: Application = express();
  registerDbSharedRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  delete process.env.OPENCHAMBER_DATA_DIR;
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('creates, lists, updates and deletes a shared database', async () => {
  const created = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body()),
  });
  expect(created.status).toBe(200);
  expect((await created.json()).definition.alias).toBe('orders');

  const duplicate = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body()),
  });
  expect(duplicate.status).toBe(409);

  const invalid = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ alias: '../x' })),
  });
  expect(invalid.status).toBe(400);

  const listed = await fetch(`${base}/api/db/shared`);
  expect((await listed.json()).definitions).toHaveLength(1);

  const updated = await fetch(`${base}/api/db/shared/orders`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ host: 'db2.local' })),
  });
  expect(updated.status).toBe(200);
  expect((await updated.json()).definition.host).toBe('db2.local');

  const missing = await fetch(`${base}/api/db/shared/missing`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ alias: 'missing' })),
  });
  expect(missing.status).toBe(404);

  const removed = await fetch(`${base}/api/db/shared/orders`, { method: 'DELETE' });
  expect((await removed.json()).removed).toBe(true);
  expect((await (await fetch(`${base}/api/db/shared`)).json()).definitions).toHaveLength(0);

  const removedAgain = await fetch(`${base}/api/db/shared/orders`, { method: 'DELETE' });
  expect(removedAgain.status).toBe(404);
});
