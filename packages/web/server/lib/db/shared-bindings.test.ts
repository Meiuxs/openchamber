import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { createSharedBindingStore, sharedConfigPathOf, validateSharedToml, type SharedBindingInput } from './shared-bindings.js';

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
  const sharedDir = path.join(dir, 'dbhub-shared');
  await mkdir(sharedDir, { recursive: true });
  try {
    await fn(sharedDir);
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

  test('treats an empty project scope as all projects and rejects invalid ids', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const created = await store.create(input({ projectIds: [] }));
      expect(created.ok).toBe(true);
      if (created.ok) expect(created.definition.projectIds).toBeUndefined();
      expect(await store.create(input({
        alias: 'many',
        projectIds: Array.from({ length: 201 }, (_, index) => `path_${index}`),
      }))).toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'blank', projectIds: [''] }))).toMatchObject({ ok: false, code: 'invalid' });
    });
  });

  test('reports corrupt JSON and TOML problems while still listing valid definitions', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      await store.create(input());
      await writeFile(path.join(dir, 'broken.json'), '{not json', 'utf8');
      await rm(path.join(dir, 'orders.readonly.toml'));
      const status = await store.listStatus();
      expect(status.definitions.map((entry) => entry.alias)).toEqual(['orders']);
      expect(status.problems).toEqual(expect.arrayContaining([
        expect.objectContaining({ alias: 'broken', kind: 'json' }),
        expect.objectContaining({ alias: 'orders', kind: 'toml-missing', mode: 'readonly' }),
      ]));
      expect(await store.read('broken')).toBeNull();
      expect(await store.remove('broken')).toEqual({ ok: true, removed: true });
      expect(await store.remove('orders')).toEqual({ ok: true, removed: true });
    });
  });

  test('requires the store directory to be the dbhub-shared directory', () => {
    expect(() => createSharedBindingStore('relative/dbhub-shared')).toThrow();
    expect(() => createSharedBindingStore('/tmp/not-shared')).toThrow();
  });

  test('ignores non-absolute directories and bad slugs when building paths', () => {
    expect(sharedConfigPathOf('relative', 'orders', 'readonly')).toBeNull();
    expect(sharedConfigPathOf('/data/dbhub-shared', '../x', 'readonly')).toBeNull();
    expect(sharedConfigPathOf('/data/dbhub-shared', 'orders', 'readonly'))
      .toBe(path.join('/data/dbhub-shared', 'orders.readonly.toml'));
  });
});


describe('shared binding store concurrency and validation bounds', () => {
  test('serializes concurrent mutations of one slug without leaving temp files', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const [first, second] = await Promise.all([
        store.create(input()),
        store.create(input()),
      ]);
      expect([first.ok, second.ok].sort()).toEqual([false, true]);
      expect([first, second].find((result) => !result.ok)).toMatchObject({ ok: false, code: 'exists' });

      const updates = await Promise.all(Array.from({ length: 8 }, (_, index) =>
        store.update('orders', input({ host: `db${index}.local` }))));
      expect(updates.every((result) => result.ok)).toBe(true);
      const final = await store.read('orders');
      expect(final?.host).toMatch(/^db\d\.local$/);
      expect(await readFile(path.join(dir, 'orders.json'), 'utf8')).toContain(final?.host);
      const names = await readdir(dir);
      expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });
  });

  test('creates a missing shared directory under concurrent callers', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-race-'));
    try {
      const sharedDir = path.join(root, 'dbhub-shared');
      const store = createSharedBindingStore(sharedDir);
      const results = await Promise.all([
        store.create(input({ alias: 'alpha' })),
        store.create(input({ alias: 'beta' })),
      ]);
      expect(results.map((result) => result.ok)).toEqual([true, true]);
      expect((await store.list()).map((entry) => entry.alias).sort()).toEqual(['alpha', 'beta']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('validates TOML structure without being fooled by comments', () => {
    expect(validateSharedToml([
      '# [[tools]] name = "execute_sql" readonly = true',
      '[[sources]]',
      'id = "default" # inline comment',
      'dsn = "mysql://u:p@db.local:3306/orders"',
      '[[tools]]',
      'name = "execute_sql" # comment with readonly = false',
      'source = "default"',
      'readonly = true',
    ].join('\n'), true)).toBeNull();
    expect(validateSharedToml([
      '[[sources]]',
      '# dsn = "mysql://u:p@db.local:3306/orders"',
      'id = "default"',
    ].join('\n'), true)).toContain('no database source');
    expect(validateSharedToml([
      '[[sources]]',
      'id = "default"',
      'dsn = "mysql://u:p@db.local:3306/orders"',
      '[[tools]]',
      'name = "execute_sql"',
      '# readonly = true',
    ].join('\n'), true)).toContain('wrong readonly mode');
  });

  test('rejects values beyond the persisted schema limits', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      expect(await store.create(input({ alias: 'long-host', host: 'h'.repeat(256) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'long-db', database: 'd'.repeat(256) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'long-user', username: 'u'.repeat(256) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'long-pass', password: 'p'.repeat(1025) })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'long-id', projectIds: ['p'.repeat(513)] })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'bad-port', port: '70000' })))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await store.create(input({ alias: 'blank-host', host: '   ' })))
        .toMatchObject({ ok: false, code: 'invalid' });
    });
  });

  test('reports a shared TOML path that is a directory or symlink as unsafe', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir);
      const created = await store.create(input());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      await rm(created.definition.readonlyConfigPath);
      await mkdir(created.definition.readonlyConfigPath);
      const status = await store.listStatus();
      expect(status.problems).toEqual(expect.arrayContaining([
        expect.objectContaining({ alias: 'orders', kind: 'toml-unsafe', mode: 'readonly' }),
      ]));
    });
  });

  test('refuses a shared directory path that is a regular file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-file-'));
    try {
      const sharedDir = path.join(root, 'dbhub-shared');
      await writeFile(sharedDir, 'not a directory', 'utf8');
      const store = createSharedBindingStore(sharedDir);
      expect(await store.create(input())).toMatchObject({ ok: false, code: 'io' });
      await expect(store.listStatus()).rejects.toThrow('not safe');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
