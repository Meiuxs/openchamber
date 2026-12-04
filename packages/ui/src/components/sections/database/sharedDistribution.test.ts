import { describe, expect, test } from 'bun:test';

import {
  READONLY_ENV,
  REVISION_ENV,
  SHARED_ENV,
  type SharedDbDefinition,
} from '@/lib/db-bindings/dsn';
import type { McpDraft, McpServerWithScope } from '@/stores/useMcpConfigStore';

import { distributeSharedPointer } from './sharedDistribution';

const definition: SharedDbDefinition = {
  alias: 'team',
  engine: 'postgresql',
  host: 'db.local',
  port: '5432',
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

const target = (label: string, directory: string) => ({ label, directory });

const pointer = (alias: string): McpServerWithScope => ({
  name: `dbhub-${alias}`,
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub', '--config', '/data/x.readonly.toml'],
  environment: { [SHARED_ENV]: alias },
} as unknown as McpServerWithScope);

const harness = (input: {
  existing?: (directory: string) => McpServerWithScope | undefined;
  load?: (directory: string) => boolean;
  create?: (directory: string) => { ok: true } | { ok: false; message?: string };
} = {}) => {
  const created: Array<{ draft: McpDraft; directory: string }> = [];
  const loaded: string[] = [];
  const deps = {
    loadProject: async (directory: string) => {
      loaded.push(directory);
      return input.load?.(directory) ?? true;
    },
    existingServerOf: (directory: string) => input.existing?.(directory),
    createPointer: async (draft: McpDraft, directory: string) => {
      created.push({ draft, directory });
      return input.create?.(directory) ?? { ok: true as const };
    },
  };
  return { created, loaded, deps };
};

const run = async (
  targets: ReturnType<typeof target>[],
  deps: ReturnType<typeof harness>['deps'],
  npmRegistry: string | null = null,
) => distributeSharedPointer({
  definition,
  targets,
  version: '2.1.0',
  npmRegistry,
  deps,
});

describe('shared definition distribution', () => {
  test('creates a read-only pointer in every target', async () => {
    const { created, loaded, deps } = harness();
    const outcome = await run([target('Team API', '/work/api'), target('Billing', '/work/billing')], deps, 'https://npm.local');

    expect(outcome).toEqual({ enabled: ['Team API', 'Billing'], already: [], conflict: [], unavailable: [], failed: [] });
    expect(loaded).toEqual(['/work/api', '/work/billing']);
    expect(created.map((entry) => entry.directory)).toEqual(['/work/api', '/work/billing']);

    const draft = created[0]?.draft;
    expect(draft?.name).toBe('dbhub-team');
    expect(draft?.command).toEqual(['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', '/data/team.readonly.toml', '--transport', 'stdio']);
    const environment = Object.fromEntries((draft?.environment ?? []).map((entry) => [entry.key, entry.value]));
    expect(environment[SHARED_ENV]).toBe('team');
    expect(environment[READONLY_ENV]).toBe('1');
    expect(environment[REVISION_ENV]).toBe('2026-12-03T09:30:00.000Z');
    expect(environment.npm_config_registry).toBe('https://npm.local');
  });

  test('leaves an existing pointer or a name conflict alone', async () => {
    const { created, deps } = harness({
      existing: (directory) => (directory === '/work/api' ? pointer('team') : pointer('other')),
    });
    const outcome = await run([target('Team API', '/work/api'), target('Billing', '/work/billing')], deps);

    expect(outcome.already).toEqual(['Team API']);
    expect(outcome.conflict).toEqual(['Billing']);
    expect(outcome.enabled).toEqual([]);
    expect(created).toEqual([]);
  });

  test('reports a project whose config cannot be loaded', async () => {
    const { created, deps } = harness({ load: (directory) => directory !== '/work/gone' });
    const outcome = await run([target('Gone', '/work/gone')], deps);

    expect(outcome.unavailable).toEqual(['Gone']);
    expect(created).toEqual([]);
  });

  test('keeps enabling the rest when one project fails', async () => {
    const { deps } = harness({
      create: (directory) => (directory === '/work/api'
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
      targets: [target('Broken', '/work/broken'), target('Locked', '/work/locked')],
      version: '2.1.0',
      npmRegistry: null,
      deps: {
        loadProject: async (directory) => {
          if (directory === '/work/broken') throw new Error('boom');
          return true;
        },
        existingServerOf: () => undefined,
        createPointer: async (_draft, directory) => {
          if (directory === '/work/locked') throw new Error('read-only');
          return { ok: true };
        },
      },
    });

    expect(outcome.unavailable).toEqual(['Broken']);
    expect(outcome.failed).toEqual([{ project: 'Locked', error: 'read-only' }]);
  });
});
