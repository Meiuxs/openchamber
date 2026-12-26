import { describe, expect, test } from 'bun:test';

import type { DbBindingView } from '@/lib/db-bindings/dsn';

import { distributeSharedPointer } from './sharedDistribution';

const definition = { slug: 'team', alias: 'team' };

const target = (label: string, directory: string) => ({ label, directory });

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'bnd_1',
  alias: 'other',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'app',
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
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  ...overrides,
});

const harness = (input: {
  bindings?: (directory: string) => readonly DbBindingView[] | null;
  loadThrows?: boolean;
  enable?: (directory: string) => { ok: true } | { ok: false; message?: string };
} = {}) => {
  const enabled: Array<{ directory: string; sharedSlug: string; readonly: boolean; dbhubVersion: string }> = [];
  const loaded: string[] = [];
  const deps = {
    loadProject: async (directory: string) => {
      loaded.push(directory);
      if (input.loadThrows) throw new Error('boom');
      return input.bindings ? input.bindings(directory) : [];
    },
    enableShared: async (call: { directory: string; sharedSlug: string; readonly: boolean; dbhubVersion: string }) => {
      enabled.push(call);
      return input.enable?.(call.directory) ?? { ok: true as const };
    },
  };
  return { enabled, loaded, deps };
};

const run = async (
  targets: ReturnType<typeof target>[],
  deps: ReturnType<typeof harness>['deps'],
) => distributeSharedPointer({
  definition,
  targets,
  version: '2.2.0',
  deps,
});

describe('shared definition distribution', () => {
  test('enables a read-only shared binding in every target using the v2 route', async () => {
    const { enabled, loaded, deps } = harness();
    const outcome = await run([target('Team API', '/work/api'), target('Billing', '/work/billing')], deps);

    expect(outcome).toEqual({ enabled: ['Team API', 'Billing'], already: [], conflict: [], unavailable: [], failed: [] });
    expect(loaded).toEqual(['/work/api', '/work/billing']);
    expect(enabled).toEqual([
      { directory: '/work/api', sharedSlug: 'team', readonly: true, dbhubVersion: '2.2.0' },
      { directory: '/work/billing', sharedSlug: 'team', readonly: true, dbhubVersion: '2.2.0' },
    ]);
  });

  test('leaves an existing shared enable or a name conflict alone', async () => {
    const { enabled, deps } = harness({
      bindings: (directory) => (directory === '/work/api'
        ? [binding({ id: 'bnd_team', alias: 'team', sharedSlug: 'team' })]
        : [binding({ id: 'bnd_other', alias: 'team', sharedSlug: null })]),
    });
    const outcome = await run([target('Team API', '/work/api'), target('Billing', '/work/billing')], deps);

    expect(outcome.already).toEqual(['Team API']);
    expect(outcome.conflict).toEqual(['Billing']);
    expect(outcome.enabled).toEqual([]);
    expect(enabled).toEqual([]);
  });

  test('reports a project whose state cannot be loaded', async () => {
    const { enabled, deps } = harness({ bindings: (directory) => directory === '/work/gone' ? null : [] });
    const outcome = await run([target('Gone', '/work/gone')], deps);

    expect(outcome.unavailable).toEqual(['Gone']);
    expect(enabled).toEqual([]);

    const thrown = harness({ loadThrows: true });
    expect((await run([target('Broken', '/work/broken')], thrown.deps)).unavailable).toEqual(['Broken']);
  });

  test('keeps enabling the rest when one project fails', async () => {
    const { deps } = harness({
      enable: (directory) => (directory === '/work/api'
        ? { ok: false, message: 'permission denied' }
        : { ok: true }),
    });
    const outcome = await run([target('Team API', '/work/api'), target('Billing', '/work/billing')], deps);

    expect(outcome.enabled).toEqual(['Billing']);
    expect(outcome.failed).toEqual([{ project: 'Team API', error: 'permission denied' }]);
  });

  test('reports a project that throws instead of aborting the rest', async () => {
    const outcome = await distributeSharedPointer({
      definition,
      targets: [target('Locked', '/work/locked'), target('Other', '/work/other')],
      version: '2.2.0',
      deps: {
        loadProject: async () => [],
        enableShared: async ({ directory }) => {
          if (directory === '/work/locked') throw new Error('read-only');
          return { ok: true };
        },
      },
    });

    expect(outcome.enabled).toEqual(['Other']);
    expect(outcome.failed).toEqual([{ project: 'Locked', error: 'read-only' }]);
  });
});
