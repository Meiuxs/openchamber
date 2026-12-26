import { describe, expect, test } from 'bun:test';

import type { DbHealthEntry } from '@/lib/db-bindings/health';
import { sharedHealthKeyOf } from '@/lib/db-bindings/health';
import type { DbSharedView } from '@/lib/db-bindings/dsn';

import { createDbHealthStore } from './useDbHealthStore';

const definition: DbSharedView = {
  slug: 'team',
  alias: 'team',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'app',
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
  updatedAt: '2026-12-03T09:30:00.000Z',
};

const okEntry = (at: number): DbHealthEntry => ({ ok: true, at, source: 'probe' });

const harness = (options: { start?: number } = {}) => {
  let now = options.start ?? 1_000;
  const bindingCalls: string[] = [];
  const sharedCalls: string[] = [];
  let bindingResult: (bindingId: string) => Promise<DbHealthEntry> = async () => okEntry(now);
  const store = createDbHealthStore({
    probeBinding: async (input) => {
      bindingCalls.push(input.bindingId);
      return await bindingResult(input.bindingId);
    },
    probeShared: async (shared) => {
      sharedCalls.push(typeof shared === 'string' ? shared : (shared.slug ?? shared.alias ?? ''));
      return okEntry(now);
    },
  }, { now: () => now });
  return {
    store,
    bindingCalls,
    sharedCalls,
    setBindingResult: (next: (bindingId: string) => Promise<DbHealthEntry>) => {
      bindingResult = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const input = { directory: '/work/api', bindingId: 'bnd_orders' };

describe('useDbHealthStore', () => {
  test('probes once and serves the cached result inside the TTL', async () => {
    const { store, bindingCalls, advance } = harness();

    const first = await store.getState().probe(input);
    advance(30_000);
    const second = await store.getState().probe(input);

    expect(first?.ok).toBe(true);
    expect(second).toEqual(first);
    expect(bindingCalls).toEqual(['bnd_orders']);
    expect(store.getState().getHealth(input.directory, input.bindingId)?.ok).toBe(true);
  });

  test('probes again once the cached result is stale', async () => {
    const { store, bindingCalls, advance } = harness();

    await store.getState().probe(input);
    advance(60_000);
    await store.getState().probe(input);

    expect(bindingCalls).toEqual(['bnd_orders', 'bnd_orders']);
  });

  test('a forced probe ignores the cached result', async () => {
    const { store, bindingCalls } = harness();

    await store.getState().probe(input);
    await store.getState().probe({ ...input, force: true });

    expect(bindingCalls).toEqual(['bnd_orders', 'bnd_orders']);
  });

  test('an unforced probe reuses an in-flight request', async () => {
    let release: (entry: DbHealthEntry) => void = () => undefined;
    const { store, bindingCalls, setBindingResult } = harness();
    setBindingResult(() => new Promise((resolve) => {
      release = resolve;
    }));

    const first = store.getState().probe(input);
    const second = store.getState().probe(input);
    release(okEntry(1_000));
    const [a, b] = await Promise.all([first, second]);

    expect(bindingCalls).toEqual(['bnd_orders']);
    expect(a).toEqual(b);
    expect(store.getState().probing['/work/api::bnd_orders']).toBe(false);
  });

  test('a forced probe supersedes an in-flight one and stale answers do not win', async () => {
    let releaseFirst: (entry: DbHealthEntry) => void = () => undefined;
    let calls = 0;
    const { store, bindingCalls, setBindingResult } = harness();
    setBindingResult(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => { releaseFirst = resolve; });
      }
      return Promise.resolve(okEntry(2_000));
    });

    const first = store.getState().probe(input);
    const second = store.getState().probe({ ...input, force: true });
    const current = await second;
    releaseFirst({ ok: false, error: 'stale', at: 1_000, source: 'probe' });
    await first;

    expect(bindingCalls).toEqual(['bnd_orders', 'bnd_orders']);
    expect(store.getState().getHealth(input.directory, input.bindingId)).toEqual(current);
    expect(store.getState().probing['/work/api::bnd_orders']).toBe(false);
  });

  test('forgetting a binding invalidates its in-flight probe', async () => {
    let release: (entry: DbHealthEntry) => void = () => undefined;
    const { store, setBindingResult } = harness();
    setBindingResult(() => new Promise((resolve) => { release = resolve; }));

    const pending = store.getState().probe(input);
    store.getState().forget(input.directory, input.bindingId);
    release(okEntry(1_000));
    await pending;

    expect(store.getState().getHealth(input.directory, input.bindingId)).toBeUndefined();
    expect(store.getState().probing['/work/api::bnd_orders']).toBeUndefined();
  });

  test('records a failed probe instead of dropping it', async () => {
    const { store, setBindingResult } = harness();
    setBindingResult(async () => ({ ok: false, kind: 'connection', error: 'connect ECONNREFUSED', at: 1_000, source: 'probe' }));

    const entry = await store.getState().probe(input);

    expect(entry?.ok).toBe(false);
    expect(store.getState().getHealth(input.directory, input.bindingId)).toEqual({
      ok: false,
      kind: 'connection',
      error: 'connect ECONNREFUSED',
      at: 1_000,
      source: 'probe',
    });
  });

  test('records a query result as a passive health signal', () => {
    const { store } = harness();

    store.getState().recordQuery({ ...input, ok: false, error: 'dbhub exited before answering' });

    expect(store.getState().getHealth(input.directory, input.bindingId)).toEqual({
      ok: false,
      error: 'dbhub exited before answering',
      at: 1_000,
      source: 'execute',
    });
  });

  test('a query result supersedes an in-flight probe', async () => {
    let release: (entry: DbHealthEntry) => void = () => undefined;
    const { store, setBindingResult } = harness();
    setBindingResult(() => new Promise((resolve) => { release = resolve; }));

    const pending = store.getState().probe(input);
    store.getState().recordQuery({ ...input, ok: false, error: 'ECONNREFUSED', kind: 'connection' });
    release(okEntry(1_000));
    await pending;

    expect(store.getState().getHealth(input.directory, input.bindingId)).toEqual({
      ok: false,
      kind: 'connection',
      error: 'ECONNREFUSED',
      at: 1_000,
      source: 'execute',
    });
    expect(store.getState().probing['/work/api::bnd_orders']).toBeUndefined();
  });

  test('forgets a binding and its shared definition separately', async () => {
    const { store, sharedCalls } = harness();
    await store.getState().probe(input);
    await store.getState().probeShared(definition);
    expect(sharedCalls).toEqual(['team']);

    store.getState().forget(input.directory, input.bindingId);

    expect(store.getState().getHealth(input.directory, input.bindingId)).toBeUndefined();
    expect(store.getState().getHealth(null, 'shared:team')).toBeDefined();
    expect(store.getState().byKey[sharedHealthKeyOf('team')]?.ok).toBe(true);

    store.getState().forgetShared('team');
    expect(store.getState().byKey[sharedHealthKeyOf('team')]).toBeUndefined();
  });
});
