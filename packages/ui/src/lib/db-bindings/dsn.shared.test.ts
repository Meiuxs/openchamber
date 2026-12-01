import { describe, expect, test } from 'bun:test';

import type { McpServerWithScope } from '@/stores/useMcpConfigStore';
import {
  bindingSignatureOf,
  buildSharedPointerDraft,
  dbBindingPromptFor,
  dsnOfSharedDefinition,
  listDbBindings,
  readDbBindingSpec,
  sharedInputOf,
  sharedModeOfServer,
  sharedSlugOfServer,
  sharedConfigPathOfServer,
  type SharedDbDefinition,
} from './dsn';

const definition: SharedDbDefinition = {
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
  updatedAt: '2026-12-01T01:00:00.000Z',
  readonlyConfigPath: '/data/dbhub-shared/orders.readonly.toml',
  readwriteConfigPath: '/data/dbhub-shared/orders.readwrite.toml',
};

const pointer = (overrides: Record<string, unknown> = {}): McpServerWithScope => ({
  name: 'dbhub-orders',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', definition.readonlyConfigPath, '--transport', 'stdio'],
  environment: {
    OPENCHAMBER_DB_SHARED: 'orders',
    OPENCHAMBER_DB_READONLY: '1',
    OPENCHAMBER_DB_REVISION: definition.updatedAt,
  },
  ...overrides,
} as unknown as McpServerWithScope);

describe('shared binding resolution', () => {
  test('builds a spec from the shared definition and the project mode', () => {
    expect(sharedSlugOfServer(pointer())).toBe('orders');
    expect(sharedConfigPathOfServer(pointer())).toBe(definition.readonlyConfigPath);
    expect(sharedModeOfServer(pointer())).toBe('readonly');
    expect(readDbBindingSpec(pointer(), { orders: definition })).toMatchObject({
      alias: 'orders',
      host: 'db.local',
      database: 'orders',
      readonly: true,
      dbhubVersion: '2.1.0',
      shared: true,
    });
    expect(readDbBindingSpec(pointer({
      environment: { OPENCHAMBER_DB_SHARED: 'orders', OPENCHAMBER_DB_READONLY: '0' },
    }), { orders: definition })?.readonly).toBe(false);
  });

  test('returns null when the definition is gone and filters it from the list', () => {
    expect(readDbBindingSpec(pointer(), {})).toBeNull();
    expect(listDbBindings([pointer()], {})).toEqual([]);
    expect(listDbBindings([pointer()], { orders: definition })).toHaveLength(1);
    expect(listDbBindings([pointer()], { orders: definition })[0]).toMatchObject({
      shared: true,
      revision: definition.updatedAt,
    });
  });

  test('builds a pointer draft without a DSN', () => {
    const draft = buildSharedPointerDraft({
      alias: 'orders',
      version: '2.1.0',
      readonly: false,
      configPath: definition.readwriteConfigPath,
      revision: definition.updatedAt,
      npmRegistry: 'https://npm.local/',
      disabled: true,
    });
    expect(draft.name).toBe('dbhub-orders');
    expect(draft.command).toEqual([
      'npx', '-y', '@bytebase/dbhub@2.1.0', '--config', definition.readwriteConfigPath, '--transport', 'stdio',
    ]);
    expect(draft.environment.some((entry) => entry.key === 'OPENCHAMBER_DB_SHARED' && entry.value === 'orders')).toBe(true);
    expect(draft.environment.some((entry) => entry.key === 'OPENCHAMBER_DB_READONLY' && entry.value === '0')).toBe(true);
    expect(draft.environment.some((entry) => entry.key === 'DSN')).toBe(false);
    expect(draft.disabled).toBe(true);
  });

  test('changes the announcement key when the definition revision changes', () => {
    const first = bindingSignatureOf(listDbBindings([pointer()], { orders: definition })[0]!);
    const changed = bindingSignatureOf(listDbBindings([pointer()], {
      orders: { ...definition, updatedAt: '2026-12-01T02:00:00.000Z' },
    })[0]!);
    expect(first).not.toBe(changed);
    expect(dbBindingPromptFor({
      bindings: listDbBindings([pointer()], { orders: definition }),
      primaryName: 'dbhub-orders',
      selectedEntry: null,
      announcedKey: first,
    })).toBeNull();
    expect(dbBindingPromptFor({
      bindings: listDbBindings([pointer()], { orders: definition }),
      primaryName: 'dbhub-orders',
      selectedEntry: null,
      announcedKey: 'other',
    })?.key).toBe(first);
  });

  test('turns a saved binding into shared input with both TOMLs', () => {
    const spec = readDbBindingSpec(pointer(), { orders: definition })!;
    const input = sharedInputOf({ ...spec, password: 'secret' });
    expect(input.tomlReadonly).toContain('readonly = true');
    expect(input.tomlReadwrite).toContain('readonly = false');
    expect(input.alias).toBe('orders');
    expect(dsnOfSharedDefinition(definition)).toBe('mysql://u:p@db.local:3306/orders');
  });
});
