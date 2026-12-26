import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  dbGatewayAvailabilityFor,
  getDbGatewayAvailability,
  setDbGatewayAvailability,
} from './gateway-availability.js';
import { listBindings, listSharedEnables, listSharedRecords, readBinding, readSharedRecord } from './bindings.js';
import { copyBindingToProject } from './binding-copy.js';
import {
  dbSecretStore,
  enableSharedInProject,
  listProjectState,
  removeProjectBinding,
  saveProjectBinding,
  saveSharedDefinition,
} from './service.js';
import { exportDbTransfer, importDbTransfer } from './transfer.js';
import type { DbSharedInput } from './types.js';

const dirs: string[] = [];

const makeEnv = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-db-transfer-'));
  dirs.push(root);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  const dataDir = path.join(root, 'data');
  await mkdir(source, { recursive: true });
  await mkdir(target, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  // SAFETY: process.env supplies the complete environment; only the data directory is overridden.
  return { root, source, target, env: { ...process.env, OPENCHAMBER_DATA_DIR: dataDir } as NodeJS.ProcessEnv };
};

const inputOf = (overrides: Partial<DbSharedInput> = {}): DbSharedInput => ({
  alias: 'orders',
  engine: 'postgresql' as const,
  host: 'db.internal',
  port: '5432',
  database: 'orders',
  username: 'svc',
  password: 'pw-orders',
  sslMode: 'require' as const,
  readonly: true,
  dbhubVersion: '2.2.0',
  tools: { explainSql: true },
  ...overrides,
});

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  setDbGatewayAvailability({ available: true });
});

describe('copyBindingToProject', () => {
  test('copies metadata and secret values into fresh refs without touching the source', async () => {
    const { source, target, env } = await makeEnv();
    const saved = await saveProjectBinding({ directory: source, input: inputOf(), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const sourceBefore = await readBinding(source, saved.binding.id);
    expect(sourceBefore?.secrets.dsn).toBeTruthy();

    const copied = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: target,
      env,
    });
    expect(copied.ok).toBe(true);
    if (!copied.ok) return;
    expect(copied.binding.id).not.toBe(saved.binding.id);
    expect(copied.binding.alias).toBe('orders');
    expect(copied.binding.tools).toEqual({ explainSql: true });
    const targetRecord = await readBinding(target, copied.binding.id);
    const sourceAfter = await readBinding(source, saved.binding.id);
    expect(targetRecord?.secrets.dsn).toBeTruthy();
    expect(targetRecord?.secrets.dsn).not.toBe(sourceBefore?.secrets.dsn);
    expect(sourceAfter?.secrets).toEqual(sourceBefore?.secrets);
    const store = dbSecretStore(env);
    expect(await store.get(targetRecord?.secrets.dsn ?? '')).toBe(await store.get(sourceBefore?.secrets.dsn ?? ''));
  });

  test('supports new aliases in the same project and overwrite in the target', async () => {
    const { source, target, env } = await makeEnv();
    const saved = await saveProjectBinding({ directory: source, input: inputOf(), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const duplicate = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: source,
      newAlias: 'orders-copy',
      env,
    });
    expect(duplicate.ok).toBe(true);
    if (duplicate.ok) expect(duplicate.binding.alias).toBe('orders-copy');

    const sameAlias = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: source,
      env,
    });
    expect(sameAlias.ok).toBe(false);
    const overwriteSource = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: source,
      overwrite: true,
      env,
    });
    expect(overwriteSource.ok).toBe(false);

    await saveProjectBinding({ directory: target, input: inputOf({ host: 'old.internal' }), env });
    const collision = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: target,
      env,
    });
    expect(collision.ok).toBe(false);
    if (!collision.ok) expect(collision.code).toBe('conflict');
    expect((await listBindings(target)).bindings[0]?.host).toBe('old.internal');

    const replaced = await copyBindingToProject({
      fromDirectory: source,
      bindingId: saved.binding.id,
      toDirectory: target,
      overwrite: true,
      env,
    });
    expect(replaced.ok).toBe(true);
    if (replaced.ok) expect(replaced.binding.host).toBe('db.internal');
  });

  test('copies a shared enable as a pointer without copying secrets and rejects virtual paths', async () => {
    const { source, target, env } = await makeEnv();
    const definition = await saveSharedDefinition({ input: inputOf({ alias: 'global-db' }), env });
    expect(definition.ok).toBe(true);
    if (!definition.ok) return;
    const enabled = await enableSharedInProject({
      directory: source,
      sharedSlug: 'global-db',
      readonly: false,
      env,
    });
    expect(enabled.ok).toBe(true);
    if (!enabled.ok) return;
    const sharedBefore = await readSharedRecord('global-db', env);

    const copied = await copyBindingToProject({
      fromDirectory: source,
      bindingId: enabled.binding.id,
      toDirectory: target,
      env,
    });
    expect(copied.ok).toBe(true);
    if (!copied.ok) return;
    expect(copied.binding.sharedSlug).toBe('global-db');
    expect(copied.binding.readonly).toBe(false);
    const targetEnables = await listSharedEnables(target);
    expect(targetEnables.enables).toHaveLength(1);
    expect(targetEnables.enables[0]?.id).not.toBe(enabled.binding.id);
    expect((await readSharedRecord('global-db', env))?.secrets).toEqual(sharedBefore?.secrets);
    expect((await listSharedRecords(env)).definitions).toHaveLength(1);

    const rejected = await copyBindingToProject({
      fromDirectory: source,
      bindingId: enabled.binding.id,
      toDirectory: '/nodes/abc/project',
      env,
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.code).toBe('invalid');

    const rejectedAlias = await copyBindingToProject({
      fromDirectory: source,
      bindingId: enabled.binding.id,
      toDirectory: target,
      newAlias: 'renamed',
      overwrite: true,
      env,
    });
    expect(rejectedAlias.ok).toBe(false);
  });
});

