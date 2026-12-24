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

const createHarness = ({ sessionGet, withEvents = true, beforeAcquireResponse } = {}) => {
  const hooks = {};
  const calls = [];
  let answers = [];
  const queued = [];
  let waiting = null;
  let streamEnded = false;
  const push = (event) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve({ value: event, done: false });
      return;
    }
    queued.push(event);
  };
  const end = () => {
    streamEnded = true;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve({ value: undefined, done: true });
    }
  };
  const statusEvents = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (streamEnded) return Promise.resolve({ value: undefined, done: true });
        return queued.length > 0
          ? Promise.resolve({ value: queued.shift(), done: false })
          : new Promise((resolve) => { waiting = resolve; });
      },
    }),
  };
  const session = {
    hook: (name, callback) => {
      hooks[name] = callback;
      return Promise.resolve();
    },
  };
  if (sessionGet) session.get = sessionGet;
  const ctx = { session };
  if (withEvents) ctx.event = { subscribe: () => statusEvents };
  const fetchMock = vi.fn(async (url, init) => {
    calls.push({ path: new URL(String(url)).pathname, body: init && init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/acquire')) {
      if (beforeAcquireResponse) await beforeAcquireResponse(calls.length);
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
    end,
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
  vi.useRealTimers();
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
    expect(harness.calls).toHaveLength(3);
    expect(harness.calls[1]).toMatchObject({
      path: '/api/rate-gate/release',
      body: { sessionID: 's1' },
    });
    expect(harness.calls[2]).toMatchObject({
      path: '/api/rate-gate/release',
      body: { sessionID: 's1', requestKey: harness.calls[0].body.requestKey },
    });
  });

  it('sends a request key per request and defaults a missing kind to primary', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    await plugin.setup(harness.ctx);
    await harness.hooks['model.request'](requestEvent({ kind: undefined }));
    await harness.hooks['model.request'](requestEvent({ kind: 'title' }));
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires).toHaveLength(2);
    expect(acquires[0].body).toMatchObject({ sessionID: 's1', kind: 'primary' });
    expect(acquires[1].body).toMatchObject({ sessionID: 's1', kind: 'title' });
    expect(acquires[0].body.requestKey).toEqual(expect.any(String));
    expect(acquires[1].body.requestKey).toEqual(expect.any(String));
    expect(acquires[0].body.requestKey).not.toBe(acquires[1].body.requestKey);
  });

  it('passes the parent session from session.get and session.created and falls back when lookup hangs', async () => {
    const plugin = await loadPlugin();
    const get = vi.fn(async ({ sessionID }) => ({
      data: sessionID === 'child' ? { parentID: 'parent-1' } : {},
    }));
    const harness = createHarness({ sessionGet: get });
    await plugin.setup(harness.ctx);
    await harness.hooks['model.request'](requestEvent({ sessionID: 'child' }));
    const acquire = harness.calls.find((call) => call.path === '/api/rate-gate/acquire');
    expect(acquire.body).toMatchObject({ sessionID: 'child', parentID: 'parent-1' });

    harness.push({ type: 'session.created', data: { sessionID: 'created', parentID: 'parent-2' } });
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    await harness.hooks['model.request'](requestEvent({ sessionID: 'created' }));
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires[1].body).toMatchObject({ sessionID: 'created', parentID: 'parent-2' });

    vi.useFakeTimers();
    const slowHarness = createHarness({ sessionGet: () => new Promise(() => {}) });
    const slowPlugin = await loadPlugin();
    await slowPlugin.setup(slowHarness.ctx);
    const pending = slowHarness.hooks['model.request'](requestEvent({ sessionID: 'slow' }));
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    const slowAcquire = slowHarness.calls.find((call) => call.path === '/api/rate-gate/acquire');
    expect(slowAcquire.body.sessionID).toBe('slow');
    expect(slowAcquire.body.parentID).toBeUndefined();
  });

  it('heartbeats while a session is active and stops on idle release', async () => {
    vi.useFakeTimers();
    const plugin = await loadPlugin();
    const get = vi.fn(async () => ({ data: { parentID: 'parent-hb' } }));
    const harness = createHarness({ sessionGet: get });
    await plugin.setup(harness.ctx);
    await harness.hooks['model.request'](requestEvent({ sessionID: 'live' }));
    await vi.advanceTimersByTimeAsync(15_000);
    let heartbeats = harness.calls.filter((call) => call.path === '/api/rate-gate/heartbeat');
    expect(heartbeats).toHaveLength(1);
    expect(heartbeats[0].body).toMatchObject({
      sessionID: 'live',
      providerID: 'intranet',
      parentID: 'parent-hb',
    });

    harness.push({ type: 'session.status', data: { sessionID: 'live', status: { type: 'idle' } } });
    await vi.advanceTimersByTimeAsync(0);
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases).toHaveLength(1);
    expect(releases[0].body).toMatchObject({ sessionID: 'live', parentID: 'parent-hb' });
    await vi.advanceTimersByTimeAsync(30_000);
    heartbeats = harness.calls.filter((call) => call.path === '/api/rate-gate/heartbeat');
    expect(heartbeats).toHaveLength(1);
  });

  it('releases its request key when the wait deadline passes', async () => {
    vi.useFakeTimers();
    const plugin = await loadPlugin();
    const harness = createHarness({ withEvents: false });
    harness.setAnswers(Array.from({ length: 20 }, () => ({
      action: 'wait',
      gated: true,
      accountKey: 'credential:a',
      retryAt: Date.now() + 10_000_000,
    })));
    await plugin.setup(harness.ctx);
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'stuck' }));
    await vi.advanceTimersByTimeAsync(600_000);
    await pending;
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires.length).toBeGreaterThan(1);
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases).toHaveLength(1);
    expect(releases[0].body).toEqual({
      sessionID: 'stuck',
      requestKey: acquires[0].body.requestKey,
      providerID: 'intranet',
    });
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/heartbeat')).toHaveLength(0);
  });

  it('stops heartbeats when the session event stream ends', async () => {
    vi.useFakeTimers();
    const plugin = await loadPlugin();
    const harness = createHarness();
    await plugin.setup(harness.ctx);
    await harness.hooks['model.request'](requestEvent({ sessionID: 'ended' }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/heartbeat')).toHaveLength(1);

    harness.end();
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/heartbeat')).toHaveLength(1);
  });

  it('stops heartbeats and tightens the wait deadline when the session event stream ends', async () => {
    vi.useFakeTimers();
    const plugin = await loadPlugin();
    const harness = createHarness();
    harness.setAnswers(Array.from({ length: 20 }, () => ({
      action: 'wait',
      gated: true,
      accountKey: 'credential:a',
      retryAt: Date.now() + 10_000_000,
    })));
    await plugin.setup(harness.ctx);
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'lost' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/acquire')).toHaveLength(1);
    harness.end();
    await vi.advanceTimersByTimeAsync(600_000);
    await pending;
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires.length).toBeLessThan(20);
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases).toHaveLength(1);
    expect(releases[0].body).toMatchObject({
      sessionID: 'lost',
      requestKey: acquires[0].body.requestKey,
      providerID: 'intranet',
    });
  });

  it('waits ten minutes from its own start when a new request runs after the event stream ended', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000_000);
    const plugin = await loadPlugin();
    const harness = createHarness();
    await plugin.setup(harness.ctx);
    harness.end();
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(11 * 60_000);

    harness.setAnswers(Array.from({ length: 30 }, () => ({
      action: 'wait',
      gated: true,
      accountKey: 'credential:a',
      retryAt: Date.now() + 10_000_000,
    })));
    let settled = false;
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'late' })).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/acquire')).toHaveLength(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(settled).toBe(false);
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/acquire').length).toBeGreaterThan(1);

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(60_000 + 1_000);
    await pending;
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases).toHaveLength(1);
    expect(releases[0].body).toMatchObject({ sessionID: 'late', providerID: 'intranet' });
  });

  it('wakes a waiting request when its session is deleted', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    harness.setAnswers([{ action: 'wait', gated: true, accountKey: 'credential:a', retryAt: Date.now() + 100_000 }]);
    await plugin.setup(harness.ctx);
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'deleted-wait' }));
    await vi.waitFor(() => expect(harness.calls.filter((call) => call.path === '/api/rate-gate/acquire')).toHaveLength(1));
    harness.push({ type: 'session.deleted', data: { sessionID: 'deleted-wait' } });
    await pending;
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires).toHaveLength(1);
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases.map((call) => call.body)).toEqual([
      { sessionID: 'deleted-wait' },
      { sessionID: 'deleted-wait', requestKey: acquires[0].body.requestKey, providerID: 'intranet' },
    ]);
  });

  it('releases the request key when an acquire answer arrives after the session went idle', async () => {
    const answerReady = Promise.withResolvers();
    const plugin = await loadPlugin();
    const harness = createHarness({ beforeAcquireResponse: () => answerReady.promise });
    harness.setAnswers([{ action: 'pass', gated: true, accountKey: 'credential:a' }]);
    await plugin.setup(harness.ctx);
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'race' }));
    await vi.waitFor(() => expect(harness.calls.some((call) => call.path === '/api/rate-gate/acquire')).toBe(true));
    harness.push({ type: 'session.status', data: { sessionID: 'race', status: { type: 'idle' } } });
    await vi.waitFor(() => expect(harness.calls.filter((call) => call.path === '/api/rate-gate/release')).toHaveLength(1));
    answerReady.resolve();
    await pending;
    const releases = harness.calls.filter((call) => call.path === '/api/rate-gate/release');
    expect(releases).toHaveLength(2);
    expect(releases[0].body).toEqual({ sessionID: 'race' });
    expect(releases[1].body).toMatchObject({
      sessionID: 'race',
      requestKey: harness.calls.find((call) => call.path === '/api/rate-gate/acquire').body.requestKey,
      providerID: 'intranet',
    });
  });

  it('does not let an old idle mark stop a new turn started before its busy event', async () => {
    const plugin = await loadPlugin();
    const harness = createHarness();
    await plugin.setup(harness.ctx);
    harness.push({ type: 'session.status', data: { sessionID: 'fresh', status: { type: 'idle' } } });
    await vi.waitFor(() => expect(harness.calls.filter((call) => call.path === '/api/rate-gate/release')).toHaveLength(1));
    harness.setAnswers([{ action: 'pass', gated: true, accountKey: 'credential:a' }]);
    await harness.hooks['model.request'](requestEvent({ sessionID: 'fresh' }));
    expect(harness.calls.filter((call) => call.path === '/api/rate-gate/release')).toHaveLength(1);
  });

  it('forgets remembered parents and idle marks when a session is deleted', async () => {
    const sessionGet = vi.fn(async () => ({ data: {} }));
    const plugin = await loadPlugin();
    const harness = createHarness({ sessionGet });
    await plugin.setup(harness.ctx);
    harness.push({ type: 'session.created', data: { sessionID: 'gone', parentID: 'kept-parent' } });
    harness.push({ type: 'session.deleted', data: { sessionID: 'gone' } });
    await vi.waitFor(() => expect(harness.calls.filter((call) => call.path === '/api/rate-gate/release')).toHaveLength(1));

    await harness.hooks['model.request'](requestEvent({ sessionID: 'gone' }));
    const acquire = harness.calls.find((call) => call.path === '/api/rate-gate/acquire');
    expect(acquire.body.parentID).toBeUndefined();
    expect(sessionGet).toHaveBeenCalledTimes(1);
  });

  it('keeps remembered parents of an active session across a large session event flood', async () => {
    const sessionGet = vi.fn(async () => ({ data: { parentID: 'kept-parent' } }));
    const plugin = await loadPlugin();
    const harness = createHarness({ sessionGet });
    harness.setAnswers([{
      action: 'wait',
      gated: true,
      accountKey: 'credential:a',
      retryAt: Date.now() + 1_000_000,
    }]);
    await plugin.setup(harness.ctx);
    const pending = harness.hooks['model.request'](requestEvent({ sessionID: 'kept' }));
    await vi.waitFor(() => expect(harness.calls.filter((call) => call.path === '/api/rate-gate/acquire')).toHaveLength(1));
    expect(harness.calls[0].body.parentID).toBe('kept-parent');

    for (let index = 0; index < 2_100; index += 1) {
      harness.push({ type: 'session.created', data: { sessionID: `flood-${index}`, parentID: `flood-parent-${index}` } });
    }
    harness.push({ type: 'session.status', data: { sessionID: 'kept', status: { type: 'idle' } } });
    await pending;

    await harness.hooks['model.request'](requestEvent({ sessionID: 'kept' }));
    const acquires = harness.calls.filter((call) => call.path === '/api/rate-gate/acquire');
    expect(acquires).toHaveLength(2);
    expect(acquires[1].body.parentID).toBe('kept-parent');
    expect(sessionGet).toHaveBeenCalledTimes(1);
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
