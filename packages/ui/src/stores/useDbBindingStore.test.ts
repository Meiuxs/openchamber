import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { emptyDbDirectoryState, useDbBindingStore } from './useDbBindingStore';

const originalFetch = globalThis.fetch;

const installFetch = (impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | Response) => {
  // SAFETY: the test double implements the request/response contract of the store's fetch calls.
  globalThis.fetch = (async (input, init) => await impl(input, init)) as typeof fetch;
};

const view = (id: string, alias = id, overrides: Record<string, unknown> = {}) => ({
  id,
  alias,
  engine: 'mysql',
  host: `${alias}.local`,
  port: '3306',
  database: alias,
  username: 'u',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: null,
  disabled: false,
  status: 'ready',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const statePayload = (primaryId: string | null, bindings = [view('bnd_orders', 'orders'), view('bnd_archive', 'archive')]) => ({
  ok: true,
  bindings,
  primaryId,
  sharedBySlug: {},
  sharedProblems: [],
});

beforeEach(() => {
  useDbBindingStore.setState({
    stateByDirectory: {},
    primaryByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('useDbBindingStore', () => {
  test('keeps a per-session selection and its announced marker without a directory', async () => {
    const store = useDbBindingStore.getState();
    await store.setSelection('s1', 'bnd_orders');
    store.markAnnounced('s1', 'bnd_orders');
    expect(useDbBindingStore.getState().selectionBySession.s1).toBe('bnd_orders');
    expect(useDbBindingStore.getState().announcedBySession.s1).toBe('bnd_orders');
  });

  test('changing the selection forgets what was announced', async () => {
    const store = useDbBindingStore.getState();
    store.markAnnounced('s1', 'bnd_orders');
    await store.setSelection('s1', 'bnd_archive');
    expect(useDbBindingStore.getState().announcedBySession.s1).toBeUndefined();
  });

  test('forgetting a session drops both maps', async () => {
    const store = useDbBindingStore.getState();
    await store.setSelection('s1', 'bnd_orders');
    store.markAnnounced('s1', 'bnd_orders');
    store.forgetSession('s1');
    expect(useDbBindingStore.getState().selectionBySession.s1).toBeUndefined();
    expect(useDbBindingStore.getState().announcedBySession.s1).toBeUndefined();
  });

  test('loads project state and stores its primary binding id', async () => {
    const calls: Array<{ input: string; headers: Headers }> = [];
    installFetch(async (input, init) => {
      calls.push({ input: String(input), headers: new Headers(init?.headers) });
      return Response.json(statePayload('bnd_archive'));
    });
    await useDbBindingStore.getState().loadPrimary('/tmp/project');
    expect(calls[0]?.input).toBe('/api/db/v2/state');
    expect(calls[0]?.headers.get('x-opencode-directory')).toBe('/tmp/project');
    expect(useDbBindingStore.getState().primaryByDirectory['/tmp/project']).toBe('bnd_archive');
    expect(useDbBindingStore.getState().stateByDirectory['/tmp/project']?.bindings).toHaveLength(2);
  });

  test('writes a session selection to the v2 route with the directory header', async () => {
    const calls: Array<{ method: string; body: unknown; headers: Headers }> = [];
    installFetch(async (_input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        body: JSON.parse(String(init?.body ?? 'null')),
        headers: new Headers(init?.headers),
      });
      return Response.json({ ok: true });
    });

    expect(await useDbBindingStore.getState().setSelection('s1', 'bnd_orders', '/work/api')).toEqual({ ok: true });
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.body).toEqual({ sessionId: 's1', bindingId: 'bnd_orders' });
    expect(calls[0]?.headers.get('x-opencode-directory')).toBe('/work/api');

    expect(await useDbBindingStore.getState().setSelection('s1', null, '/work/api')).toEqual({ ok: true });
    expect(calls[1]?.body).toEqual({ sessionId: 's1', bindingId: null });
  });

  test('rolls the local selection back when the server rejects it', async () => {
    installFetch(() => Response.json({ ok: false, error: 'denied' }, { status: 400 }));
    const result = await useDbBindingStore.getState().setSelection('s1', 'bnd_archive', '/work/api');
    expect(result).toEqual({ ok: false, error: 'denied' });
    expect(useDbBindingStore.getState().selectionBySession.s1).toBeNull();
  });

  test('loads the persisted selection for a session', async () => {
    const calls: Array<{ input: string; headers: Headers }> = [];
    installFetch((input, init) => {
      calls.push({ input: String(input), headers: new Headers(init?.headers) });
      return Response.json({ ok: true, bindingId: 'bnd_archive' });
    });
    await useDbBindingStore.getState().loadSelection('/work/api', 'ses_1');
    expect(calls[0]?.input).toBe('/api/db/v2/session-selection?sessionId=ses_1');
    expect(calls[0]?.headers.get('x-opencode-directory')).toBe('/work/api');
    expect(useDbBindingStore.getState().selectionBySession.ses_1).toBe('bnd_archive');
  });
});

const respondWith = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
  installFetch((input, init) => handler(String(input), init));
};

const deferredRequests = () => {
  const resolvers: Array<(response: Response) => void> = [];
  respondWith(() => new Promise<Response>((resolve) => { resolvers.push(resolve); }));
  const waitFor = async (count: number) => {
    for (let attempt = 0; attempt < 100 && resolvers.length < count; attempt += 1) {
      await new Promise<void>((resolve) => { queueMicrotask(() => resolve()); });
    }
    if (resolvers.length < count) throw new Error('request did not start');
  };
  return { resolvers, waitFor };
};

describe('useDbBindingStore request races and failures', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('loadState keeps the cached state when the request fails', async () => {
    const store = useDbBindingStore.getState();
    useDbBindingStore.setState({
      stateByDirectory: {
        '/work/api': { ...emptyDbDirectoryState, bindings: [view('bnd_orders', 'orders') as never], primaryId: 'bnd_orders' },
      },
      primaryByDirectory: { '/work/api': 'bnd_orders' },
    });

    respondWith(() => Response.json({ ok: false, error: 'down' }, { status: 500 }));
    expect(await store.loadState('/work/api')).toBe(false);
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('bnd_orders');

    respondWith(() => { throw new Error('offline'); });
    expect(await store.loadState('/work/api')).toBe(false);
    expect(useDbBindingStore.getState().stateByDirectory['/work/api']?.primaryId).toBe('bnd_orders');

    respondWith(() => new Response('not json', { status: 200 }));
    expect(await store.loadState('/work/api')).toBe(false);
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('bnd_orders');
  });

  test('loadState ignores a stale response that resolves after a newer request', async () => {
    const store = useDbBindingStore.getState();
    const pending = deferredRequests();
    const first = store.loadState('/work/api');
    const second = store.loadState('/work/api');
    await pending.waitFor(2);
    pending.resolvers[1]?.(Response.json(statePayload('bnd_archive')));
    await second;
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('bnd_archive');
    pending.resolvers[0]?.(Response.json(statePayload('bnd_orders')));
    await first;
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('bnd_archive');
  });

  test('setPrimary writes the binding id, clears with null and reports failures without changing state', async () => {
    const store = useDbBindingStore.getState();
    const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
    respondWith((url, init) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: JSON.parse(String(init?.body ?? 'null')),
        headers: new Headers(init?.headers),
      });
      return Response.json({ ok: true });
    });
    expect(await store.setPrimary('/work/api', 'bnd_orders')).toEqual({ ok: true });
    expect(calls.at(-1)).toMatchObject({
      url: '/api/db/v2/primary',
      method: 'PUT',
      body: { bindingId: 'bnd_orders' },
    });
    expect(calls.at(-1)?.headers.get('x-opencode-directory')).toBe('/work/api');
    expect(await store.setPrimary('/work/api', null)).toEqual({ ok: true });
    expect(calls.at(-1)?.body).toEqual({ bindingId: null });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBeNull();

    respondWith(() => Response.json({ ok: false, error: 'That binding does not exist' }, { status: 400 }));
    const failed = await store.setPrimary('/work/api', 'bnd_missing');
    expect(failed).toEqual({ ok: false, error: 'That binding does not exist' });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBeNull();
  });

  test('setPrimary ignores a response superseded by a newer write', async () => {
    const store = useDbBindingStore.getState();
    const pending = deferredRequests();
    const first = store.setPrimary('/work/api', 'bnd_orders');
    const second = store.setPrimary('/work/api', 'bnd_archive');
    await pending.waitFor(2);
    pending.resolvers[1]?.(Response.json({ ok: true }));
    await second;
    pending.resolvers[0]?.(Response.json({ ok: true }));
    expect(await first).toEqual({ ok: false, error: 'A newer primary update won' });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('bnd_archive');
  });

  test('resetForRuntimeSwitch clears state and invalidates in-flight responses', async () => {
    const requests = deferredRequests();
    const pending = useDbBindingStore.getState().setPrimary('/work/api', 'bnd_orders');
    await requests.waitFor(1);
    useDbBindingStore.setState({
      stateByDirectory: { '/work/api': { ...emptyDbDirectoryState, primaryId: 'bnd_orders' } },
      selectionBySession: { s1: 'bnd_orders' },
    });
    useDbBindingStore.getState().resetForRuntimeSwitch();
    requests.resolvers[0]?.(Response.json({ ok: true }));
    await pending;
    expect(useDbBindingStore.getState().stateByDirectory).toEqual({});
    expect(useDbBindingStore.getState().primaryByDirectory).toEqual({});
    expect(useDbBindingStore.getState().selectionBySession).toEqual({});
    expect(useDbBindingStore.getState().announcedBySession).toEqual({});
  });
});
