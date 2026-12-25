import express from 'express';
import { expect, test } from 'vitest';
import { z } from 'zod';

import type { NextFunction, Request, Response } from '../shared/http-contracts.js';
import { createForkRuntime } from '../fork/runtime.js';
import { registerCommonRequestMiddleware } from '../server-frame/common-request-middleware.js';
import { nodeRouteOf } from '../nodes/dispatcher.js';
import { NODE_DROP_CODES } from '../nodes/sessions.js';
import { createUpstreamSessionIndex } from '../upstreams/session-index.js';
import { classifySpacePath, isSpaceRequest, spaceRouteOf } from '../spaces/dispatcher.js';

const NODE_ID = '0123456789ab';
const SPACE_ID = '0123456789ab';
const sessions = {
  index: createUpstreamSessionIndex({
    logTag: '[test]',
    describe: (key) => key,
    ownsDirectory: () => false,
    codes: NODE_DROP_CODES,
  }),
  holderOf: () => null,
  confirmHolder: async () => null,
  isConflicting: () => false,
};

test('node dispatcher sends /api/db requests for a node directory to that machine', () => {
  // SAFETY: the node dispatcher reads only these request fields, which the fixture provides.
  const request = {
    method: 'POST',
    headers: { 'x-opencode-directory': `/nodes/${NODE_ID}/project` },
  } as Pick<Request, 'headers' | 'method'>;
  expect(nodeRouteOf(request, new URL('http://localhost/api/db/execute'), sessions)).toEqual({
    kind: 'node',
    nodeId: NODE_ID,
  });
  // SAFETY: the node dispatcher reads only these request fields, which the fixture provides.
  const mixed = {
    method: 'POST',
    headers: {
      'x-opencode-directory': `/nodes/${NODE_ID}/project`,
    },
  } as Pick<Request, 'headers' | 'method'>;
  expect(nodeRouteOf(mixed, new URL(`http://localhost/api/db/execute?directory=/tmp/local`), sessions))
    .toEqual({
      kind: 'refused',
      failure: expect.objectContaining({ status: 400, code: 'directory_outside_node' }),
    });
});

test('space dispatcher forwards /api/db requests that name a space directory to the space server', () => {
  const headers = { 'x-opencode-directory': `/spaces/${SPACE_ID}/project` };
  expect(spaceRouteOf({ headers }, new URL('http://localhost/api/db/shared'))).toEqual({
    spaceId: SPACE_ID,
    path: '/api/db/shared',
  });
  expect(isSpaceRequest({
    url: `/api/db/execute?directory=/spaces/${SPACE_ID}/project`,
    headers: {},
  })).toBe(true);
  expect(classifySpacePath('/api/db/shared')).toBeNull();
  expect(classifySpacePath('/api/db/execute')).toBeNull();
});

test('the fork body parsing skip excludes /api/db so the route body limits apply', async () => {
  const forkRuntime = createForkRuntime({
    moduleDirectory: '/module',
    dataDirectory: '/data',
    isExternalOpenCode: () => true,
    skipOpenCodeStart: () => true,
    restartOpenCode: async () => {},
    refreshManagedConfig: async () => {},
    broadcastUiEvent: () => {},
  });
  expect(forkRuntime.skipsBodyParsing({ path: '/api/db' })).toBe(true);
  expect(forkRuntime.skipsBodyParsing({ path: '/API/DB/shared' })).toBe(true);
  expect(forkRuntime.skipsBodyParsing({ path: '/api/database' })).toBe(false);
  expect(forkRuntime.skipsBodyParsing({ path: '/api/session' })).toBe(false);

  const app = express();
  registerCommonRequestMiddleware(app, {
    express,
    skipBodyParsing: (req) => forkRuntime.skipsBodyParsing(req),
  });
  app.post('/api/db/echo', (req, res) => res.json({ body: req.body ?? null }));
  const errorStatus = z.object({ status: z.number() });
  app.use((cause: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const parsed = errorStatus.safeParse(cause);
    const status = parsed.success ? parsed.data.status : 500;
    res.status(status).json({ error: 'middleware failed' });
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = z.object({ port: z.number() }).safeParse(server.address());
    const port = address.success ? address.data.port : 0;
    const response = await fetch(`http://127.0.0.1:${port}/api/db/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'alias=orders',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ body: null });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
