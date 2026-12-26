import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  bindingDirectoryOf,
  listBindings,
  listSharedEnables,
  listSharedRecords,
  readBinding,
  readPrimaryId,
  readSharedRecord,
  sharedDirectoryOf,
} from './bindings.js';
import { isPlainObject } from '../shared/guards.js';
import { parseJsonFileText, type JsonObject, type JsonValue } from '../shared/json-values.js';
import { migrateProject, type MigrationResult } from './migration.js';
import { createDbSecretStore, type DbSecretStore } from './secrets.js';
import type { DbBindingRecord } from './types.js';

const withTemp = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-migrate-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const LOCAL_TOML = `[[sources]]
id = "default"
dsn = "mysql://app:password@db.example.com:3306/orders"

[[tools]]
name = "execute_sql"
source = "default"
readonly = true
`;

const localEntry = (configPath = '.opencode/dbhub/dbhub-orders.toml'): JsonObject => ({
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub@2.2.0', '--config', configPath, '--transport', 'stdio'],
  environment: {
    OPENCHAMBER_DB_READONLY: '1',
    OPENCHAMBER_DB_REVISION: 'rev-1',
  },
});

const writeJson = async (file: string, value: JsonValue): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2), 'utf8');
};

const setupLocalLegacy = async (
  project: string,
  options: { opencode?: boolean; toml?: boolean; primaryAlias?: string } = {},
): Promise<void> => {
  await mkdir(path.join(project, '.opencode', 'dbhub'), { recursive: true });
  if (options.opencode !== false) {
    await writeJson(path.join(project, '.opencode', 'opencode.json'), {
      theme: 'dark',
      mcp: {
        servers: {
          'dbhub-orders': localEntry(),
          other: { type: 'local', command: ['echo', 'keep'] },
        },
      },
    });
  }
  if (options.toml !== false) {
    await writeFile(path.join(project, '.opencode', 'dbhub', 'dbhub-orders.toml'), LOCAL_TOML, 'utf8');
  }
  if (options.primaryAlias) {
    await writeJson(path.join(project, '.opencode', 'dbhub', 'primary.json'), { alias: options.primaryAlias });
  }
};

const isJsonObject = (value: JsonValue | undefined): value is JsonObject => isPlainObject(value);

const readOpencode = async (project: string): Promise<JsonObject> => {
  const parsed = parseJsonFileText(await readFile(path.join(project, '.opencode', 'opencode.json'), 'utf8'));
  if (!isJsonObject(parsed)) throw new Error('opencode.json is not a JSON object');
  return parsed;
};

const mcpServersOf = async (project: string): Promise<string[]> => {
  const config = await readOpencode(project);
  const mcp = config.mcp;
  if (!isJsonObject(mcp)) return [];
  const servers = mcp.servers;
  if (!isJsonObject(servers)) return [];
  return Object.keys(servers);
};

const secretOf = async (store: DbSecretStore, ref: string | undefined): Promise<string | null> => (
  ref === undefined ? null : store.get(ref)
);

const firstBindingOf = (bindings: DbBindingRecord[]): DbBindingRecord => {
  const [binding] = bindings;
  if (binding === undefined) throw new Error('expected a migrated binding');
  return binding;
};

const expectNoErrors = (result: MigrationResult): void => {
  expect(result.errors).toEqual([]);
};