describe('exportDbTransfer', () => {
  test('exports project and shared metadata without secrets, refs, ids or paths', async () => {
    const { source, env } = await makeEnv();
    const saved = await saveProjectBinding({
      directory: source,
      input: inputOf({
        password: 'top-secret-password',
        ssh: {
          host: 'bastion',
          port: 2222,
          user: 'ops',
          auth: 'password',
          password: 'ssh-secret',
          keyPath: '/home/ops/.ssh/id_ed25519',
          proxyJump: 'jump',
          hostKeyFingerprint: 'SHA256:fp',
        },
      }),
      env,
    });
    expect(saved.ok).toBe(true);
    const shared = await saveSharedDefinition({
      input: inputOf({ alias: 'both-db', projectIds: ['project-a'] }),
      env,
    });
    expect(shared.ok).toBe(true);
    if (!saved.ok) return;
    const enabled = await enableSharedInProject({ directory: source, sharedSlug: 'both-db', readonly: true, env });
    expect(enabled.ok).toBe(true);

    const projectExport = await exportDbTransfer({ scope: 'project', directory: source, env });
    expect(projectExport.ok).toBe(true);
    if (!projectExport.ok) return;
    expect(projectExport.data.version).toBe(1);
    expect(projectExport.data.scope).toBe('project');
    const serialized = JSON.stringify(projectExport.data);
    expect(serialized).not.toContain('top-secret-password');
    expect(serialized).not.toContain('ssh-secret');
    expect(serialized).not.toContain('dbhsec_');
    expect(serialized).not.toContain(saved.binding.id);
    expect(serialized).not.toContain(source);
    const local = projectExport.data.bindings.find((entry) => entry.alias === 'orders');
    expect(local).toMatchObject({
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      username: 'svc',
      sslMode: 'require',
      readonly: true,
      maxRows: null,
      queryTimeout: 60,
      tools: { explainSql: true },
      ssh: {
        host: 'bastion',
        port: 2222,
        user: 'ops',
        auth: 'password',
        keyPath: '/home/ops/.ssh/id_ed25519',
        proxyJump: 'jump',
        hostKeyFingerprint: 'SHA256:fp',
      },
    });
    expect('secrets' in (local ?? {})).toBe(false);
    expect('id' in (local ?? {})).toBe(false);
    expect('createdAt' in (local ?? {})).toBe(false);
    const pointer = projectExport.data.bindings.find((entry) => entry.alias === 'both-db');
    expect(pointer).toMatchObject({ sharedSlug: 'both-db', readonly: true, dbhubVersion: '2.2.0' });

    const sharedExport = await exportDbTransfer({ scope: 'shared', env });
    expect(sharedExport.ok).toBe(true);
    if (!sharedExport.ok) return;
    const sharedSerialized = JSON.stringify(sharedExport.data);
    expect(sharedSerialized).not.toContain('top-secret-password');
    expect(sharedSerialized).not.toContain('dbhsec_');
    expect(sharedSerialized).not.toContain('pw-orders');
    expect(sharedExport.data.bindings).toEqual([
      expect.objectContaining({ alias: 'both-db', engine: 'postgresql', readonly: true, projectIds: ['project-a'] }),
    ]);
  });

  test('rejects unsupported directories', async () => {
    const { env } = await makeEnv();
    expect((await exportDbTransfer({ scope: 'project', directory: '/nodes/abc/repo', env })).ok).toBe(false);
    expect((await exportDbTransfer({ scope: 'project', directory: '/spaces/space/repo', env })).ok).toBe(false);
    expect((await exportDbTransfer({ scope: 'project', directory: 'relative', env })).ok).toBe(false);
  });
});

