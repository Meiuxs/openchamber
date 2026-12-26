import { beforeEach, describe, expect, test } from 'bun:test';

import { directoryEnvironment } from './test-support/directoryEnvironment';

const environment = directoryEnvironment({ home: '/workspace', fakeTimers: false });

const definition = {
  slug: 'orders',
  alias: 'orders',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  sslMode: '',
  readonly: true,
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const input = {
  alias: 'orders',
  engine: 'mysql' as const,
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  sslMode: '' as const,
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
};

let definitions: Array<typeof definition> = [];
let fail = false;
let mutationFailure = false;
const requests: string[] = [];
let override: ((url: URL, init?: RequestInit) => Promise<Response>) | null = null;

environment.respond(async (url, init) => {
  if (override) return await override(url, init);
  if (url.pathname === '/api/db/v2/shared' || url.pathname.startsWith('/api/db/v2/shared/')) {
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (mutationFailure && init?.method && init.method !== 'GET') {
      return Response.json({ ok: false, error: 'mutation rejected' }, { status: 500 });
    }
    if (init?.method === 'POST' || init?.method === 'PUT') {
      definitions = [definition];
      return Response.json({ ok: true, definition });
    }
    if (init?.method === 'DELETE') {
      definitions = [];
      return Response.json({ ok: true, removed: true });
    }
    if (fail) return Response.json({ ok: false, error: 'shared library unavailable' }, { status: 500 });
    return Response.json({ ok: true, definitions, problems: [] });
  }
  throw new Error(`Unexpected request: ${url}`);
});

const { useDbSharedStore } = await import('./useDbSharedStore');

beforeEach(() => {
  definitions = [];
  fail = false;
  mutationFailure = false;
  requests.length = 0;
  override = null;
  useDbSharedStore.setState({ definitionsBySlug: {}, problems: [], loaded: false, loading: false, error: null });
});

describe('useDbSharedStore', () => {
  test('loads definitions by slug', async () => {
    definitions = [definition];
    await useDbSharedStore.getState().reload();
    expect(useDbSharedStore.getState().definitionsBySlug.orders?.host).toBe('db.local');
    expect(useDbSharedStore.getState().definitionsBySlug.orders?.slug).toBe('orders');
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
    expect(requests).toEqual(['GET /api/db/v2/shared']);
  });

  test('creates then refreshes the list', async () => {
    const result = await useDbSharedStore.getState().createShared(input);
    expect(result).toEqual({ ok: true });
    expect(requests).toEqual(['POST /api/db/v2/shared', 'GET /api/db/v2/shared']);
    expect(useDbSharedStore.getState().definitionsBySlug.orders).toBeTruthy();
  });

  test('updates a definition by slug and deletes it by slug', async () => {
    definitions = [definition];
    const updated = await useDbSharedStore.getState().updateShared('orders', { ...input, host: 'db2.local' });
    expect(updated).toEqual({ ok: true });
    expect(requests).toEqual(['PUT /api/db/v2/shared/orders', 'GET /api/db/v2/shared']);

    requests.length = 0;
    const removed = await useDbSharedStore.getState().removeShared('orders');
    expect(removed).toEqual({ ok: true });
    expect(requests).toEqual(['DELETE /api/db/v2/shared/orders', 'GET /api/db/v2/shared']);
  });

  test('surfaces a mutation failure', async () => {
    mutationFailure = true;
    const result = await useDbSharedStore.getState().removeShared('missing');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('mutation rejected');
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
      return Response.json({ ok: true, definitions: [], problems: [] });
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