describe('local binding migration', () => {
  test('moves the credential into the secret store and writes a v2 binding without plaintext secrets', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project);

      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({
        directory: project,
        secretStore,
        dataDir,
        env: {},
      });

      expectNoErrors(result);
      expect(result.migratedBindings).toBe(1);
      expect(result.migratedShared).toBe(0);
      expect(result.migratedSharedEnables).toBe(0);

      const listed = await listBindings(project);
      expect(listed.problems).toEqual([]);
      expect(listed.bindings).toHaveLength(1);
      const binding = firstBindingOf(listed.bindings);
      expect(binding).toMatchObject({
        version: 2,
        alias: 'orders',
        engine: 'mysql',
        host: 'db.example.com',
        port: '3306',
        database: 'orders',
        username: 'app',
        sslMode: '',
        readonly: true,
        dbhubVersion: '2.2.0',
        maxRows: null,
        queryTimeout: 60,
        ssh: null,
      });
      expect(binding.secrets.dsn).toMatch(/^dbhsec_[a-f0-9]{12}$/);
      expect(await secretOf(secretStore, binding.secrets.dsn)).toBe('password');

      const rawBinding = await readFile(
        path.join(bindingDirectoryOf(project), `${binding.id}.json`),
        'utf8',
      );
      expect(rawBinding).not.toContain('password');
      expect(rawBinding).not.toContain('OPENCHAMBER_DB');

      const config = await readOpencode(project);
      expect(await mcpServersOf(project)).toEqual(['other']);
      expect(config.theme).toBe('dark');
      expect((await readdir(path.join(project, '.opencode', 'dbhub'))).includes('dbhub-orders.toml')).toBe(false);
    });
  });

  test('reads legacy mcp entries, skips BOM and preserves readonly from tool config', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(path.join(project, '.opencode', 'dbhub'), { recursive: true });
      const config = {
        mcp: {
          'dbhub-billing': {
            command: ['npx', '-y', '@bytebase/dbhub', '--config', '.opencode/dbhub/dbhub-billing.toml'],
            environment: { OPENCHAMBER_DB_READONLY: '0' },
          },
        },
      };
      await writeFile(path.join(project, '.opencode', 'opencode.json'), `\uFEFF${JSON.stringify(config)}`, 'utf8');
      await writeFile(
        path.join(project, '.opencode', 'dbhub', 'dbhub-billing.toml'),
        `[[sources]]\nid = "default"\ndsn = "postgresql://report:password@pg.example.com/billing?sslmode=verify-full"\n\n[[tools]]\nname = "execute_sql"\nsource = "default"\nreadonly = false\nmax_rows = 500\nquery_timeout = 45\n`,
        'utf8',
      );

      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      expect(result.migratedBindings).toBe(1);

      const [binding] = (await listBindings(project)).bindings;
      expect(binding).toMatchObject({
        alias: 'billing',
        engine: 'postgresql',
        host: 'pg.example.com',
        port: '5432',
        database: 'billing',
        username: 'report',
        sslMode: 'verify-full',
        readonly: false,
        maxRows: 500,
        queryTimeout: 45,
      });
      expect(await secretOf(secretStore, binding?.secrets.dsn)).toBe('password');
      expect(await readdir(path.join(project, '.opencode', 'dbhub'))).toEqual(['bindings']);
      expect((await readOpencode(project)).mcp).toBeUndefined();
    });
  });

  test('maps the legacy primary alias to the migrated binding id', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project, { primaryAlias: 'orders' });
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      const [binding] = (await listBindings(project)).bindings;
      expect(await readPrimaryId(project)).toBe(binding?.id);
    });
  });

  test('is idempotent and leaves existing v2 bindings untouched', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project);
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });

      const first = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(first);
      expect(first.migratedBindings).toBe(1);
      const [binding] = (await listBindings(project)).bindings;
      const bindingFile = path.join(bindingDirectoryOf(project), `${binding?.id}.json`);
      const before = await readFile(bindingFile, 'utf8');

      const second = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(second);
      expect(second.migratedBindings).toBe(0);
      expect(await readFile(bindingFile, 'utf8')).toBe(before);

      // Legacy artifacts reappearing next to an existing v2 binding are cleaned up without overwriting it.
      await setupLocalLegacy(project);
      const third = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(third);
      expect(third.migratedBindings).toBe(0);
      expect(third.skipped.some((message) => message.includes('orders') && message.includes('already exists'))).toBe(true);
      expect(await readFile(bindingFile, 'utf8')).toBe(before);
      expect((await listBindings(project)).bindings).toHaveLength(1);
      expect(await readdir(path.join(project, '.opencode', 'dbhub'))).toEqual(['bindings']);
      expect(await mcpServersOf(project)).toEqual(['other']);
    });
  });

  test('a secret store failure leaves legacy files and config intact', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project);
      const failingStore: DbSecretStore = {
        kind: 'file',
        set: async () => {
          throw new Error('storage offline');
        },
        get: async () => null,
        delete: async () => undefined,
      };

      const result = await migrateProject({ directory: project, secretStore: failingStore, dataDir, env: {} });
      expect(result.migratedBindings).toBe(0);
      expect(result.errors.some((message) => message.includes('could not store the credential'))).toBe(true);
      expect(result.errors.join(' ')).not.toContain('password');
      expect(result.errors.join(' ')).not.toContain(project);

      expect(await readFile(path.join(project, '.opencode', 'dbhub', 'dbhub-orders.toml'), 'utf8')).toBe(LOCAL_TOML);
      expect(await mcpServersOf(project)).toContain('dbhub-orders');
      expect(await listBindings(project)).toEqual({ bindings: [], problems: [] });
    });
  });

  test('a corrupt opencode.json returns an error without wiping or migrating anything', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project, { opencode: false });
      const configPath = path.join(project, '.opencode', 'opencode.json');
      await writeFile(configPath, '{invalid json', 'utf8');
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });

      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expect(result.errors.some((message) => message.includes('invalid JSON'))).toBe(true);
      expect(result.migratedBindings).toBe(0);
      expect(await readFile(configPath, 'utf8')).toBe('{invalid json');
      expect(await readFile(path.join(project, '.opencode', 'dbhub', 'dbhub-orders.toml'), 'utf8')).toBe(LOCAL_TOML);
      expect(await listBindings(project)).toEqual({ bindings: [], problems: [] });
    });
  });

  test('verification failure removes the new binding and keeps legacy intact', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      await setupLocalLegacy(project);
      const writes = new Map<string, string>();
      const deletes: string[] = [];
      const lossyStore: DbSecretStore = {
        kind: 'file',
        set: async (ref, value) => {
          writes.set(ref, value);
        },
        get: async () => null,
        delete: async (ref) => {
          deletes.push(ref);
        },
      };
      const result = await migrateProject({ directory: project, secretStore: lossyStore, dataDir, env: {} });
      expect(result.migratedBindings).toBe(0);
      expect(result.errors.some((message) => message.includes('could not verify'))).toBe(true);
      expect(await listBindings(project)).toEqual({ bindings: [], problems: [] });
      expect(deletes).toEqual([...writes.keys()]);
      expect(await readFile(path.join(project, '.opencode', 'dbhub', 'dbhub-orders.toml'), 'utf8')).toBe(LOCAL_TOML);
      expect(await mcpServersOf(project)).toContain('dbhub-orders');
    });
  });

  test('migrates sqlite local bindings without storing a credential', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(path.join(project, '.opencode', 'dbhub'), { recursive: true });
      await writeJson(path.join(project, '.opencode', 'opencode.json'), {
        mcp: { servers: { 'dbhub-local': localEntry('.opencode/dbhub/dbhub-local.toml') } },
      });
      await writeFile(
        path.join(project, '.opencode', 'dbhub', 'dbhub-local.toml'),
        `[[sources]]\nid = "default"\ndsn = "sqlite:///data/app.db"\n`,
        'utf8',
      );
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      const [binding] = (await listBindings(project)).bindings;
      expect(binding).toMatchObject({
        alias: 'local',
        engine: 'sqlite',
        host: '',
        port: '',
        database: '/data/app.db',
        username: '',
        sslMode: '',
        ssh: null,
        secrets: {},
      });
    });
  });
});

