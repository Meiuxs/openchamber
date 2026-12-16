import { mkdtemp, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { createSharedBindingStore, type SharedBindingInput } from './shared-bindings.js';

const control = { failJsonRename: false };

const ops = {
  rename: async (from: string, to: string): Promise<void> => {
    if (control.failJsonRename && to.endsWith('.json')) {
      throw Object.assign(new Error('injected rename failure'), { code: 'EACCES' });
    }
    await rename(from, to);
  },
};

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
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '',
  tomlReadonly: toml(true),
  tomlReadwrite: toml(false),
  ...overrides,
});

const roots: string[] = [];
const withDir = async (run: (dir: string) => Promise<void>) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-shared-failure-'));
  roots.push(root);
  const dir = path.join(root, 'dbhub-shared');
  await mkdir(dir, { recursive: true });
  await run(dir);
};

afterEach(async () => {
  control.failJsonRename = false;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('shared binding store write failures', () => {
  test('rolls back a failed update and removes the failed temp file', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir, ops);
      expect((await store.create(input())).ok).toBe(true);
      const snapshot = await Promise.all([
        readFile(path.join(dir, 'orders.json'), 'utf8'),
        readFile(path.join(dir, 'orders.readonly.toml'), 'utf8'),
        readFile(path.join(dir, 'orders.readwrite.toml'), 'utf8'),
      ]);

      control.failJsonRename = true;
      const updated = await store.update('orders', input({ host: 'db2.local' }));
      expect(updated).toMatchObject({ ok: false, code: 'io' });

      const after = await Promise.all([
        readFile(path.join(dir, 'orders.json'), 'utf8'),
        readFile(path.join(dir, 'orders.readonly.toml'), 'utf8'),
        readFile(path.join(dir, 'orders.readwrite.toml'), 'utf8'),
      ]);
      expect(after).toEqual(snapshot);
      expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });
  });

  test('removes partial files after a failed create', async () => {
    await withDir(async (dir) => {
      const store = createSharedBindingStore(dir, ops);
      control.failJsonRename = true;
      const created = await store.create(input());
      expect(created).toMatchObject({ ok: false, code: 'io' });
      expect(await readdir(dir)).toEqual([]);
      expect(await store.list()).toEqual([]);
    });
  });
});
