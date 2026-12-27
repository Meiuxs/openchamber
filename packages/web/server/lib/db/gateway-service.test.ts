import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { readBinding, readSharedRecord, writeBinding } from './bindings.js';
import { materializeDbhubGatewayPlugin } from './gateway-plugin.js';
import { createDbhubGatewayService } from './gateway-service.js';
import { buildDbhubPolicyText, readDbhubPolicyText } from './policy.js';
import {
  dbSecretStore,
  enableSharedInProject,
  listProjectState,
  removeProjectBinding,
  resolveBindingForSession,
  saveBindingAsShared,
  saveProjectBinding,
  saveSharedDefinition,
} from './service.js';

const dirs: string[] = [];

const tempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const createProject = async (): Promise<{ project: string; env: NodeJS.ProcessEnv }> => {
  const root = await tempDir('oc-dbhub-gw-');
  const project = path.join(root, 'repo');
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(project, '.opencode'), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  return { project, env: { ...process.env, OPENCHAMBER_DATA_DIR: dataDir } };
};

const localInput = (overrides: Partial<Parameters<typeof saveProjectBinding>[0]['input']> = {}) => ({
  alias: 'orders',
  engine: 'postgresql' as const,
  host: 'db.internal',
  port: '5432',
  database: 'orders',
  username: 'svc',
  password: 'CANARY_DB_PASS_7531',
  sslMode: 'require' as const,
  readonly: true,
  dbhubVersion: '2.2.0',
  ...overrides,
});

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe('dbhub gateway service', () => {
  test('saving a binding keeps the secret out of project files and resolves it for the gateway', async () => {
    const { project, env } = await createProject();
    const saved = await saveProjectBinding({ directory: project, input: localInput(), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.binding.hasPassword).toBe(true);
    expect(saved.binding.readonly).toBe(true);
    expect(saved.binding.queryTimeout).toBe(60);

    const files = await readdir(path.join(project, '.opencode', 'dbhub', 'bindings'));
    expect(files).toHaveLength(1);
    const fileText = await readFile(path.join(project, '.opencode', 'dbhub', 'bindings', files[0] ?? ''), 'utf8');
    expect(fileText).not.toContain('CANARY_DB_PASS_7531');
    expect(JSON.parse(fileText).secrets.dsn).toMatch(/^dbhsec_[a-f0-9]{12}$/);
    if (process.platform !== 'win32') {
      const mode = (await stat(path.join(project, '.opencode', 'dbhub', 'bindings', files[0] ?? ''))).mode & 0o777;
      expect(mode & 0o077).toBe(0);
    }

    const state = await listProjectState(project, env);
    expect(state.bindings).toHaveLength(1);
    expect(state.bindings[0]?.status).toBe('ready');
    expect(state.bindings[0]).not.toHaveProperty('password');
    expect(JSON.stringify(state)).not.toContain('CANARY_DB_PASS_7531');

    const resolved = await resolveBindingForSession({ directory: project, env });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.binding.password).toBe('CANARY_DB_PASS_7531');
    expect(resolved.binding.alias).toBe('orders');
  });

  test('updating with blank password keeps the existing secret and removes it with the binding', async () => {
    const { project, env } = await createProject();
    const first = await saveProjectBinding({ directory: project, input: localInput(), env });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    // SAFETY: the test just wrote this binding file and reads the dsn reference it contains.
    const stored = JSON.parse(await readFile(path.join(project, '.opencode', 'dbhub', 'bindings', `${first.binding.id}.json`), 'utf8')) as { secrets: { dsn: string } };
    const refBefore = stored.secrets.dsn;

    const { password: _removed, ...updatedInput } = localInput({ readonly: false, database: 'orders_v2' });
    const second = await saveProjectBinding({
      directory: project,
      id: first.binding.id,
      input: updatedInput,
      env,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.binding.hasPassword).toBe(true);
    expect(second.binding.readonly).toBe(false);
    const afterText = await readFile(path.join(project, '.opencode', 'dbhub', 'bindings', `${first.binding.id}.json`), 'utf8');
    expect(JSON.parse(afterText).secrets.dsn).toBe(refBefore);

    const removed = await removeProjectBinding({ directory: project, id: first.binding.id, env });
    expect(removed).toEqual({ ok: true, removed: true });
    expect(await dbSecretStore(env).get(refBefore)).toBeNull();
    expect((await listProjectState(project, env)).bindings).toHaveLength(0);
  });

  test('shared definitions resolve immediately and respect project scope', async () => {
    const { project, env } = await createProject();
    const saved = await saveSharedDefinition({
      input: { ...localInput({ alias: 'shared-orders' }), projectIds: ['path_openchamber_elsewhere'] },
      env,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const state = await listProjectState(project, env);
    expect(Object.keys(state.sharedBySlug)).toEqual(['shared-orders']);
    expect(JSON.stringify(state)).not.toContain('CANARY_DB_PASS_7531');

    const enabled = await enableSharedInProject({ directory: project, sharedSlug: 'shared-orders', readonly: true, env });
    expect(enabled.ok).toBe(true);
    if (!enabled.ok) return;
    expect(enabled.binding.status).toBe('outOfScope');
    const resolved = await resolveBindingForSession({ directory: project, env });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.code).toBe('out_of_scope');
  });

  test('write statements on read/write bindings require approval and denial never executes', async () => {
    const { project, env } = await createProject();
    const saved = await saveProjectBinding({ directory: project, input: localInput({ readonly: false }), env });
    expect(saved.ok).toBe(true);
    const service = createDbhubGatewayService({
      resolveSessionDirectory: async () => project,
      readSettings: () => ({ defaultMaxRows: 200 }),
      env,
    });

    const list = await service.handleToolCall({ tool: 'dbhub_list_sources', args: {}, sessionID: 'ses_1' });
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toContain('CANARY_DB_PASS_7531');

    const write = await service.handleToolCall({
      tool: 'dbhub_execute_sql',
      args: { sql: 'UPDATE orders SET status = 1' },
      sessionID: 'ses_1',
    });
    expect(write.status).toBe('approval_required');
    expect(write.token).toBeTruthy();
    expect(write.approval?.action).toBe('dbhub_execute_sql');
    expect(write.approval?.resources[0]).toContain('orders');
    expect(write.approval?.resources[0]).not.toContain('CANARY_DB_PASS_7531');

    const denied = await service.handleApproval({ token: write.token, approved: false, reason: 'denied' });
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe('write_denied');
    const expired = await service.handleApproval({ token: write.token, approved: true });
    expect(expired.ok).toBe(false);
    expect(expired.code).toBe('approval_expired');
  });

  test('saving a local binding as shared converts the project to a shared pointer', async () => {
    const { project, env } = await createProject();
    const saved = await saveProjectBinding({ directory: project, input: localInput(), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const projectId = 'path_test_project';
    const result = await saveBindingAsShared({ directory: project, id: saved.binding.id, projectIds: [projectId], env });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.created).toBe(true);
    expect(result.binding.sharedSlug).toBe('orders');
    expect(result.binding.status).toBe('ready');
    expect(result.definition.projectIds).toContain('path_test_project');
    expect(result.definition.hasPassword).toBe(true);
    const state = await listProjectState(project, env);
    expect(state.bindings).toHaveLength(1);
    expect(state.bindings[0]?.sharedSlug).toBe('orders');
    expect(state.bindings[0]?.hasPassword).toBe(true);
    expect(JSON.stringify(state)).not.toContain('CANARY_DB_PASS_7531');
  });

  test('policy text lists configured sources without secrets', async () => {
    const { project, env } = await createProject();
    await saveProjectBinding({ directory: project, input: localInput(), env });
    const policy = await readDbhubPolicyText(project, null, env);
    expect(policy).toContain('dbhub_execute_sql');
    expect(policy).toContain('orders');
    expect(policy).toContain('db.internal:5432/orders');
    expect(policy).not.toContain('CANARY_DB_PASS_7531');
    expect(buildDbhubPolicyText({ sources: [], announce: true })).toBe('');
    expect(buildDbhubPolicyText({ sources: [], announce: false })).toBe('');
  });

  test('gateway plugin materialization registers four tools and never embeds secrets', async () => {
    const instanceDir = await tempDir('oc-dbhub-instance-');
    const directory = await materializeDbhubGatewayPlugin({ instanceDir });
    const source = await readFile(path.join(directory, 'index.js'), 'utf8');
    expect(source).toContain('dbhub_list_sources');
    expect(source).toContain('dbhub_execute_sql');
    expect(source).toContain('dbhub_search_objects');
    expect(source).toContain('dbhub_configure');
    expect(source).toContain('ctx.permission.assert');
    expect(source).not.toContain('CANARY_DB_PASS_7531');
    expect(source).not.toContain('OPENCHAMBER_DATA_DIR');
  });

  test('approval tokens stop working after the binding changes', async () => {
    const { project, env } = await createProject();
    const saved = await saveProjectBinding({ directory: project, input: localInput({ readonly: false }), env });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const service = createDbhubGatewayService({
      resolveSessionDirectory: async () => project,
      readSettings: () => ({ defaultMaxRows: 200 }),
      env,
    });
    const write = await service.handleToolCall({
      tool: 'dbhub_execute_sql',
      args: { sql: 'UPDATE orders SET status = 1' },
      sessionID: 'ses_1',
    });
    expect(write.status).toBe('approval_required');
    if (write.status !== 'approval_required') return;
    const record = await readBinding(project, saved.binding.id);
    expect(record).not.toBeNull();
    if (record === null) return;
    const advanced = await writeBinding(project, { ...record, updatedAt: new Date(Date.now() + 1000).toISOString() });
    expect(advanced.ok).toBe(true);
    const approved = await service.handleApproval({ token: write.token, approved: true });
    expect(approved.ok).toBe(false);
    expect(approved.code).toBe('binding_changed');
  });

  test('SSL modes and certificates are validated per engine before saving', async () => {
    const { project, env } = await createProject();
    const prefer = await saveProjectBinding({ directory: project, input: localInput({ sslMode: 'prefer' }), env });
    expect(prefer.ok).toBe(false);
    const sqlserver = await saveProjectBinding({
      directory: project,
      input: localInput({ engine: 'sqlserver', port: '1433', sslMode: 'verify-ca' }),
      env,
    });
    expect(sqlserver.ok).toBe(false);
    const rootCertWithoutVerify = await saveProjectBinding({
      directory: project,
      input: localInput({ sslMode: 'require', sslRootCert: '/certs/ca.pem' }),
      env,
    });
    expect(rootCertWithoutVerify.ok).toBe(false);
    const partialClientCert = await saveProjectBinding({
      directory: project,
      input: localInput({ sslMode: 'verify-full', sslCert: '/certs/client.crt' }),
      env,
    });
    expect(partialClientCert.ok).toBe(false);
    const valid = await saveProjectBinding({
      directory: project,
      input: localInput({
        sslMode: 'verify-full',
        sslRootCert: '/certs/ca.pem',
        sslCert: '/certs/client.crt',
        sslKey: '/certs/client.key',
      }),
      env,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.binding.sslRootCert).toBe('/certs/ca.pem');
      expect(valid.binding.sslCert).toBe('/certs/client.crt');
      expect(valid.binding.sslKey).toBe('/certs/client.key');
    }
  });

  test('shared definitions report missing SSH secrets in project status', async () => {
    const { project, env } = await createProject();
    const saved = await saveSharedDefinition({
      input: {
        ...localInput({ alias: 'shared-ssh' }),
        ssh: { host: 'jump.internal', port: 22, user: 'ops', auth: 'password', password: '{{SECRET_6hs24fxs}}' },
      },
      env,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const enabled = await enableSharedInProject({ directory: project, sharedSlug: 'shared-ssh', readonly: true, env });
    expect(enabled.ok).toBe(true);
    const shared = await readSharedRecord('shared-ssh', env);
    expect(shared?.secrets.sshPassword).toBeTruthy();
    if (shared?.secrets.sshPassword) await dbSecretStore(env).delete(shared.secrets.sshPassword);
    const state = await listProjectState(project, env);
    expect(state.bindings.find((binding) => binding.alias === 'shared-ssh')?.status).toBe('missingSecret');
  });

  test('updating a shared enable preserves disabled, maxRows and queryTimeout', async () => {
    const { project, env } = await createProject();
    const saved = await saveSharedDefinition({ input: localInput({ alias: 'shared-orders' }), env });
    expect(saved.ok).toBe(true);
    const created = await enableSharedInProject({
      directory: project,
      sharedSlug: 'shared-orders',
      readonly: false,
      disabled: true,
      maxRows: 25,
      queryTimeout: 30,
      env,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const updated = await enableSharedInProject({
      directory: project,
      id: created.binding.id,
      sharedSlug: 'shared-orders',
      readonly: true,
      dbhubVersion: '2.2.0',
      env,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.binding.readonly).toBe(true);
    expect(updated.binding.disabled).toBe(true);
    expect(updated.binding.maxRows).toBe(25);
    expect(updated.binding.queryTimeout).toBe(30);
  });

  test('project state migrates legacy hub bindings on read and reports cleanup problems', async () => {
    const { project, env } = await createProject();
    await mkdir(path.join(project, '.opencode', 'dbhub'), { recursive: true });
    await writeFile(
      path.join(project, '.opencode', 'dbhub', 'dbhub-orders.toml'),
      '[[sources]]\nid = "default"\ndsn = "postgresql://report:pw@pg.example.com:5432/billing?sslmode=verify-full"\n\n[[tools]]\nname = "execute_sql"\nsource = "default"\nreadonly = true\n',
      'utf8',
    );
    await writeFile(
      path.join(project, '.opencode', 'opencode.json'),
      JSON.stringify({
        mcp: {
          servers: {
            'dbhub-orders': {
              type: 'local',
              command: ['npx', '-y', '@bytebase/dbhub@2.2.0', '--config', '.opencode/dbhub/dbhub-orders.toml', '--transport', 'stdio'],
              environment: { OPENCHAMBER_DB_READONLY: '1' },
            },
          },
        },
      }),
      'utf8',
    );
    const state = await listProjectState(project, env);
    expect(state.migrationProblems).toEqual([]);
    expect(state.bindings.some((binding) => binding.alias === 'orders')).toBe(true);
    expect(await readFile(path.join(project, '.opencode', 'opencode.json'), 'utf8')).not.toContain('"dbhub-orders"');
    const legacyFiles = await readdir(path.join(project, '.opencode', 'dbhub')).catch(() => []);
    expect(legacyFiles).not.toContain('dbhub-orders.toml');
  });

  test('a migration blocked by a local name conflict retries after the binding is removed', async () => {
    const { project, env } = await createProject();
    const local = await saveProjectBinding({ directory: project, input: localInput({ alias: 'orders' }), env });
    expect(local.ok).toBe(true);
    if (!local.ok) return;
    const shared = await saveSharedDefinition({ input: localInput({ alias: 'orders' }), env });
    expect(shared.ok).toBe(true);

    await writeFile(
      path.join(project, '.opencode', 'opencode.json'),
      JSON.stringify({
        mcp: {
          servers: {
            'dbhub-orders': {
              type: 'local',
              command: ['npx', '-y', '@bytebase/dbhub@2.2.0', '--transport', 'stdio'],
              environment: { OPENCHAMBER_DB_SHARED: 'orders' },
            },
          },
        },
      }),
      'utf8',
    );

    const blocked = await listProjectState(project, env);
    expect(blocked.migrationProblems).toEqual([
      'binding "orders": could not save the shared database reference "orders" (Another database binding already uses this name)',
    ]);
    expect(blocked.bindings.find((binding) => binding.alias === 'orders')?.sharedSlug).toBeNull();

    const removed = await removeProjectBinding({ directory: project, id: local.binding.id, env });
    expect(removed.ok).toBe(true);
    const retried = await listProjectState(project, env);
    expect(retried.migrationProblems).toEqual([]);
    expect(retried.bindings.find((binding) => binding.alias === 'orders')?.sharedSlug).toBe('orders');
  });
});