describe('shared definition migration', () => {
  test('migrates a v1 shared definition with password and removes legacy toml files', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(sharedDir, { recursive: true });
      const legacyJson = JSON.stringify({
        version: 1,
        alias: 'team-db',
        engine: 'mysql',
        host: 'shared.example.com',
        port: '3306',
        database: 'team',
        username: 'reader',
        password: 'shared-secret-value',
        sslMode: 'require',
        projectIds: ['p1', 'p1', 'p2'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      });
      await writeFile(path.join(sharedDir, 'team-db.json'), legacyJson, 'utf8');
      await writeFile(path.join(sharedDir, 'team-db.readonly.toml'), '[[sources]]\n', 'utf8');
      await writeFile(path.join(sharedDir, 'team-db.readwrite.toml'), '[[sources]]\n', 'utf8');

      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      expect(result.migratedShared).toBe(1);

      const record = await readSharedRecord('team-db', { OPENCHAMBER_DATA_DIR: dataDir });
      expect(record).not.toBeNull();
      expect(record?.version).toBe(2);
      expect(record?.secrets.dsn).toMatch(/^dbhsec_[a-f0-9]{12}$/);
      expect(record).toMatchObject({
        alias: 'team-db',
        engine: 'mysql',
        host: 'shared.example.com',
        port: '3306',
        database: 'team',
        username: 'reader',
        sslMode: 'require',
        readonly: true,
        projectIds: ['p1', 'p2'],
      });
      expect(await secretOf(secretStore, record?.secrets.dsn)).toBe('shared-secret-value');
      const raw = await readFile(path.join(sharedDir, 'team-db.json'), 'utf8');
      expect(raw).not.toContain('password');
      expect(raw).not.toContain('shared-secret-value');
      expect((await readdir(sharedDir)).sort()).toEqual(['team-db.json']);

      const listed = await listSharedRecords({ OPENCHAMBER_DATA_DIR: dataDir });
      expect(listed.problems).toEqual([]);
      expect(listed.definitions).toHaveLength(1);
    });
  });

  test('is idempotent for migrated shared definitions', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(sharedDir, { recursive: true });
      await writeFile(
        path.join(sharedDir, 'team-db.json'),
        JSON.stringify({
          version: 1,
          alias: 'team-db',
          engine: 'postgresql',
          host: 'shared.example.com',
          port: '5432',
          database: 'team',
          username: 'reader',
          password: 'shared-secret',
          sslMode: '',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf8',
      );
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const first = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(first);
      expect(first.migratedShared).toBe(1);
      const file = path.join(sharedDir, 'team-db.json');
      const before = await readFile(file, 'utf8');

      const second = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(second);
      expect(second.migratedShared).toBe(0);
      expect(await readFile(file, 'utf8')).toBe(before);
      expect((await readdir(sharedDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });
  });

  test('a shared secret store failure leaves the v1 definition and legacy toml files intact', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(sharedDir, { recursive: true });
      const legacyJson = JSON.stringify({
        version: 1,
        alias: 'team-db',
        engine: 'postgresql',
        host: 'shared.example.com',
        port: '5432',
        database: 'team',
        username: 'reader',
        password: 'do-not-leak-this',
        sslMode: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      await writeFile(path.join(sharedDir, 'team-db.json'), legacyJson, 'utf8');
      await writeFile(path.join(sharedDir, 'team-db.readonly.toml'), 'legacy toml', 'utf8');
      const failingStore: DbSecretStore = {
        kind: 'file',
        set: async () => {
          throw new Error('offline');
        },
        get: async () => null,
        delete: async () => undefined,
      };
      const result = await migrateProject({ directory: project, secretStore: failingStore, dataDir, env: {} });
      expect(result.migratedShared).toBe(0);
      expect(result.errors.some((message) => message.includes('could not store the credential'))).toBe(true);
      expect(result.errors.join(' ')).not.toContain('do-not-leak-this');
      expect(await readFile(path.join(sharedDir, 'team-db.json'), 'utf8')).toBe(legacyJson);
      expect(await readFile(path.join(sharedDir, 'team-db.readonly.toml'), 'utf8')).toBe('legacy toml');
    });
  });

  test('a corrupt shared definition records an error without wiping it', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(sharedDir, { recursive: true });
      await writeFile(path.join(sharedDir, 'team-db.json'), '{broken', 'utf8');
      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expect(result.migratedShared).toBe(0);
      expect(result.errors.some((message) => message.includes('invalid JSON'))).toBe(true);
      expect(await readFile(path.join(sharedDir, 'team-db.json'), 'utf8')).toBe('{broken');
    });
  });
});

