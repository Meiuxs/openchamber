import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import { createApiAuthGate } from '../server-frame/api-auth-gate.js';
import { registerDbSharedRoutes } from './db-shared-routes.js';
import { registerDbTestRoutes } from './db-test-routes.js';

let dir = '';
let server: ReturnType<Application['listen']> | null = null;
let base = '';

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-auth-'));
  process.env.OPENCHAMBER_DATA_DIR = dir;
  const app: Application = express();
  // SAFETY: the gate only invokes the controller methods exercised by these route tests.
  const gate = createApiAuthGate({
    tunnelAuthController: {
      classifyRequestScope: () => 'local',
      requireTunnelSession: (_req: Request, res: Response) => res.status(401).json({ error: 'Unauthorized' }),
    } as never,
    uiAuthController: {
      requireAuth: (req: Request, res: Response, next: NextFunction) => {
        if (req.get('authorization') === 'Bearer test-token') return next();
        return res.status(401).json({ error: 'Unauthorized' });
      },
    } as never,
  });
  app.use('/api', gate);
  registerDbSharedRoutes(app);
  registerDbTestRoutes(app, {
    resolveOptionalProjectDirectory: async () => ({ directory: dir, error: null }),
  });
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

test('/api/db routes sit behind the API auth gate', async () => {
  const anonymous = await fetch(`${base}/api/db/shared`);
  expect(anonymous.status).toBe(401);

  const anonymousWrite = await fetch(`${base}/api/db/shared`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(anonymousWrite.status).toBe(401);

  const authorized = await fetch(`${base}/api/db/shared`, {
    headers: { Authorization: 'Bearer test-token' },
  });
  expect(authorized.status).toBe(200);
  expect(authorized.headers.get('cache-control')).toBe('no-store');

  const anonymousRoutes = await Promise.all([
    fetch(`${base}/api/db/primary`),
    fetch(`${base}/api/db/binding`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias: 'orders', toml: '[sources.orders]\nkind = "postgres"\n' }),
    }),
    fetch(`${base}/api/db/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias: 'orders', sql: 'SELECT 1' }),
    }),
    fetch(`${base}/api/db/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias: 'orders' }),
    }),
  ]);
  for (const response of anonymousRoutes) expect(response.status).toBe(401);

  const authorizedPrimary = await fetch(`${base}/api/db/primary`, {
    headers: { Authorization: 'Bearer test-token' },
  });
  expect(authorizedPrimary.status).toBe(200);
});
