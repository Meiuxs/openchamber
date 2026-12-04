import { describe, expect, test } from 'bun:test';

import type { SharedDbDefinition } from './dsn';
import {
  DB_HEALTH_TTL_MS,
  healthKeyOf,
  isHealthFresh,
  parseHealthResponse,
  probeBindingHealth,
  probeInBatches,
  probeSharedHealth,
  sharedHealthKeyOf,
  type FetchLike,
} from './health';

const definition: SharedDbDefinition = {
  alias: 'team',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'app',
  username: 'u',
  password: 'p',
  sslMode: '',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  readonlyConfigPath: '/data/team.readonly.toml',
  readwriteConfigPath: '/data/team.readwrite.toml',
};

const respond = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('database health entries', () => {
  test('keys a binding by its project directory and one shared definition without one', () => {
    expect(healthKeyOf('/work/api', 'dbhub-orders')).toBe('/work/api::dbhub-orders');
    expect(healthKeyOf(null, 'dbhub-orders')).toBe('::dbhub-orders');
    expect(sharedHealthKeyOf('orders')).toBe('::shared:orders');
  });

  test('a health result is fresh for the TTL and stale afterwards', () => {
    const entry = { ok: true, at: 1_000, source: 'probe' as const };
    expect(isHealthFresh(entry, 1_000 + DB_HEALTH_TTL_MS - 1)).toBe(true);
    expect(isHealthFresh(entry, 1_000 + DB_HEALTH_TTL_MS)).toBe(false);
    expect(isHealthFresh(undefined, 1_000)).toBe(false);
  });

  test('a successful probe keeps its detail', () => {
    expect(parseHealthResponse(200, { ok: true, detail: 'dbhub 2.1.0' }, 'probe', 42)).toEqual({
      ok: true,
      detail: 'dbhub 2.1.0',
      at: 42,
      source: 'probe',
    });
  });

  test('a failed probe keeps the kind the server reported', () => {
    expect(parseHealthResponse(400, { ok: false, kind: 'connection', error: 'connect ECONNREFUSED' }, 'probe', 7)).toEqual({
      ok: false,
      kind: 'connection',
      error: 'connect ECONNREFUSED',
      at: 7,
      source: 'probe',
    });
  });

  test('an unknown kind is dropped instead of trusted', () => {
    const entry = parseHealthResponse(400, { ok: false, kind: 'made-up', error: 'boom' }, 'probe', 7);
    expect(entry.kind).toBeUndefined();
    expect(entry.error).toBe('boom');
  });

  test('an unreadable body still produces a usable error', () => {
    expect(parseHealthResponse(502, null, 'probe', 9)).toEqual({
      ok: false,
      error: 'HTTP 502',
      at: 9,
      source: 'probe',
    });
  });
});

describe('probing a binding', () => {
  test('probes the entry resolved from the project directory', async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ input, init });
      return respond(200, { ok: true, detail: 'dbhub 2.1.0' });
    };

    const entry = await probeBindingHealth(fetchImpl, {
      directory: '/work/api',
      alias: 'orders',
      dbhubVersion: '2.1.0',
    }, 11);

    expect(entry).toEqual({ ok: true, detail: 'dbhub 2.1.0', at: 11, source: 'probe' });
    expect(calls[0]?.input).toBe('/api/db/probe');
    expect(calls[0]?.init?.method).toBe('POST');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers['x-opencode-directory']).toBe('/work/api');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ alias: 'orders', dbhubVersion: '2.1.0' });
  });

  test('reports a failure the request could not even reach', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('offline');
    };
    const entry = await probeBindingHealth(fetchImpl, {
      directory: '/work/api',
      alias: 'orders',
    }, 12);
    expect(entry.ok).toBe(false);
    expect(entry.error).toBe('offline');
    expect(entry.source).toBe('probe');
  });

  test('probes a shared definition through its read-only TOML', async () => {
    const bodies: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      expect(input).toBe('/api/db/test');
      bodies.push(String(init?.body));
      return respond(400, { ok: false, kind: 'connection', error: 'connect ECONNREFUSED' });
    };

    const entry = await probeSharedHealth(fetchImpl, definition, 13);

    expect(entry).toEqual({
      ok: false,
      kind: 'connection',
      error: 'connect ECONNREFUSED',
      at: 13,
      source: 'probe',
    });
    const body = JSON.parse(bodies[0] ?? '{}');
    expect(body.dbhubVersion).toBe('latest');
    expect(body.toml).toContain('readonly = true');
    expect(body.toml).toContain('db.local:3306/app');
  });
});

describe('probing many bindings', () => {
  test('never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    await probeInBatches([1, 2, 3, 4, 5], 2, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    });
    expect(peak).toBe(2);
  });
});
