import { describe, expect, test } from 'bun:test';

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

const respond = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('database health entries', () => {
  test('keys a binding by its project directory and binding id, and a shared definition by slug', () => {
    expect(healthKeyOf('/work/api', 'bnd_orders')).toBe('/work/api::bnd_orders');
    expect(healthKeyOf(null, 'bnd_orders')).toBe('::bnd_orders');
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
  test('probes the binding id through its v2 route with the directory header', async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ input, init });
      return respond(200, { ok: true, detail: 'dbhub 2.2.0' });
    };

    const entry = await probeBindingHealth(fetchImpl, {
      directory: '/work/api',
      bindingId: 'bnd_orders',
    }, 11);

    expect(entry).toEqual({ ok: true, detail: 'dbhub 2.2.0', at: 11, source: 'probe' });
    expect(calls[0]?.input).toBe('/api/db/v2/bindings/bnd_orders/probe');
    expect(calls[0]?.init?.method).toBe('POST');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers['x-opencode-directory']).toBe('/work/api');
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  test('reports a failure the request could not even reach', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('offline');
    };
    const entry = await probeBindingHealth(fetchImpl, {
      directory: '/work/api',
      bindingId: 'bnd_orders',
    }, 12);
    expect(entry.ok).toBe(false);
    expect(entry.error).toBe('offline');
    expect(entry.source).toBe('probe');
  });

  test('probes a shared definition through its slug route', async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ input, init });
      return respond(400, { ok: false, kind: 'connection', error: 'connect ECONNREFUSED' });
    };

    const entry = await probeSharedHealth(fetchImpl, { slug: 'team', alias: 'team' }, 13);

    expect(entry).toEqual({
      ok: false,
      kind: 'connection',
      error: 'connect ECONNREFUSED',
      at: 13,
      source: 'probe',
    });
    expect(calls[0]?.input).toBe('/api/db/v2/shared/team/probe');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  test('accepts a slug string directly', async () => {
    const inputs: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      inputs.push(input);
      return respond(200, { ok: true });
    };
    const entry = await probeSharedHealth(fetchImpl, 'team', 14);
    expect(entry.ok).toBe(true);
    expect(inputs).toEqual(['/api/db/v2/shared/team/probe']);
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
