import { beforeEach, describe, expect, test } from 'bun:test';

import { directoryEnvironment } from './test-support/directoryEnvironment';

const environment = directoryEnvironment({ home: '/workspace', fakeTimers: false });

const definition = {
  alias: 'orders',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  readonlyConfigPath: '/d/orders.readonly.toml',
  readwriteConfigPath: '/d/orders.readwrite.toml',
} as const;

const input = {
  alias: 'orders',
  engine: 'mysql' as const,
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '' as const,
  tomlReadonly: 'ro',
  tomlReadwrite: 'rw',
};

let definitions: unknown[] = [];
let fail = false;
const requests: string[] = [];

environment.respond(async (url, init) => {
  if (url.pathname === '/api/db/shared') {
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (init?.method === 'POST' || init?.method === 'PUT') {
      definitions = [definition];
      return Response.json({ ok: true, definition });
    }
    if (fail) return Response.json({ ok: false, error: 'shared library unavailable' }, { status: 500 });
    return Response.json({ ok: true, definitions });
  }
  throw new Error(`Unexpected request: ${url}`);
});

const { useDbSharedStore } = await import('./useDbSharedStore');

beforeEach(() => {
  definitions = [];
  fail = false;
  requests.length = 0;
  useDbSharedStore.setState({ definitionsBySlug: {}, loaded: false, loading: false, error: null });
});

describe('useDbSharedStore', () => {
  test('loads definitions by alias', async () => {
    definitions = [definition];
    await useDbSharedStore.getState().reload();
    expect(useDbSharedStore.getState().definitionsBySlug.orders?.host).toBe('db.local');
    expect(useDbSharedStore.getState().loaded).toBe(true);
  });

  test('records a load failure without throwing', async () => {
    fail = true;
    await useDbSharedStore.getState().reload();
    expect(useDbSharedStore.getState().loaded).toBe(false);
    expect(useDbSharedStore.getState().error).toContain('unavailable');
  });

  test('does not reload once loaded', async () => {
    definitions = [definition];
    await useDbSharedStore.getState().ensureLoaded();
    await useDbSharedStore.getState().ensureLoaded();
    expect(requests).toEqual(['GET /api/db/shared']);
  });

  test('creates then refreshes the list', async () => {
    const result = await useDbSharedStore.getState().createShared(input);
    expect(result).toEqual({ ok: true });
    expect(requests).toEqual(['POST /api/db/shared', 'GET /api/db/shared']);
    expect(useDbSharedStore.getState().definitionsBySlug.orders).toBeTruthy();
  });

  test('surfaces a mutation failure', async () => {
    const result = await useDbSharedStore.getState().removeShared('missing');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Unexpected request');
  });
});