describe('shared pointer migration', () => {
  test('converts a legacy shared MCP entry into a shared enable record', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(path.join(project, '.opencode'), { recursive: true });
      await mkdir(sharedDir, { recursive: true });
      await writeFile(
        path.join(sharedDir, 'team-db.json'),
        JSON.stringify({
          version: 1,
          alias: 'team-db',
          engine: 'mysql',
          host: 'shared.example.com',
          port: '3306',
          database: 'team',
          username: 'reader',
          password: 'shared-secret',
          sslMode: '',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf8',
      );
      await writeFile(path.join(sharedDir, 'team-db.readwrite.toml'), '[[sources]]\n', 'utf8');
      await writeJson(path.join(project, '.opencode', 'opencode.json'), {
        mcp: {
          servers: {
            'dbhub-team': {
              type: 'local',
              command: [
                'npx', '-y', '@bytebase/dbhub@2.2.0',
                '--config', path.join(sharedDir, 'team-db.readwrite.toml'),
                '--transport', 'stdio',
              ],
              environment: {
                OPENCHAMBER_DB_SHARED: 'team-db',
                OPENCHAMBER_DB_READONLY: '0',
                OPENCHAMBER_DB_REVISION: 'rev-2',
              },
            },
          },
        },
      });

      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      expect(result.migratedShared).toBe(1);
      expect(result.migratedSharedEnables).toBe(1);
      expect(result.migratedBindings).toBe(0);

      const { enables, problems } = await listSharedEnables(project);
      expect(problems).toEqual([]);
      expect(enables).toHaveLength(1);
      expect(enables[0]).toMatchObject({
        version: 2,
        sharedSlug: 'team-db',
        readonly: false,
        dbhubVersion: '2.2.0',
        disabled: false,
      });
      expect(await listBindings(project)).toEqual({ bindings: [], problems: [] });
      expect((await readOpencode(project)).mcp).toBeUndefined();
      expect((await readdir(sharedDir)).sort()).toEqual(['team-db.json']);
      const shared = await readSharedRecord('team-db', { OPENCHAMBER_DATA_DIR: dataDir });
      expect(shared?.version).toBe(2);
      expect(await secretOf(secretStore, shared?.secrets.dsn)).toBe('shared-secret');
    });
  });

  test('detects shared pointers from the shared config path and keeps failed shared entries', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(path.join(project, '.opencode'), { recursive: true });
      await mkdir(sharedDir, { recursive: true });
      await writeJson(path.join(project, '.opencode', 'opencode.json'), {
        mcp: {
          servers: {
            'dbhub-team': {
              type: 'local',
              command: ['npx', '-y', '@bytebase/dbhub', '--config', path.join(sharedDir, 'team-db.readonly.toml')],
            },
          },
        },
      });
      await writeFile(
        path.join(sharedDir, 'team-db.json'),
        JSON.stringify({
          version: 1,
          alias: 'team-db',
          engine: 'mysql',
          host: 'shared.example.com',
          port: '3306',
          database: 'team',
          username: 'reader',
          password: 'shared-secret',
          sslMode: '',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf8',
      );
      await writeFile(path.join(sharedDir, 'team-db.readonly.toml'), 'legacy', 'utf8');
      const failingStore: DbSecretStore = {
        kind: 'file',
        set: async () => {
          throw new Error('offline');
        },
        get: async () => null,
        delete: async () => undefined,
      };
      const failed = await migrateProject({ directory: project, secretStore: failingStore, dataDir, env: {} });
      expect(failed.migratedShared).toBe(0);
      expect(failed.migratedSharedEnables).toBe(0);
      expect(failed.errors.some((message) => message.includes('could not be migrated'))).toBe(true);
      expect((await readOpencode(project)).mcp).toBeDefined();
      expect(await readFile(path.join(sharedDir, 'team-db.readonly.toml'), 'utf8')).toBe('legacy');

      const secretStore = createDbSecretStore({ dataDir, useSystem: false });
      const result = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(result);
      expect(result.migratedShared).toBe(1);
      expect(result.migratedSharedEnables).toBe(1);
      const { enables } = await listSharedEnables(project);
      expect(enables[0]?.readonly).toBe(true);

      const again = await migrateProject({ directory: project, secretStore, dataDir, env: {} });
      expectNoErrors(again);
      expect(again.migratedShared).toBe(0);
      expect(again.migratedSharedEnables).toBe(0);
    });
  });
});