describe('importDbTransfer', () => {
  test('imports bindings without secrets and ignores secret fields', async () => {
    const { target, env } = await makeEnv();
    const result = await importDbTransfer({
      scope: 'project',
      directory: target,
      env,
      data: {
        version: 1,
        scope: 'project',
        bindings: [
          {
            alias: 'imported',
            engine: 'oracle',
            host: 'ora.internal',
            port: '1521',
            database: 'ORCL',
            username: 'scott',
            sslMode: 'require',
            readonly: false,
            dbhubVersion: '2.2.0',
            maxRows: 50,
            queryTimeout: 30,
            password: 'leaked-password',
            secrets: { dsn: 'dbhsec_aaaaaaaaaaaa' },
            ssh: { host: 'bastion', port: 22, user: 'ops', auth: 'password', password: 'ssh-secret' },
            tools: { explainSql: true } as const,
          },
        ],
      },
    });
    expect(result).toEqual({ ok: true, imported: 1, skipped: 0, errors: [] });
    const bindings = (await listBindings(target)).bindings;
    expect(bindings).toHaveLength(1);
    const record = bindings[0];
    expect(record).toMatchObject({
      alias: 'imported',
      engine: 'oracle',
      host: 'ora.internal',
      port: '1521',
      readonly: false,
      tools: { explainSql: true },
      secrets: {},
    });
    expect(record?.ssh).toEqual({ host: 'bastion', port: 22, user: 'ops', auth: 'password' });
    expect(JSON.stringify(record)).not.toContain('leaked-password');
    expect(JSON.stringify(record)).not.toContain('ssh-secret');
  });

  test('honors skip and replace conflicts and clears old secrets on replace', async () => {
    const { target, env } = await makeEnv();
    const original = await saveProjectBinding({ directory: target, input: inputOf({ host: 'old.internal' }), env });
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    const oldRecord = await readBinding(target, original.binding.id);
    const oldSecretRef = oldRecord?.secrets.dsn ?? '';
    const entry = {
      alias: 'orders',
      engine: 'postgresql',
      host: 'new.internal',
      port: '5432',
      database: 'orders',
      username: 'svc',
      sslMode: '',
      dbhubVersion: '2.2.0',
    };
    const skipped = await importDbTransfer({
      scope: 'project',
      directory: target,
      env,
      data: [entry],
      conflict: 'skip',
    });
    expect(skipped).toEqual({ ok: true, imported: 0, skipped: 1, errors: [] });
    expect((await readBinding(target, original.binding.id))?.host).toBe('old.internal');

    const replaced = await importDbTransfer({
      scope: 'project',
      directory: target,
      env,
      data: [entry],
      conflict: 'replace',
    });
    expect(replaced).toEqual({ ok: true, imported: 1, skipped: 0, errors: [] });
    const after = await readBinding(target, original.binding.id);
    expect(after?.host).toBe('new.internal');
    expect(after?.secrets).toEqual({});
    expect(await dbSecretStore(env).get(oldSecretRef)).toBeNull();
  });

  test('imports shared definitions and enables existing shared pointers in projects', async () => {
    const { source, env } = await makeEnv();
    const sharedImport = await importDbTransfer({
      scope: 'shared',
      env,
      data: [
        {
          alias: 'shared-db',
          engine: 'clickhouse',
          host: 'ch.internal',
          port: '8123',
          database: 'events',
          username: 'analytics',
          sslMode: '',
          maxRows: null,
          queryTimeout: 60,
          projectIds: ['p1'],
          tools: { healthCheck: true },
        },
      ],
    });
    expect(sharedImport).toEqual({ ok: true, imported: 1, skipped: 0, errors: [] });
    const definition = await readSharedRecord('shared-db', env);
    expect(definition).toMatchObject({
      alias: 'shared-db',
      engine: 'clickhouse',
      readonly: true,
      projectIds: ['p1'],
      tools: { healthCheck: true },
      secrets: {},
    });

    const projectImport = await importDbTransfer({
      scope: 'project',
      directory: source,
      env,
      data: {
        version: 1,
        bindings: [
          { alias: 'shared-db', sharedSlug: 'shared-db', readonly: false, dbhubVersion: '2.2.0' },
          { alias: 'missing-shared', sharedSlug: 'missing-shared', readonly: true, dbhubVersion: '2.2.0' },
        ],
      },
    });
    expect(projectImport).toEqual({ ok: true, imported: 1, skipped: 1, errors: [] });
    const state = await listProjectState(source, env);
    expect(state.bindings).toHaveLength(1);
    expect(state.bindings[0]).toMatchObject({ sharedSlug: 'shared-db', readonly: false });
    expect((await listSharedRecords(env)).definitions).toHaveLength(1);
  });

  test('rejects malformed import payloads and reports entry errors', async () => {
    const { target, env } = await makeEnv();
    expect(await importDbTransfer({ scope: 'project', directory: target, env, data: 'nope' })).toEqual({
      ok: false,
      error: 'The import data must be an object or array',
    });
    expect(await importDbTransfer({ scope: 'project', directory: target, env, data: { version: 2, bindings: [] } })).toEqual({
      ok: false,
      error: 'Unsupported database export version',
    });
    expect(await importDbTransfer({ scope: 'shared', env, data: [{ alias: 'bad', sharedSlug: 'x' }] })).toEqual({
      ok: true,
      imported: 0,
      skipped: 0,
      errors: ['binding 1: shared imports cannot contain shared database pointers'],
    });
    expect(await importDbTransfer({ scope: 'project', env, data: [] })).toEqual({
      ok: false,
      error: 'A project directory is required',
    });
  });
});

