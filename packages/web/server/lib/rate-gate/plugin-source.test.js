import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildRateGatePluginSource } from './plugin-source.js';
import { createRateGateRuntime } from './runtime.js';

const runtimeDeps = (overrides = {}) => ({
  instanceDir: '/tmp/rate-gate-test',
  fs: { mkdir: async () => {}, writeFile: async () => {} },
  path: { join: (...parts) => parts.join('/') },
  readSettings: async () => ({}),
  readPolicy: () => ({ requests: 100, windowMinutes: 10, gateways: ['http://gw.corp'] }),
  resolveAccount: async () => ({ key: 'credential:a', label: 'me' }),
  resolveProviderBaseUrl: () => 'http://gw.corp/v1',
  authorizeRequest: () => true,
  isPluginSupported: async () => true,
  now: () => 1_000_000,
  ...overrides,
});

const directories = [];

const loadPlugin = async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'rate-gate-plugin-'));
  directories.push(directory);
  const file = path.join(directory, 'index.mjs');
  await writeFile(file, buildRateGatePluginSource(), 'utf8');
  const module = await import(`${pathToFileURL(file).href}?t=${Date.now()}-${Math.random()}`);
  return module.default;
};

const createHarness = () => {
  const hooks = {};
  const calls = [];
  let answers = [];
  const queued = [];
  let waiting = null;
  const push = (event) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve({ value: event, done: false });
      return;
    }
    queued.push(event);
  };
  const statusEvents = {
    [Symbol.asyncIterator]: () => ({
      next: () => (queued.length > 0
        ? Promise.resolve({ value: queued.shift(), done: false })
        : new Promise((resolve) => { waiting = resolve; })),
    }),
  };
  const ctx = {
    session: {
      hook: (name, callback) => {
        hooks[name] = callback;
        return Promise.resolve();
      },
    },
    event: { subscribe: () => statusEvents },
  };
  const fetchMock = vi.fn(async (url, init) => {
    calls.push({ path: new URL(String(url)).pathname, body: init && init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/acquire')) {
      const answer = answers.shift() ?? { action: 'pass', gated: true, accountKey: 'credential:a' };
      return Response.json(answer);
    }
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    ctx,
    hooks,
    calls,
    push,
    setAnswers: (next) => { answers = next; },
  };
};

const requestEvent = (overrides = {}) => ({
  sessionID: 's1',
  model: { providerID: 'intranet', id: 'm' },
  kind: 'primary',
  baseURL: 'http://gw.corp/v1',
  ...overrides,
});

beforeEach(() => {
  process.env.OPENCHAMBER_AGENT_TOOL_URL = 'http://127.0.0.1:1234';
  process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = 'token';
});

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
  delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('rate gate plugin behavior', () => {
  it('sends the resolved request URL on both reports', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    await plugin.setup(harness.ctx);

    await harness.hooks['model.request'](requestEvent());
    expect(harness.calls[0]).toMatchObject({
      path: '/api/rate-gate/acquire',
      body: { sessionID: 's1', url: 'http://gw.corp/v1' },
    });

    await harness.hooks['http.response']({
      sessionID: 's1',
      model: { providerID: 'intranet', id: 'm' },
      request: new Request('http://gw.corp/v1/chat/completions'),
      response: new Response('{}', {
        status: 200,
        headers: { 'x-ratelimit-remaining': '5', 'x-ratelimit-reset': '60' },
      }),
    });
    await vi.waitFor(() => expect(harness.calls).toHaveLength(2));
    expect(harness.calls[1].body).toMatchObject({
      accountKey: 'credential:a',
      url: 'http://gw.corp/v1/chat/completions',
      status: 200,
    });
    expect(harness.calls[1].body.headers).toEqual({ 'x-ratelimit-remaining': '5', 'x-ratelimit-reset': '60' });

    await harness.hooks['retry']({
      sessionID: 's1',
      model: { providerID: 'intranet', id: 'm' },
      error: { status: 429, type: 'provider.rate-limit', retryAfterMs: 2_000 },
    });
    await vi.waitFor(() => expect(harness.calls).toHaveLength(3));
    expect(harness.calls[2].body).toMatchObject({
      accountKey: 'credential:a',
      url: 'http://gw.corp/v1',
      status: 429,
      retryAfterMs: 2_000,
    });
  });

  it('stops waiting as soon as the session goes idle', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    harness.setAnswers([{ action: 'wait', gated: true, accountKey: 'credential:a', retryAt: Date.now() + 100 }]);
    await plugin.setup(harness.ctx);

    const request = harness.hooks['model.request'](requestEvent());
    await vi.waitFor(() => expect(harness.calls).toHaveLength(1));
    harness.push({ type: 'session.status', data: { sessionID: 's1', status: { type: 'idle' } } });
    await request;
    expect(harness.calls).toHaveLength(1);
  });

  it('forgets the account key when a later acquire is ungated', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    harness.setAnswers([
      { action: 'pass', gated: true, accountKey: 'credential:a' },
      { action: 'pass', gated: false },
    ]);
    await plugin.setup(harness.ctx);
    await harness.hooks['model.request'](requestEvent());
    await harness.hooks['model.request'](requestEvent());
    await harness.hooks['retry']({
      sessionID: 's1',
      model: { providerID: 'intranet', id: 'm' },
      error: { status: 429, type: 'provider.rate-limit' },
    });
    await vi.waitFor(() => expect(harness.calls).toHaveLength(3));
    expect(harness.calls[2].body.accountKey).toBeUndefined();
    expect(harness.calls[2].body.url).toBeUndefined();
  });
});

describe('plugin materialization', () => {
  it('writes package.json and index.js into the plugin directory', async () => {
    const files = new Map();
    const runtime = createRateGateRuntime(runtimeDeps({
      fs: {
        mkdir: async () => {},
        writeFile: async (file, data) => { files.set(file, data); },
      },
    }));
    await expect(runtime.materializePlugin()).resolves.toBe('/tmp/rate-gate-test/openchamber-rate-gate');
    expect(JSON.parse(files.get('/tmp/rate-gate-test/openchamber-rate-gate/package.json'))).toMatchObject({
      name: 'openchamber-rate-gate',
      type: 'module',
    });
    expect(files.get('/tmp/rate-gate-test/openchamber-rate-gate/index.js')).toContain('model.request');
  });
});