describe('verification rollback for shared definitions', () => {
  test('restores the legacy v1 file when verification fails', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      const dataDir = path.join(dir, 'data');
      await mkdir(project, { recursive: true });
      const sharedDir = sharedDirectoryOf({ OPENCHAMBER_DATA_DIR: dataDir });
      await mkdir(sharedDir, { recursive: true });
      const legacyJson = JSON.stringify({
        version: 1,
        alias: 'team-db',
        engine: 'mysql',
        host: 'shared.example.com',
        port: '3306',
        database: 'team',
        username: 'reader',
        password: 'shared-secret',
        sslMode: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      await writeFile(path.join(sharedDir, 'team-db.json'), legacyJson, 'utf8');
      await writeFile(path.join(sharedDir, 'team-db.readonly.toml'), 'readonly toml', 'utf8');
      const deletes: string[] = [];
      const store: DbSecretStore = {
        kind: 'file',
        set: async () => undefined,
        get: async () => null,
        delete: async (ref) => {
          deletes.push(ref);
        },
      };
      const result = await migrateProject({ directory: project, secretStore: store, dataDir, env: {} });
      expect(result.migratedShared).toBe(0);
      expect(result.errors.some((message) => message.includes('could not verify'))).toBe(true);
      expect(await readFile(path.join(sharedDir, 'team-db.json'), 'utf8')).toBe(legacyJson);
      expect(await readFile(path.join(sharedDir, 'team-db.readonly.toml'), 'utf8')).toBe('readonly toml');
      expect(deletes).toHaveLength(1);
    });
  });
});

describe('migration result shape', () => {
  test('reports a stable result for a project with no legacy data', async () => {
    await withTemp(async (dir) => {
      const project = path.join(dir, 'project');
      await mkdir(project, { recursive: true });
      const secretStore = createDbSecretStore({ dataDir: path.join(dir, 'data'), useSystem: false });
      const result = await migrateProject({
        directory: project,
        secretStore,
        dataDir: path.join(dir, 'data'),
        env: {},
      });
      expect(result).toEqual({
        migratedBindings: 0,
        migratedShared: 0,
        migratedSharedEnables: 0,
        skipped: [],
        errors: [],
      });
      expect(await readBinding(project, 'dbh_00000000')).toBeNull();
      expect((await stat(project)).isDirectory()).toBe(true);
    });
  });
});
