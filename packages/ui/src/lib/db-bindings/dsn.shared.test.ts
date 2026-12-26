import { describe, expect, test } from 'bun:test';

import type { McpServerWithScope } from '@/stores/useMcpConfigStore';
import {
  bindingInputOf,
  bindingSignatureOf,
  dbBindingPromptFor,
  isSharedBindingPointer,
  listDbBindings,
  type DbBindingSpec,
  type DbBindingView,
} from './dsn';

const sharedBinding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'bnd_team',
  alias: 'team',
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
  sharedSlug: 'team',
  disabled: false,
  status: 'ready',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  ...overrides,
});

describe('shared binding v2 helpers', () => {
  test('recognizes legacy MCP shared pointers for the MCP page', () => {
    const pointer = {
      name: 'dbhub-orders',
      type: 'local',
      command: ['npx', '-y', '@bytebase/dbhub'],
      environment: { OPENCHAMBER_DB_SHARED: 'orders' },
    } as unknown as McpServerWithScope;
    expect(isSharedBindingPointer(pointer)).toBe(true);
    expect(isSharedBindingPointer({ ...pointer, environment: {} })).toBe(false);
  });

  test('sharedSlug participates in the prompt signature and source handle', () => {
    const list = listDbBindings([sharedBinding()]);
    expect(list).toHaveLength(1);
    const key = bindingSignatureOf(list[0]!);
    expect(key).toContain('|team');
    expect(dbBindingPromptFor({
      bindings: list,
      primaryId: 'bnd_team',
      selectedId: null,
      announcedKey: key,
    })).toBeNull();
    expect(dbBindingPromptFor({
      bindings: list,
      primaryId: 'bnd_team',
      selectedId: null,
      announcedKey: 'other',
    })?.key).toBe(key);
  });

  test('a shared-enable binding is edited through its mode switch, not its fields', () => {
    expect(sharedBinding().sharedSlug).toBe('team');
    expect(bindingInputOf({
      id: 'bnd_team',
      alias: 'team',
      engine: 'mysql',
      host: 'db.local',
      port: '3306',
      database: 'app',
      username: 'u',
      password: '',
      sslMode: '',
      readonly: true,
      dbhubVersion: '2.2.0',
      maxRows: null,
      queryTimeout: 60,
      ssh: null,
      hasPassword: true,
      hasSshPassword: false,
      hasSshPassphrase: false,
      shared: true,
    } as DbBindingSpec).readonly).toBe(true);
  });

  test('shared bindings with missing definitions are not offered to sessions', () => {
    expect(listDbBindings([sharedBinding({ status: 'definitionMissing' })])).toEqual([]);
  });
});
