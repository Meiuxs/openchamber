import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import { registerDbTestRoutes } from './db-test-routes.js';

const VALID_TOML = [
  '[sources.orders]',
  'kind = "postgres"',
  'dsn = "postgres://user:pass@localhost:5432/orders"',
  '',
].join('\n');

let dir = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

const headersFor = (directory: string) => ({
  'Content-Type': 'application/json',
  'x-opencode-directory': directory,
});

const responseSchema = z.object({
  ok: z.boolean(),
  alias: z.string().nullish(),
  removed: z.boolean().optional(),
  error: z.string().optional(),
});

const createProject = async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'oc-db-binding-'));
  return project;
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-binding-root-'));
  const app: Application = express();
  registerDbTestRoutes(app, {
    resolveOptionalProjectDirectory: async (req) => {
      const raw = req.get('x-opencode-directory');
      return raw && path.isAbsolute(raw)
        ? { directory: raw, error: null }
        : { directory: null, error: 'A valid project directory is required' };
    },
  });
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = z.object({ port: z.number() }).safeParse(instance.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

test('primary rejects empty bodies and blank aliases without writing primary.json', async () => {
  const empty = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: headersFor(dir),
    body: '{}',
  });
  expect(empty.status).toBe(400);
  expect(responseSchema.parse(await empty.json())).toMatchObject({ ok: false });

  const blank = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: headersFor(dir),
    body: JSON.stringify({ alias: '   ' }),
  });
  expect(blank.status).toBe(400);
  expect(responseSchema.parse(await blank.json())).toMatchObject({ ok: false });

  const current = await fetch(`${base}/api/db/primary`, { headers: headersFor(dir) });
  expect(current.status).toBe(200);
  expect(responseSchema.parse(await current.json())).toMatchObject({ ok: true, alias: null });
});

test('a primary binding is only accepted while its binding config exists and is cleared on removal', async () => {
  const unknown = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: headersFor(dir),
    body: JSON.stringify({ alias: 'missing' }),
  });
  expect(unknown.status).toBe(400);

  const created = await fetch(`${base}/api/db/binding`, {
    method: 'POST',
    headers: headersFor(dir),
    body: JSON.stringify({ alias: 'orders', toml: VALID_TOML }),
  });
  expect(created.status).toBe(200);
  expect(responseSchema.parse(await created.json())).toMatchObject({ ok: true });

  const stored = await fetch(`${base}/api/db/binding`, {
    method: 'POST',
    headers: headersFor(dir),
    body: JSON.stringify({ alias: 'Orders', toml: VALID_TOML }),
  });
  expect(stored.status).toBe(200);

  const primary = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: headersFor(dir),
    body: JSON.stringify({ alias: 'orders' }),
  });
  expect(primary.status).toBe(200);
  expect(responseSchema.parse(await primary.json())).toMatchObject({ ok: true, alias: 'orders' });

  const selected = await fetch(`${base}/api/db/primary`, { headers: headersFor(dir) });
  expect(responseSchema.parse(await selected.json())).toMatchObject({ ok: true, alias: 'orders' });

  const removed = await fetch(`${base}/api/db/binding?alias=orders`, {
    method: 'DELETE',
    headers: headersFor(dir),
  });
  expect(removed.status).toBe(200);
  expect(responseSchema.parse(await removed.json())).toMatchObject({ ok: true, removed: true });

  const cleared = await fetch(`${base}/api/db/primary`, { headers: headersFor(dir) });
  expect(responseSchema.parse(await cleared.json())).toMatchObject({ ok: true, alias: null });

  const removedAgain = await fetch(`${base}/api/db/binding?alias=orders`, {
    method: 'DELETE',
    headers: headersFor(dir),
  });
  expect(removedAgain.status).toBe(200);
  expect(responseSchema.parse(await removedAgain.json())).toMatchObject({ ok: true, removed: false });
});

test('binding writes are refused when the config directory or target is not a regular directory or file', async () => {
  const project = await createProject();
  const body = JSON.stringify({ alias: 'orders', toml: VALID_TOML });
  const post = (directory: string) => fetch(`${base}/api/db/binding`, {
    method: 'POST',
    headers: headersFor(directory),
    body,
  });

  await writeFile(path.join(project, '.opencode'), 'not a directory');
  expect((await post(project)).status).toBe(400);

  const second = await createProject();
  await mkdir(path.join(second, '.opencode', 'dbhub', `dbhub-orders.toml`), { recursive: true });
  expect((await post(second)).status).toBe(400);

  const deleteResponse = await fetch(`${base}/api/db/binding?alias=orders`, {
    method: 'DELETE',
    headers: headersFor(second),
  });
  expect(deleteResponse.status).toBe(400);

  const third = await createProject();
  const thirdBody = JSON.stringify({ alias: 'orders', toml: VALID_TOML });
  const thirdCreated = await fetch(`${base}/api/db/binding`, {
    method: 'POST',
    headers: headersFor(third),
    body: thirdBody,
  });
  expect(thirdCreated.status).toBe(200);
  await mkdir(path.join(third, '.opencode', 'dbhub', 'primary.json'));
  const primary = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: headersFor(third),
    body: JSON.stringify({ alias: 'orders' }),
  });
  expect(primary.status).toBe(400);

  await rm(project, { recursive: true, force: true });
  await rm(second, { recursive: true, force: true });
  await rm(third, { recursive: true, force: true });
});

test('non-json content type is rejected before body parsing', async () => {
  const response = await fetch(`${base}/api/db/primary`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain', 'x-opencode-directory': dir },
    body: JSON.stringify({ alias: 'orders' }),
  });
  expect(response.status).toBe(400);
  expect(responseSchema.parse(await response.json()).error).toContain('Content-Type');
});
