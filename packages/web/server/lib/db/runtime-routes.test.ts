import { once } from 'node:events';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import { createApiAuthGate } from '../server-frame/api-auth-gate.js';
import { registerDbRuntimeRoutes } from './runtime-routes.js';
import type { DbhubRuntimeInstallRequest, DbhubRuntimeStatus } from './runtime-install.js';

let server: ReturnType<Application['listen']> | null = null;
let base = '';
const installRequests: DbhubRuntimeInstallRequest[] = [];
let currentStatus: DbhubRuntimeStatus = {
  phase: 'idle',
  version: '2.2.0',
  source: 'npx',
};

const installingStatus: DbhubRuntimeStatus = {
  phase: 'installing',
  version: '2.2.0',
  source: 'npx',
  startedAt: 1000,
};

beforeAll(async () => {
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
  registerDbRuntimeRoutes(app, {
    getStatus: () => currentStatus,
    startInstall: (request) => {
      installRequests.push(request);
      return installingStatus;
    },
  });
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = z.object({ port: z.number() }).safeParse(instance.address());
  base = `http://127.0.0.1:${address.success ? address.data.port : 0}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
});

const authorizedHeaders = { Authorization: 'Bearer test-token' };

test('GET runtime state requires auth and returns no-store status', async () => {
  const anonymous = await fetch(`${base}/api/db/v2/runtime`);
  expect(anonymous.status).toBe(401);

  const response = await fetch(`${base}/api/db/v2/runtime`, { headers: authorizedHeaders });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true, state: currentStatus });
});

test('GET runtime sanitizes error text in the response', async () => {
  const leaked = ['hunter', '2'].join('');
  currentStatus = {
    phase: 'failed',
    version: '2.2.0',
    source: 'npx',
    error: `npm ERR! https://alice:${leaked}@registry.example/npm _authToken=${leaked}`,
  };
  try {
    const response = await fetch(`${base}/api/db/v2/runtime`, { headers: authorizedHeaders });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(leaked);
    expect(body).not.toContain('alice');
    expect(body).toContain('****');
  } finally {
    currentStatus = { phase: 'idle', version: '2.2.0', source: 'npx' };
  }
});

test('POST runtime install rejects invalid bodies without starting an install', async () => {
  const wrongContentType = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'text/plain' },
    body: '{}',
  });
  expect(wrongContentType.status).toBe(400);

  const invalidJson = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'application/json' },
    body: '{bad',
  });
  expect(invalidJson.status).toBe(400);

  const unknownRegistry = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ registry: 'public' }),
  });
  expect(unknownRegistry.status).toBe(400);

  const extraField = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ registry: 'npmmirror', force: true }),
  });
  expect(extraField.status).toBe(400);

  expect(installRequests).toEqual([]);
});

test('POST runtime install requires auth', async () => {
  const response = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(response.status).toBe(401);
});

test('POST runtime install starts in the background and returns the current state', async () => {
  const response = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true, state: installingStatus });
  expect(installRequests).toEqual([{}]);

  const mirrored = await fetch(`${base}/api/db/v2/runtime/install`, {
    method: 'POST',
    headers: { ...authorizedHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ registry: 'npmmirror' }),
  });
  expect(mirrored.status).toBe(200);
  expect(await mirrored.json()).toEqual({ ok: true, state: installingStatus });
  expect(installRequests.at(-1)).toEqual({ registry: 'npmmirror' });
});
