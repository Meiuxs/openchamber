import { describe, expect, test } from 'bun:test';

import type { DbBindingView } from '@/lib/db-bindings/dsn';
import { classifyMention, isFileMentionCandidate, isMentionDismissed, looksLikeFilePath, scanMentions } from '../composer/language/mentions';
import {
  buildDatabaseMentionChipMap,
  buildDbMentionContextText,
  dbMentionContextSignature,
  dbMentionEndpoint,
  dbMentionOptionOf,
  dbMentionTokenFor,
  isDbMentionName,
  listDbMentionOptions,
  resolveDbMentionBindings,
  scanDbMentions,
  uniqueDbMentionHandles,
} from './dbMentionModel';

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'dbh_orders',
  alias: 'Orders',
  engine: 'postgresql',
  host: 'db.orders.local',
  port: '5432',
  database: 'orders',
  username: 'orders_user',
  sslMode: 'require',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: { host: 'bastion.internal', port: 22, user: 'ops', auth: 'key', keyPath: '/home/ops/.ssh/secret_key' },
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

describe('database mention options', () => {
  test('lists usable bindings with endpoint metadata and markers', () => {
    const rows = listDbMentionOptions([
      binding({ id: 'dbh_orders', alias: 'Orders', readonly: true, sharedSlug: 'team-orders' }),
      binding({ id: 'dbh_archive', alias: 'Archive', readonly: false, ssh: null, engine: 'mysql', host: 'db.archive.local', port: '3306', database: 'archive' }),
      binding({ id: 'dbh_disabled', alias: 'Disabled', disabled: true }),
      binding({ id: 'dbh_missing_secret', alias: 'Missing secret', status: 'missingSecret' }),
      binding({ id: 'dbh_out_of_scope', alias: 'Out of scope', status: 'outOfScope' }),
    ], '');

    expect(rows.map((row) => row.handle)).toEqual(['dbh_orders', 'dbh_archive']);
    expect(rows[0]).toMatchObject({
      alias: 'Orders',
      engine: 'postgresql',
      endpoint: 'db.orders.local:5432/orders',
      readonly: true,
      shared: true,
      ssh: true,
    });
    expect(rows[1]).toMatchObject({
      alias: 'Archive',
      endpoint: 'db.archive.local:3306/archive',
      readonly: false,
      shared: false,
      ssh: false,
    });
  });

  test('filters by alias, host, database and engine without case sensitivity', () => {
    const bindings = [
      binding({ id: 'dbh_orders', alias: 'Orders', host: 'db.orders.local', database: 'sales_db', engine: 'postgresql' }),
      binding({ id: 'dbh_analytics', alias: 'Analytics', host: 'warehouse.local', database: 'metrics', engine: 'mysql', ssh: null }),
    ];

    expect(listDbMentionOptions(bindings, 'ORD').map((row) => row.handle)).toEqual(['dbh_orders']);
    expect(listDbMentionOptions(bindings, 'warehouse').map((row) => row.handle)).toEqual(['dbh_analytics']);
    expect(listDbMentionOptions(bindings, 'metrics').map((row) => row.handle)).toEqual(['dbh_analytics']);
    expect(listDbMentionOptions(bindings, 'MySQL').map((row) => row.handle)).toEqual(['dbh_analytics']);
    expect(listDbMentionOptions(bindings, '  ').map((row) => row.handle)).toEqual(['dbh_orders', 'dbh_analytics']);
    expect(listDbMentionOptions(bindings, 'missing')).toEqual([]);

    const sqlite = binding({ id: 'dbh_local', alias: 'Local', engine: 'sqlite', host: '', port: '', database: '/home/alice/private/shop.db' });
    expect(listDbMentionOptions([sqlite], 'SHOP').map((row) => row.handle)).toEqual(['dbh_local']);
    expect(listDbMentionOptions([sqlite], 'alice')).toEqual([]);
  });

  test('never exposes sqlite paths, credentials or connection secrets in endpoints', () => {
    const sqlite = binding({
      id: 'dbh_local',
      alias: 'Local',
      engine: 'sqlite',
      host: '',
      port: '',
      database: 'C:\\Users\\alice\\secrets\\workspace\\app.db?mode=ro',
    });
    const remote = binding({ username: 'admin', hasPassword: true, sslMode: 'require' });

    expect(dbMentionEndpoint(sqlite)).toBe('app.db');
    expect(dbMentionEndpoint({ ...sqlite, database: '/var/lib/app/data.sqlite3#fragment' })).toBe('data.sqlite3');
    expect(dbMentionEndpoint({ ...sqlite, database: 'file:./nested/local.db' })).toBe('local.db');
    expect(dbMentionOptionOf({ ...sqlite, alias: '/home/alice/private/shop.db' }).alias).toBe('shop.db');
    expect(JSON.stringify(dbMentionOptionOf({ ...sqlite, alias: '/home/alice/private/shop.db' }))).not.toContain('/home/');
    expect(dbMentionEndpoint(remote)).toBe('db.orders.local:5432/orders');

    const option = dbMentionOptionOf(sqlite);
    expect(option.endpoint).toBe('app.db');
    expect(JSON.stringify(option)).not.toContain('/Users/');
    expect(JSON.stringify(dbMentionOptionOf(remote))).not.toContain('admin');
    expect(JSON.stringify(dbMentionOptionOf(remote))).not.toContain('require');
    expect(dbMentionOptionOf(remote)).not.toHaveProperty('username');
    expect(dbMentionOptionOf(remote)).not.toHaveProperty('hasPassword');
  });
});

