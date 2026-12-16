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

let definitions: Array<typeof definition> = [];
let fail = false;
const requests: string[] = [];
let override: ((url: URL, init?: RequestInit) => Promise<Response>) | null = null;

environment.respond(async (url, init) => {
  if (override) return await override(url, init);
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
  override = null;
  useDbSharedStore.setState({ definitionsBySlug: {}, problems: [], loaded: false, loading: false, error: null });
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

const deferred = () => {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
};

describe('useDbSharedStore request sequencing and reset', () => {
  test('concurrent ensureLoaded calls share one in-flight request', async () => {
    const first = deferred();
    let calls = 0;
    override = async () => {
      calls += 1;
      return await first.promise;
    };
    const a = useDbSharedStore.getState().ensureLoaded();
    const b = useDbSharedStore.getState().ensureLoaded();
    for (let attempt = 0; attempt < 50 && calls === 0; attempt += 1) {
      await new Promise<void>((resolve) => { queueMicrotask(() => resolve()); });
    }
    expect(calls).toBe(1);
    first.resolve(Response.json({ ok: true, definitions: [definition], problems: [] }));
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(calls).toBe(1);
    expect(useDbSharedStore.getState().definitionsBySlug.orders?.host).toBe('db.local');
  });

  test('a failed reload clears the loaded flag and keeps the error', async () => {
    definitions = [definition];
    await useDbSharedStore.getState().reload();
    override = async () => Response.json({ ok: false, error: 'shared library unavailable' }, { status: 500 });
    expect(await useDbSharedStore.getState().reload()).toBe(false);
    expect(useDbSharedStore.getState().loaded).toBe(false);
    expect(useDbSharedStore.getState().loading).toBe(false);
    expect(useDbSharedStore.getState().error).toContain('unavailable');
    expect(await useDbSharedStore.getState().ensureLoaded()).toBe(false);
  });

  test('a newer reload wins over an older response', async () => {
    const first = deferred();
    const second = deferred();
    const responses = [first, second];
    override = async () => await responses.shift()!.promise;
    const older = useDbSharedStore.getState().reload();
    const newer = useDbSharedStore.getState().reload();
    second.resolve(Response.json({ ok: true, definitions: [definition], problems: [] }));
    expect(await newer).toBe(true);
    first.resolve(Response.json({ ok: true, definitions: [], problems: [] }));
    expect(await older).toBe(false);
    expect(Object.keys(useDbSharedStore.getState().definitionsBySlug)).toEqual(['orders']);
    expect(useDbSharedStore.getState().loading).toBe(false);
  });

  test('a mutation whose refresh fails reports the failure instead of success', async () => {
    const calls = deferred();
    let posted = false;
    override = async (url, init) => {
      if (init?.method === 'POST') {
        posted = true;
        calls.resolve(Response.json({ ok: true, definition }));
        return await calls.promise;
      }
      if (posted) return Response.json({ ok: false, error: 'refresh failed' }, { status: 500 });
      return Response.json({ ok: true, definitions: [] });
    };
    const result = await useDbSharedStore.getState().createShared(input);
    expect(result).toEqual({ ok: false, error: 'refresh failed' });
    expect(useDbSharedStore.getState().loaded).toBe(false);
  });

  test('resetForRuntimeSwitch clears state and drops an in-flight response', async () => {
    const pending = deferred();
    override = async () => await pending.promise;
    const loading = useDbSharedStore.getState().ensureLoaded();
    expect(useDbSharedStore.getState().loading).toBe(true);
    useDbSharedStore.getState().resetForRuntimeSwitch();
    pending.resolve(Response.json({ ok: true, definitions: [definition], problems: [] }));
    expect(await loading).toBe(false);
    expect(useDbSharedStore.getState()).toMatchObject({
      definitionsBySlug: {},
      problems: [],
      loaded: false,
      loading: false,
      error: null,
    });
  });
});
