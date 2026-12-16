import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { useDbBindingStore } from './useDbBindingStore';

const originalFetch = globalThis.fetch;

const installFetch = (impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | Response) => {
  // SAFETY: the test double implements the request/response contract of the store's fetch calls.
  globalThis.fetch = (async (input, init) => await impl(input, init)) as typeof fetch;
};

beforeEach(() => {
  useDbBindingStore.setState({
    primaryByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('useDbBindingStore', () => {
  test('keeps a per-session selection and its announced marker', () => {
    const store = useDbBindingStore.getState();
    store.setSelection('s1', 'dbhub-orders');
    store.markAnnounced('s1', 'dbhub-orders');
    expect(useDbBindingStore.getState().selectionBySession.s1).toBe('dbhub-orders');
    expect(useDbBindingStore.getState().announcedBySession.s1).toBe('dbhub-orders');
  });

  test('changing the selection forgets what was announced', () => {
    const store = useDbBindingStore.getState();
    store.markAnnounced('s1', 'dbhub-orders');
    store.setSelection('s1', 'dbhub-archive');
    expect(useDbBindingStore.getState().announcedBySession.s1).toBeUndefined();
  });

  test('forgetting a session drops both maps', () => {
    const store = useDbBindingStore.getState();
    store.setSelection('s1', 'dbhub-orders');
    store.markAnnounced('s1', 'dbhub-orders');
    store.forgetSession('s1');
    expect(useDbBindingStore.getState().selectionBySession.s1).toBeUndefined();
    expect(useDbBindingStore.getState().announcedBySession.s1).toBeUndefined();
  });

  test('loads the alias from the server and stores the entry name', async () => {
    installFetch(() => new Response(JSON.stringify({ ok: true, alias: 'orders' }), { status: 200 }));
    await useDbBindingStore.getState().loadPrimary('/tmp/project');
    expect(useDbBindingStore.getState().primaryByDirectory['/tmp/project']).toBe('dbhub-orders');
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

  test('loadPrimary keeps the cached primary when the request fails', async () => {
    const store = useDbBindingStore.getState();
    bindPrimary(store, '/work/api');
    respondWith(() => Response.json({ ok: false, error: 'down' }, { status: 500 }));
    await store.loadPrimary('/work/api');
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-orders');

    respondWith(() => { throw new Error('offline'); });
    await store.loadPrimary('/work/api');
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-orders');

    respondWith(() => new Response('not json', { status: 200 }));
    await store.loadPrimary('/work/api');
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-orders');
  });

  test('loadPrimary ignores a stale response that resolves after a newer request', async () => {
    const store = useDbBindingStore.getState();
    const pending = deferredRequests();
    const first = store.loadPrimary('/work/api');
    const second = store.loadPrimary('/work/api');
    await pending.waitFor(2);
    pending.resolvers[1]?.(Response.json({ ok: true, alias: 'archive' }));
    await second;
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-archive');
    pending.resolvers[0]?.(Response.json({ ok: true, alias: 'orders' }));
    await first;
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-archive');
  });

  test('setPrimary writes the alias, clears with DELETE and reports failures without changing state', async () => {
    const store = useDbBindingStore.getState();
    const calls: Array<{ method: string; body: string | null }> = [];
    respondWith((_url, init) => {
      calls.push({ method: init?.method ?? 'GET', body: init?.body ? String(init.body) : null });
      return Response.json({ ok: true });
    });
    expect(await store.setPrimary('/work/api', 'dbhub-orders')).toEqual({ ok: true });
    expect(calls.at(-1)).toEqual({ method: 'PUT', body: JSON.stringify({ alias: 'orders' }) });
    expect(await store.setPrimary('/work/api', null)).toEqual({ ok: true });
    expect(calls.at(-1)).toEqual({ method: 'DELETE', body: null });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBeNull();

    respondWith(() => Response.json({ ok: false, error: 'That binding does not exist' }, { status: 400 }));
    const failed = await store.setPrimary('/work/api', 'dbhub-missing');
    expect(failed).toEqual({ ok: false, error: 'That binding does not exist' });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBeNull();
  });

  test('setPrimary ignores a response superseded by a newer write', async () => {
    const store = useDbBindingStore.getState();
    const pending = deferredRequests();
    const first = store.setPrimary('/work/api', 'dbhub-orders');
    const second = store.setPrimary('/work/api', 'dbhub-archive');
    await pending.waitFor(2);
    pending.resolvers[1]?.(Response.json({ ok: true }));
    await second;
    pending.resolvers[0]?.(Response.json({ ok: true }));
    expect(await first).toEqual({ ok: false, error: 'A newer primary update won' });
    expect(useDbBindingStore.getState().primaryByDirectory['/work/api']).toBe('dbhub-archive');
  });

  test('resetForRuntimeSwitch clears state and invalidates in-flight responses', async () => {
    const requests = deferredRequests();
    const pending = useDbBindingStore.getState().setPrimary('/work/api', 'dbhub-orders');
    await requests.waitFor(1);
    useDbBindingStore.setState({ selectionBySession: { s1: 'dbhub-orders' } });
    useDbBindingStore.getState().resetForRuntimeSwitch();
    requests.resolvers[0]?.(Response.json({ ok: true }));
    await pending;
    expect(useDbBindingStore.getState().primaryByDirectory).toEqual({});
    expect(useDbBindingStore.getState().selectionBySession).toEqual({});
    expect(useDbBindingStore.getState().announcedBySession).toEqual({});
  });
});

const bindPrimary = (store: ReturnType<typeof useDbBindingStore.getState>, directory: string) => {
  useDbBindingStore.setState({
    ...store,
    primaryByDirectory: { ...store.primaryByDirectory, [directory]: 'dbhub-orders' },
  });
};