describe('database mention tokens', () => {
  test('identifies db: names and scans @db: tokens with boundaries and trailing punctuation', () => {
    expect(isDbMentionName('db:dbh_1')).toBe(true);
    expect(isDbMentionName('DB:dbh_1')).toBe(true);
    expect(isDbMentionName('src/db.ts')).toBe(false);

    const text = 'Compare @db:dbh_orders. with (@db:dbh_sales!), email@db:dbh_ignored and @db:dbh_orders';
    const tokens = scanDbMentions(text);
    expect(tokens.map((token) => token.handle)).toEqual(['dbh_orders', 'dbh_sales', 'dbh_orders']);
    expect(tokens.map((token) => text.slice(token.start, token.end))).toEqual(['@db:dbh_orders', '@db:dbh_sales', '@db:dbh_orders']);
    expect(uniqueDbMentionHandles(text)).toEqual(['dbh_orders', 'dbh_sales']);
    expect(dbMentionTokenFor('dbh_orders')).toBe('@db:dbh_orders');
  });

  test('keeps @db: tokens out of file and agent mention classification', () => {
    const classifier = {
      knownAgentNames: new Set(['build', 'db']),
      confirmedMentions: new Set<string>(),
    };
    const text = 'Use @db:dbh_orders and @src/app.ts';
    const tokens = scanMentions(text, classifier.confirmedMentions).map((token) => token.name);
    expect(tokens).toEqual(['db:dbh_orders', 'src/app.ts']);

    expect(classifyMention('db:dbh_orders', classifier)).toBeNull();
    expect(classifyMention('DB:dbh_orders', classifier)).toBeNull();
    expect(isFileMentionCandidate('db:dbh_orders', classifier)).toBe(false);
    expect(isFileMentionCandidate('db:dbh_orders.ts', classifier)).toBe(false);
    expect(looksLikeFilePath('db:dbh_orders', new Set(['db:dbh_orders']))).toBe(false);
    expect(classifyMention('src/app.ts', { ...classifier, confirmedMentions: new Set(['src/app.ts']) })).toBe('file');
    expect(isMentionDismissed('db:dbh_orders', classifier.confirmedMentions)).toBe(false);
  });
});

