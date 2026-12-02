import { describe, expect, test } from 'bun:test';

import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

import {
  isSharedPointerMisconfigured,
  isSharedPointerStale,
  sharedDefinitionsToEnable,
  sharedScopePayload,
} from './databaseSharedLogic';

const definition = (alias: string, projectIds?: string[]): SharedDbDefinition => ({
  alias,
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: alias,
  username: 'u',
  password: 'p',
  sslMode: '',
  ...(projectIds ? { projectIds } : {}),
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T01:00:00.000Z',
  readonlyConfigPath: `/d/${alias}.readonly.toml`,
  readwriteConfigPath: `/d/${alias}.readwrite.toml`,
});

const pointer = (overrides: Record<string, unknown> = {}): McpServerWithScope => ({
  name: 'dbhub-a',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub', '--config', '/d/a.readonly.toml', '--transport', 'stdio'],
  environment: { OPENCHAMBER_DB_SHARED: 'a', OPENCHAMBER_DB_REVISION: '2026-12-01T01:00:00.000Z' },
  ...overrides,
} as unknown as McpServerWithScope);

describe('database shared logic', () => {
  test('lists definitions that have no project pointer yet', () => {
    const definitions = [definition('a'), definition('b')];
    expect(sharedDefinitionsToEnable(definitions, [])).toHaveLength(2);
    expect(sharedDefinitionsToEnable(definitions, [pointer()]).map((entry) => entry.alias)).toEqual(['b']);
  });

  test('offers only the definitions whose scope includes the current project', () => {
    const definitions = [
      definition('everywhere'),
      definition('team', ['path_a', 'path_b']),
    ];
    expect(sharedDefinitionsToEnable(definitions, [], 'path_a').map((entry) => entry.alias))
      .toEqual(['everywhere', 'team']);
    expect(sharedDefinitionsToEnable(definitions, [], 'path_c').map((entry) => entry.alias))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [], null).map((entry) => entry.alias))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [
      pointer({ environment: { OPENCHAMBER_DB_SHARED: 'team' } }),
    ], 'path_a').map((entry) => entry.alias)).toEqual(['everywhere']);
  });

  test('sends no project list when every project may see the definition', () => {
    expect(sharedScopePayload(true, ['path_a'])).toBeUndefined();
    expect(sharedScopePayload(false, ['path_a', 'path_b'])).toEqual(['path_a', 'path_b']);
  });

  test('marks a pointer stale when its revision differs from the definition', () => {
    expect(isSharedPointerStale(pointer(), definition('a'))).toBe(false);
    expect(isSharedPointerStale(pointer({ environment: { OPENCHAMBER_DB_SHARED: 'a', OPENCHAMBER_DB_REVISION: 'old' } }), definition('a'))).toBe(true);
    expect(isSharedPointerStale(pointer({ environment: { OPENCHAMBER_DB_SHARED: 'a' } }), definition('a'))).toBe(true);
  });

  test('detects a pointer whose config path is not one of the definition paths', () => {
    expect(isSharedPointerMisconfigured(pointer(), definition('a'))).toBe(false);
    expect(isSharedPointerMisconfigured(pointer({
      command: ['npx', '-y', '@bytebase/dbhub', '--config', '/old/a.readonly.toml'],
    }), definition('a'))).toBe(true);
    expect(isSharedPointerMisconfigured(pointer({ command: ['npx', '-y', '@bytebase/dbhub'] }), definition('a'))).toBe(true);
  });
});