describe('gateway availability', () => {
  test('reports runtime and virtual directory reasons', () => {
    expect(getDbGatewayAvailability()).toEqual({ available: true });
    setDbGatewayAvailability({ available: false, reason: 'external OpenCode' });
    expect(getDbGatewayAvailability()).toEqual({ available: false, reason: 'external OpenCode' });
    expect(dbGatewayAvailabilityFor('/work/repo')).toEqual({ available: false, reason: 'external OpenCode' });
    expect(dbGatewayAvailabilityFor('/nodes/abc/repo')).toEqual({ available: false, reason: 'Node projects' });
    expect(dbGatewayAvailabilityFor('/spaces/space/repo')).toEqual({ available: false, reason: 'Isolated spaces' });
    setDbGatewayAvailability({ available: true });
    expect(dbGatewayAvailabilityFor('/work/repo')).toEqual({ available: true });
  });

  test('removing a copied binding does not affect the source', async () => {
    const { source, target, env } = await makeEnv();
    const saved = await saveProjectBinding({ directory: source, input: inputOf(), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const copied = await copyBindingToProject({ fromDirectory: source, bindingId: saved.binding.id, toDirectory: target, env });
    expect(copied.ok).toBe(true);
    if (!copied.ok) return;
    await removeProjectBinding({ directory: target, id: copied.binding.id, env });
    expect((await listBindings(target)).bindings).toHaveLength(0);
    expect((await listBindings(source)).bindings).toHaveLength(1);
  });
});