describe('database mention context', () => {
  const orders = binding({ id: 'dbh_orders', alias: 'Orders', readonly: true });
  const local = binding({
    id: 'dbh_local',
    alias: 'Local SQLite',
    engine: 'sqlite',
    host: '',
    port: '',
    database: '/home/alice/private/shop.db',
    ssh: null,
    readonly: false,
    username: 'root',
    hasPassword: false,
    sslMode: '',
  });

  test('resolves only usable bindings and marks missing ones unavailable', () => {
    const entries = resolveDbMentionBindings(['dbh_orders', 'dbh_disabled', 'dbh_gone'], [
      orders,
      binding({ id: 'dbh_disabled', disabled: true }),
    ]);
    expect(entries.map((entry) => [entry.handle, entry.binding?.id ?? null])).toEqual([
      ['dbh_orders', 'dbh_orders'],
      ['dbh_disabled', null],
      ['dbh_gone', null],
    ]);
  });

  test('builds a synthetic prompt listing aliases, endpoints, modes and per-source tool guidance', () => {
    const entries = resolveDbMentionBindings(['dbh_orders', 'dbh_local', 'dbh_gone'], [orders, local]);
    const text = buildDbMentionContextText(entries);

    expect(text).toContain('@db:dbh_orders');
    expect(text).toContain('alias Orders');
    expect(text).toContain('endpoint db.orders.local:5432/orders');
    expect(text).toContain('mode Read-only');
    expect(text).toContain('@db:dbh_local');
    expect(text).toContain('alias Local SQLite');
    expect(text).toContain('endpoint shop.db');
    expect(text).toContain('mode Read/write');
    expect(text).toContain('- @db:dbh_gone: unavailable in this project');
    expect(text).toContain('dbhub_execute_sql');
    expect(text).toContain('dbhub_search_objects');
    expect(text).toContain('source');
    expect(text.toLowerCase()).toContain('separately');
    expect(text.toLowerCase()).toContain('do not merge');

    expect(text).not.toContain('orders_user');
    expect(text).not.toContain('alice');
    expect(text).not.toContain('/home/');
    expect(text).not.toContain('secret_key');
    expect(text).not.toContain('bastion.internal');
    expect(text).not.toContain('root');
    expect(text).not.toContain('require');
    expect(buildDbMentionContextText([])).toBe('');
  });

  test('signatures change when references, modes or bindings change', () => {
    const base = resolveDbMentionBindings(['dbh_orders', 'dbh_local'], [orders, local]);
    const same = resolveDbMentionBindings(['dbh_orders', 'dbh_local'], [orders, local]);
    const readonlyFlipped = resolveDbMentionBindings(['dbh_orders', 'dbh_local'], [{ ...orders, readonly: false }, local]);
    const unavailable = resolveDbMentionBindings(['dbh_orders', 'dbh_local'], [orders]);

    expect(dbMentionContextSignature(base)).toBe(dbMentionContextSignature(same));
    expect(dbMentionContextSignature(base)).not.toBe(dbMentionContextSignature(readonlyFlipped));
    expect(dbMentionContextSignature(base)).not.toBe(dbMentionContextSignature(unavailable));
  });

  test('builds chip metadata with modes and unavailable markers', () => {
    const chips = buildDatabaseMentionChipMap([
      orders,
      local,
      binding({ id: 'dbh_disabled', alias: 'Disabled', disabled: true }),
    ], { readonly: 'Read-only', readwrite: 'Read/write' });

    expect(chips.get('dbh_orders')).toMatchObject({
      label: 'Orders',
      title: '@db:dbh_orders · Orders · db.orders.local:5432/orders · Read-only',
      readonly: true,
      modeLabel: 'Read-only',
      unavailable: false,
    });
    expect(chips.get('dbh_local')).toMatchObject({
      label: 'Local SQLite',
      modeLabel: 'Read/write',
      unavailable: false,
    });
    expect(chips.get('dbh_local')?.title).not.toContain('/home/alice');
    expect(chips.get('dbh_disabled')).toMatchObject({ unavailable: true });
  });
});
