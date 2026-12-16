import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import { registerDbSharedRoutes } from './db-shared-routes.js';
import type { SharedBindingInput } from './shared-bindings.js';

const toml = (readonly: boolean) => [
  '[[sources]]', 'id = "default"', 'dsn = "mysql://u:p@db.local:3306/orders"', '',
  '[[tools]]', 'name = "execute_sql"', 'source = "default"', `readonly = ${readonly ? 'true' : 'false'}`, '',
].join('\n');

const body = (overrides: Partial<SharedBindingInput> = {}): Partial<SharedBindingInput> => ({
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
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = z.object({ port: z.number() }).safeParse(instance.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  delete process.env.OPENCHAMBER_DATA_DIR;
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('round-trips the project scope through the API', async () => {
  const created = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ alias: 'scoped', projectIds: ['path_a', 'path_b'] })),
  });
  expect(created.status).toBe(200);
  expect((await created.json()).definition.projectIds).toEqual(['path_a', 'path_b']);

  const listed = await (await fetch(`${base}/api/db/shared`)).json();
  expect(listed.definitions.find((entry: { alias: string }) => entry.alias === 'scoped').projectIds)
    .toEqual(['path_a', 'path_b']);

  const cleared = await fetch(`${base}/api/db/shared/scoped`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ host: 'db2.local' })),
  });
  expect(cleared.status).toBe(200);
  expect((await cleared.json()).definition.projectIds).toBeUndefined();

  const empty = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ alias: 'empty', projectIds: [] })),
  });
  expect(empty.status).toBe(200);
  expect((await empty.json()).definition.projectIds).toBeUndefined();
  await fetch(`${base}/api/db/shared/empty`, { method: 'DELETE' });

  await fetch(`${base}/api/db/shared/scoped`, { method: 'DELETE' });
});

test('creates, lists, updates and deletes a shared database', async () => {
  const created = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body()),
  });
  expect(created.status).toBe(200);
  expect(created.headers.get('cache-control')).toBe('no-store');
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


test('rejects wrong content types, malformed JSON and oversized bodies with no-store responses', async () => {
  const url = `${base}/api/db/shared`;
  const wrongType = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'alias=orders',
  });
  expect(wrongType.status).toBe(400);
  expect(wrongType.headers.get('cache-control')).toBe('no-store');
  expect(await wrongType.json()).toEqual({ ok: false, error: 'Content-Type must be application/json' });

  const malformed = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  expect(malformed.status).toBe(400);
  expect(malformed.headers.get('cache-control')).toBe('no-store');
  expect(await malformed.json()).toEqual({ ok: false, error: 'Request body is not valid JSON' });

  const oversized = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body({ alias: 'huge' }), padding: 'x'.repeat(30 * 1024) }),
  });
  expect(oversized.status).toBe(413);
  expect(oversized.headers.get('cache-control')).toBe('no-store');
  expect(await oversized.json()).toEqual({ ok: false, error: 'Request body is too large' });
});

test('probe rejects an unknown definition and a missing or invalid on-disk config without spawning dbhub', async () => {
  const unknown = await fetch(`${base}/api/db/shared/missing/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  expect(unknown.status).toBe(404);
  expect(unknown.headers.get('cache-control')).toBe('no-store');
  expect(await unknown.json()).toMatchObject({ ok: false, kind: 'config' });

  const created = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body({ alias: 'probe-case' })),
  });
  expect(created.status).toBe(200);
  const readonlyPath = path.join(dir, 'dbhub-shared', 'probe-case.readonly.toml');
  expect(await readFile(readonlyPath, 'utf8')).toContain('readonly = true');

  await rm(readonlyPath);
  const missing = await fetch(`${base}/api/db/shared/probe-case/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  expect(missing.status).toBe(400);
  const missingBody = await missing.json();
  expect(missingBody).toMatchObject({ ok: false, kind: 'config' });
  expect(missingBody.error).toContain('missing');

  await writeFile(readonlyPath, toml(false), 'utf8');
  const invalid = await fetch(`${base}/api/db/shared/probe-case/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  expect(invalid.status).toBe(400);
  const invalidBody = await invalid.json();
  expect(invalidBody.kind).toBe('config');
  expect(invalidBody.error).toContain('Read-only config');
  await fetch(`${base}/api/db/shared/probe-case`, { method: 'DELETE' });
});

test('lists corrupt definitions as problems and allows deleting them', async () => {
  const sharedDir = path.join(dir, 'dbhub-shared');
  await writeFile(path.join(sharedDir, 'broken.json'), '{not json', 'utf8');
  try {
    const listed = await fetch(`${base}/api/db/shared`);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const payload = await listed.json();
    expect(payload.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ alias: 'broken', kind: 'json' }),
    ]));
    expect(payload.definitions.some((entry: { alias: string }) => entry.alias === 'broken')).toBe(false);

    const deleted = await fetch(`${base}/api/db/shared/broken`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).removed).toBe(true);
  } finally {
    await rm(path.join(sharedDir, 'broken.json'), { force: true });
  }
});

test('an unsafe shared directory fails the list and create routes with no-store', async () => {
  const previous = process.env.OPENCHAMBER_DATA_DIR;
  const badRoot = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-bad-'));
  await writeFile(path.join(badRoot, 'dbhub-shared'), 'not a directory', 'utf8');
  process.env.OPENCHAMBER_DATA_DIR = badRoot;
  try {
    const listed = await fetch(`${base}/api/db/shared`);
    expect(listed.status).toBe(500);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const created = await fetch(`${base}/api/db/shared`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body({ alias: 'blocked' })),
    });
    expect(created.status).toBe(500);
    expect(created.headers.get('cache-control')).toBe('no-store');
  } finally {
    process.env.OPENCHAMBER_DATA_DIR = previous;
    await rm(badRoot, { recursive: true, force: true });
  }
});
