import { once } from 'node:events';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { afterAll, expect, test } from 'vitest';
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


const app: Application = express();
registerDbTestRoutes(app, { resolveOptionalProjectDirectory });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = z.object({ port: z.number() }).safeParse(server.address());
const port = address.success ? address.data.port : 0;
const base = `http://127.0.0.1:${port}`;
const bodySchema = z.object({ ok: z.boolean().optional(), error: z.string().optional() });

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('a request without SQL is rejected', async () => {
  const response = await fetch(`${base}/api/db/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-opencode-directory': encodeURIComponent(process.cwd()), 'x-opencode-directory-encoding': 'uri' },
    body: JSON.stringify({ alias: 'orders' }),
  });
  expect(response.status).toBe(400);
  expect(bodySchema.parse(await response.json()).ok).toBe(false);
});

test('an unknown binding is rejected before any process starts', async () => {
  const response = await fetch(`${base}/api/db/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-opencode-directory': encodeURIComponent(process.cwd()), 'x-opencode-directory-encoding': 'uri' },
    body: JSON.stringify({ alias: 'missing', sql: 'SELECT 1' }),
  });
  expect(response.status).toBe(400);
  expect(bodySchema.parse(await response.json()).error).toContain('does not exist');
});
