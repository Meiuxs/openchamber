import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { createSharedBindingStore, sharedConfigPathOf, type SharedBindingInput } from './shared-bindings.js';

const toml = (readonly: boolean) => [
  '[[sources]]',
  'id = "default"',
  'dsn = "mysql://u:p@db.local:3306/orders"',
  '',
  '[[tools]]',
  'name = "execute_sql"',
  'source = "default"',
  `readonly = ${readonly ? 'true' : 'false'}`,
  '',
].join('\n');

const input = (overrides: Partial<SharedBindingInput> = {}): SharedBindingInput => ({
  alias: 'orders',
  engine: 'mysql' as const,
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '' as const,
  tomlReadonly: toml(true),
  tomlReadwrite: toml(false),
  ...overrides,
});

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-db-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe('shared binding store', () => {
  test('creates, reads, lists, updates and removes a definition', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const created = await store.create(input());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.definition.readonlyConfigPath.endsWith('orders.readonly.toml')).toBe(true);
      expect(created.definition.readwriteConfigPath.endsWith('orders.readwrite.toml')).toBe(true);
      expect(await store.read('orders')).toMatchObject({ alias: 'orders', host: 'db.local' });
      expect((await store.list()).map((entry) => entry.alias)).toEqual(['orders']);
      expect(await readFile(path.join(dir, 'orders.readonly.toml'), 'utf8')).toContain('readonly = true');

      const updated = await store.update('orders', input({ host: 'db2.local' }));
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.definition.createdAt).toBe(created.definition.createdAt);
      expect((await store.read('orders'))?.host).toBe('db2.local');

      expect(await store.remove('orders')).toEqual({ ok: true, removed: true });
      expect(await store.read('orders')).toBeNull();
      expect(await store.list()).toEqual([]);
    });
  });

  test('rejects duplicates, bad slugs and mismatched TOML modes', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      expect((await store.create(input())).ok).toBe(true);
      expect(await store.create(input())).toMatchObject({ ok: false, code: 'exists' });
      expect(await store.create(input({ alias: '../x' }))).toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'new', tomlReadonly: toml(false) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'big', tomlReadonly: 'x'.repeat(9 * 1024) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.update('missing', input({ alias: 'missing' })))
        .toMatchObject({ ok: false, code: 'not-found' });
    });
  });

  test('persists and clears the projects a shared database is visible to', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const created = await store.create(input({ projectIds: ['path_a', 'path_b', 'path_a'] }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.definition.projectIds).toEqual(['path_a', 'path_b']);
      expect((await store.list())[0]?.projectIds).toEqual(['path_a', 'path_b']);

      const cleared = await store.update('orders', input({ host: 'db2.local' }));
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) return;
      expect(cleared.definition.projectIds).toBeUndefined();
      expect((await store.read('orders'))?.projectIds).toBeUndefined();
    });
  });

  test('rejects an empty or oversized project scope', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      expect(await store.create(input({ projectIds: [] }))).toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({
        alias: 'many',
        projectIds: Array.from({ length: 201 }, (_, index) => `path_${index}`),
      }))).toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ projectIds: [''] }))).toMatchObject({ ok: false, code: 'invalid' });
    });
  });

  test('skips corrupt JSON when listing', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      await store.create(input());
      await writeFile(path.join(dir, 'broken.json'), '{not json', 'utf8');
      expect((await store.list()).map((entry) => entry.alias)).toEqual(['orders']);
      expect(await store.read('broken')).toBeNull();
    });
  });

  test('ignores non-absolute directories and bad slugs when building paths', () => {
    expect(sharedConfigPathOf('relative', 'orders', 'readonly')).toBeNull();
    expect(sharedConfigPathOf('/data/dbhub-shared', '../x', 'readonly')).toBeNull();
    expect(sharedConfigPathOf('/data/dbhub-shared', 'orders', 'readonly'))
      .toBe(path.join('/data/dbhub-shared', 'orders.readonly.toml'));
  });
});
