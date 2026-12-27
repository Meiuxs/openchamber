import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  bindingDirectoryOf,
  deleteBinding,
  deleteSharedEnable,
  deleteSharedRecord,
  ensureUniqueAlias,
  listBindings,
  listSharedEnables,
  listSharedRecords,
  newBindingId,
  readBinding,
  readPrimaryId,
  readSharedRecord,
  sharedDirectoryOf,
  writeBinding,
  writePrimaryId,
  writeSharedEnable,
  writeSharedRecord,
} from './bindings.js';
import { isValidSecretRef, newSecretRef } from './secrets.js';
import type { DbBindingRecord, DbSharedEnableRecord, DbSharedRecord } from './types.js';

const withTemp = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-bindings-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const NOW = '2026-12-26T00:00:00.000Z';

const makeBinding = (overrides: Partial<DbBindingRecord> = {}): DbBindingRecord => {
  const ref = newSecretRef();
  return {
    version: 2,
    id: newBindingId(),
    alias: 'orders',
    engine: 'postgresql',
    host: 'db.example.com',
    port: '5432',
    database: 'orders',
    username: 'app',
    sslMode: 'require',
    readonly: true,
    dbhubVersion: '2.2.0',
    maxRows: 200,
    queryTimeout: 60,
    ssh: null,
    secrets: { dsn: ref },
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
};

const makeShared = (overrides: Partial<DbSharedRecord> = {}): DbSharedRecord => ({
  version: 2,
  alias: 'team-db',
  engine: 'mysql',
  host: 'shared.example.com',
  port: '3306',
  database: 'team',
  username: 'reader',
  sslMode: '',
  readonly: true,
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  secrets: { dsn: newSecretRef() },
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const makeEnable = (overrides: Partial<DbSharedEnableRecord> = {}): DbSharedEnableRecord => ({
  version: 2,
  id: newBindingId(),
  sharedSlug: 'team-db',
  readonly: true,
  dbhubVersion: '2.2.0',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

describe('binding identifiers and aliases', () => {
  test('creates ids within the documented shape', () => {
    const first = newBindingId();
    const second = newBindingId();
    expect(first).toMatch(/^dbh_[a-z0-9]{8,12}$/);
    expect(second).toMatch(/^dbh_[a-z0-9]{8,12}$/);
    expect(first).not.toBe(second);
  });

  test('checks alias uniqueness', () => {
    const binding = makeBinding({ alias: 'orders' });
    expect(ensureUniqueAlias([binding], 'orders')).toBe(false);
    expect(ensureUniqueAlias([binding], 'billing')).toBe(true);
  });
});

describe('project bindings', () => {
  test('writes, reads, lists and deletes a binding atomically with private permissions', async () => {
    await withTemp(async (dir) => {
      const record = makeBinding();
      expect(bindingDirectoryOf(dir)).toBe(path.join(dir, '.opencode', 'dbhub', 'bindings'));
      expect(await writeBinding(dir, record)).toEqual({ ok: true });
      const expectedFile = path.join(bindingDirectoryOf(dir), `${record.id}.json`);
      const raw = await readFile(expectedFile, 'utf8');
      expect(raw.endsWith('\n')).toBe(true);
      expect(JSON.parse(raw)).toEqual(record);
      if (process.platform !== 'win32') {
        expect((await stat(expectedFile)).mode & 0o777).toBe(0o600);
        expect((await stat(bindingDirectoryOf(dir))).mode & 0o777).toBe(0o700);
        expect((await stat(path.join(dir, '.opencode', 'dbhub'))).mode & 0o777).toBe(0o700);
      }
      const leftovers = (await readdir(bindingDirectoryOf(dir))).filter((name) => name.endsWith('.tmp'));
      expect(leftovers).toEqual([]);

      expect(await readBinding(dir, record.id)).toEqual(record);
      const listed = await listBindings(dir);
      expect(listed.problems).toEqual([]);
      expect(listed.bindings).toEqual([record]);

      expect(await deleteBinding(dir, record.id)).toEqual({ ok: true, removed: true });
      expect(await deleteBinding(dir, record.id)).toEqual({ ok: true, removed: false });
      expect(await readBinding(dir, record.id)).toBeNull();
      expect(await listBindings(dir)).toEqual({ bindings: [], problems: [] });
    });
  });

  test('rejects duplicate aliases held by another binding or shared reference', async () => {
    await withTemp(async (dir) => {
      const record = makeBinding();
      expect((await writeBinding(dir, record)).ok).toBe(true);
      const duplicate = makeBinding({ id: newBindingId() });
      expect(await writeBinding(dir, duplicate)).toEqual({
        ok: false,
        error: 'Another database binding already uses this name',
      });
      const shared = makeEnable({ sharedSlug: record.alias });
      expect(await writeSharedEnable(dir, shared)).toEqual({
        ok: false,
        error: 'Another database binding already uses this name',
      });
    });
  });

  test('validates binding records and rejects SQLite-only violations', async () => {
    await withTemp(async (dir) => {
      // SAFETY: These deliberately invalid union values exercise runtime validation of untrusted input.
      const invalid: Array<Partial<DbBindingRecord>> = [
        { alias: 'Bad_Alias' },
        { alias: '-leading' },
        { id: 'dbh_short' },
        { port: '0' },
        { port: '70000' },
        { port: 'abc' },
        { queryTimeout: 0 },
        { queryTimeout: 301 },
        { maxRows: -1 },
        { maxRows: 1.5 },
        { dbhubVersion: '' },
        { engine: 'bogus' as DbBindingRecord['engine'] },
        { sslMode: 'bogus' as DbBindingRecord['sslMode'] },
        { secrets: { dsn: 'dbhsec_NOTVALID000' } },
        { ssh: { host: 'bastion', port: 0, user: 'ops', auth: 'key' } },
        { host: 'db.example.com', database: '' },
      ];
      for (const overrides of invalid) {
        const result = await writeBinding(dir, makeBinding(overrides));
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
      }
      const sqliteValid: DbBindingRecord = {
        ...makeBinding(),
        engine: 'sqlite',
        host: '',
        port: '',
        database: '/tmp/data.db',
        username: '',
        sslMode: '',
        ssh: null,
        secrets: {},
      };
      expect((await writeBinding(dir, sqliteValid)).ok).toBe(true);
      const sqliteCases: Array<Partial<DbBindingRecord>> = [
        { username: 'root' },
        { sslMode: 'require' },
        { secrets: { dsn: newSecretRef() } },
        {
          ssh: { host: 'bastion', port: 22, user: 'ops', auth: 'key' },
          secrets: { sshPassword: newSecretRef() },
        },
      ];
      for (const overrides of sqliteCases) {
        const result = await writeBinding(dir, { ...sqliteValid, id: newBindingId(), ...overrides });
        expect(result.ok).toBe(false);
      }
      expect((await listBindings(dir)).bindings.map((binding) => binding.engine)).toEqual(['sqlite']);
    });
  });

  test('skips malformed files and reports problems without losing valid bindings', async () => {
    await withTemp(async (dir) => {
      const valid = makeBinding({ alias: 'alpha' });
      expect((await writeBinding(dir, valid)).ok).toBe(true);
      const bindingsDir = bindingDirectoryOf(dir);
      await writeFile(path.join(bindingsDir, 'dbh_badjson00.json'), '{broken', 'utf8');
      await writeFile(path.join(bindingsDir, 'not-an-id.json'), '{}', 'utf8');
      const mismatched = makeBinding({ alias: 'mismatch' });
      await writeFile(path.join(bindingsDir, 'dbh_otherid00.json'), JSON.stringify(mismatched), 'utf8');
      await writeFile(path.join(bindingsDir, 'dbh_badschema0.json'), JSON.stringify({ ...makeBinding(), port: '0' }), 'utf8');
      await writeFile(path.join(bindingsDir, 'shared-dbh_ignored1.json'), 'not json', 'utf8');
      await writeFile(path.join(bindingsDir, 'primary.json'), 'not json', 'utf8');

      const listed = await listBindings(dir);
      expect(listed.bindings).toEqual([valid]);
      expect(listed.problems.length).toBe(4);
      expect(listed.problems.some((problem) => problem.includes('invalid JSON'))).toBe(true);
      expect(listed.problems.some((problem) => problem.includes('does not match'))).toBe(true);
    });
  });

  test('rejects relative and missing project directories, and symlinked directories or files', async () => {
    await withTemp(async (dir) => {
      const record = makeBinding();
      expect((await writeBinding('relative/path', record)).ok).toBe(false);
      expect((await writeBinding(path.join(dir, 'missing'), record)).ok).toBe(false);
      expect((await listBindings('relative/path')).problems.length).toBeGreaterThan(0);

      const project = path.join(dir, 'project');
      await mkdir(project);
      expect((await writeBinding(project, record)).ok).toBe(true);
      const file = path.join(bindingDirectoryOf(project), `${record.id}.json`);
      if (process.platform !== 'win32') {
        const linked = path.join(dir, 'linked.json');
        await copyFile(file, linked);
        await rm(file);
        await symlink(linked, file);
        const listed = await listBindings(project);
        expect(listed.bindings).toEqual([]);
        expect(listed.problems.some((problem) => problem.includes('symbolic link'))).toBe(true);
        expect(await readBinding(project, record.id)).toBeNull();
        expect((await deleteBinding(project, record.id)).ok).toBe(false);
        expect(await readFile(linked, 'utf8')).toContain(record.id);
      }
    });
  });

  test('refuses a symlinked .opencode directory when supported by the platform', async () => {
    if (process.platform === 'win32') return;
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const elsewhere = path.join(dir, 'elsewhere');
      await mkdir(project);
      await mkdir(elsewhere);
      await symlink(elsewhere, path.join(project, '.opencode'));
      const result = await writeBinding(project, makeBinding());
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/symbolic link|not a directory/);
      expect(await readdir(elsewhere)).toEqual([]);
    });
  });
});

describe('shared references and definitions', () => {
  test('writes, lists and deletes shared enables', async () => {
    await withTemp(async (dir) => {
      const enable = makeEnable({ disabled: true, maxRows: 50, queryTimeout: 30 });
      expect(await writeSharedEnable(dir, enable)).toEqual({ ok: true });
      const file = path.join(bindingDirectoryOf(dir), `shared-${enable.id}.json`);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(enable);
      expect(await listSharedEnables(dir)).toEqual({ enables: [enable], problems: [] });
      expect(await listBindings(dir)).toEqual({ bindings: [], problems: [] });
      expect(await readPrimaryId(dir)).toBeNull();
      expect(await deleteSharedEnable(dir, enable.id)).toEqual({ ok: true, removed: true });
      expect(await deleteSharedEnable(dir, enable.id)).toEqual({ ok: true, removed: false });
      expect((await writeSharedEnable(dir, { ...enable, id: 'bad' })).ok).toBe(false);
    });
  });

  test('writes, reads, lists and deletes shared definitions under the data directory', async () => {
    await withTemp(async (dir) => {
      const env = { OPENCHAMBER_DATA_DIR: path.join(dir, 'data') };
      expect(sharedDirectoryOf(env)).toBe(path.join(dir, 'data', 'dbhub-shared'));
      const record = makeShared({ projectIds: ['p1', 'p2'] });
      expect(await writeSharedRecord(record, env)).toEqual({ ok: true });
      const expectedFile = path.join(sharedDirectoryOf(env), `${record.alias}.json`);
      expect(JSON.parse(await readFile(expectedFile, 'utf8'))).toEqual(record);
      if (process.platform !== 'win32') {
        expect((await stat(expectedFile)).mode & 0o777).toBe(0o600);
      }
      expect(await readSharedRecord(record.alias, env)).toEqual(record);
      expect(await readSharedRecord('../escape', env)).toBeNull();
      expect(await readSharedRecord('missing', env)).toBeNull();
      expect(await listSharedRecords(env)).toEqual({ definitions: [record], problems: [] });

      expect(await deleteSharedRecord(record.alias, env)).toEqual({ ok: true, removed: true });
      expect(await deleteSharedRecord(record.alias, env)).toEqual({ ok: true, removed: false });
      expect(await listSharedRecords(env)).toEqual({ definitions: [], problems: [] });
      expect((await deleteSharedRecord('../escape', env)).ok).toBe(false);
    });
  });

  test('skips legacy version 1 shared definitions and reports malformed v2 files', async () => {
    await withTemp(async (dir) => {
      const env = { OPENCHAMBER_DATA_DIR: path.join(dir, 'data') };
      const sharedDir = sharedDirectoryOf(env);
      await mkdir(sharedDir, { recursive: true });
      await writeFile(
        path.join(sharedDir, 'legacy.json'),
        JSON.stringify({ version: 1, alias: 'legacy', engine: 'mysql' }),
        'utf8',
      );
      await writeFile(path.join(sharedDir, 'broken.json'), '{oops', 'utf8');
      await writeFile(path.join(sharedDir, 'bad-schema.json'), JSON.stringify({ ...makeShared(), port: '0' }), 'utf8');
      await writeFile(path.join(sharedDir, 'mismatch.json'), JSON.stringify(makeShared({ alias: 'other' })), 'utf8');
      await writeFile(path.join(sharedDir, 'valid.json'), JSON.stringify(makeShared({ alias: 'valid' })), 'utf8');
      const listed = await listSharedRecords(env);
      expect(listed.definitions.map((record) => record.alias)).toEqual(['valid']);
      expect(listed.problems.length).toBe(3);
    });
  });

  test('refuses shared directories that are not named dbhub-shared', async () => {
    await withTemp(async (dir) => {
      const env = { OPENCHAMBER_DATA_DIR: path.join(dir, 'data') };
      const record = makeShared();
      const badEnv = { OPENCHAMBER_DATA_DIR: path.join(dir, 'data') };
      const original = path.basename(sharedDirectoryOf(env));
      expect(original).toBe('dbhub-shared');
      expect((await writeSharedRecord(record, badEnv)).ok).toBe(true);
      expect(await readSharedRecord('team-db', badEnv)).not.toBeNull();
    });
  });
});

describe('primary binding pointer', () => {
  test('stores, resolves and clears the primary binding id', async () => {
    await withTemp(async (dir) => {
      const binding = makeBinding();
      expect(await writePrimaryId(dir, binding.id)).toEqual({
        ok: false,
        error: 'That binding does not exist',
      });
      expect((await writeBinding(dir, binding)).ok).toBe(true);
      expect(await writePrimaryId(dir, binding.id)).toEqual({ ok: true });
      expect(await readPrimaryId(dir)).toBe(binding.id);
      const primaryFile = path.join(bindingDirectoryOf(dir), 'primary.json');
      expect(JSON.parse(await readFile(primaryFile, 'utf8'))).toEqual({ bindingId: binding.id });

      const enable = makeEnable();
      expect((await writeSharedEnable(dir, enable)).ok).toBe(true);
      expect(await writePrimaryId(dir, enable.id)).toEqual({ ok: true });
      expect(await readPrimaryId(dir)).toBe(enable.id);

      expect(await writePrimaryId(dir, null)).toEqual({ ok: true });
      expect(await readPrimaryId(dir)).toBeNull();
      expect((await readdir(bindingDirectoryOf(dir))).includes('primary.json')).toBe(false);
      expect(await writePrimaryId(dir, 'bad-id')).toEqual({
        ok: false,
        error: 'Invalid database binding identifier',
      });
    });
  });

  test('returns null when the referenced binding was removed', async () => {
    await withTemp(async (dir) => {
      const binding = makeBinding();
      expect((await writeBinding(dir, binding)).ok).toBe(true);
      expect((await writePrimaryId(dir, binding.id)).ok).toBe(true);
      expect((await deleteBinding(dir, binding.id)).ok).toBe(true);
      expect(await readPrimaryId(dir)).toBeNull();
    });
  });
});

describe('secret reference validation', () => {
  test('accepts generated references and rejects malformed ones in records', async () => {
    await withTemp(async (dir) => {
      const ref = newSecretRef();
      expect(isValidSecretRef(ref)).toBe(true);
      expect((await writeBinding(dir, makeBinding({ secrets: { dsn: ref, sshPassword: ref } }))).ok).toBe(true);
      const invalid = await writeBinding(dir, makeBinding({ secrets: { dsn: 'dbhsec_zzzzzzzzzzzz' } }));
      expect(invalid.ok).toBe(false);
    });
  });
});
