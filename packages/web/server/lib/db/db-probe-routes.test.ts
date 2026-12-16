import { once } from 'node:events';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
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

const failureSchema = z.object({
  ok: z.boolean().optional(),
  kind: z.string().optional(),
  error: z.string().optional(),
});

let dir = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-probe-'));
  const app: Application = express();
  registerDbTestRoutes(app, { resolveOptionalProjectDirectory });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = z.object({ port: z.number() }).safeParse(server.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

type ProbeRequestBody = { alias?: string; dbhubVersion?: string };

const post = (url: string, body: ProbeRequestBody, directory: string | null) => {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (directory) headers.set('x-opencode-directory', directory);
  return fetch(`${base}${url}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
};

test('a probe without a project directory is a config failure', async () => {
  const response = await post('/api/db/probe', { alias: 'orders' }, null);
  expect(response.status).toBe(400);
  const body = failureSchema.parse(await response.json());
  expect(body.kind).toBe('config');
});

test('probing a binding that does not exist stops before any process starts', async () => {
  const response = await post('/api/db/probe', { alias: 'missing' }, dir);
  expect(response.status).toBe(400);
  const body = failureSchema.parse(await response.json());
  expect(body.kind).toBe('config');
  expect(body.error).toContain('does not exist');
});

test('a probe for an invalid binding name is a config failure', async () => {
  const response = await post('/api/db/probe', { alias: 'Not A Slug' }, dir);
  expect(response.status).toBe(400);
  expect(failureSchema.parse(await response.json()).kind).toBe('config');
});

test('the config-file test route reports a kind as well', async () => {
  const response = await post('/api/db/test', {}, dir);
  expect(response.status).toBe(400);
  expect(failureSchema.parse(await response.json()).kind).toBe('config');
});


test('probe and test routes reject wrong content types, malformed JSON and oversized bodies', async () => {
  const wrongType = await fetch(`${base}/api/db/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'toml=x',
  });
  expect(wrongType.status).toBe(400);
  expect(await wrongType.json()).toEqual({ ok: false, error: 'Content-Type must be application/json' });

  const malformed = await fetch(`${base}/api/db/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toEqual({ ok: false, error: 'Request body is not valid JSON' });

  const oversized = await fetch(`${base}/api/db/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toml: 'x'.repeat(20 * 1024) }),
  });
  expect(oversized.status).toBe(413);
  expect(await oversized.json()).toEqual({ ok: false, error: 'Request body is too large' });
});
