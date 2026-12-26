import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import type { JsonObject } from '../shared/json-values.js';
import { readBinding, writeBinding } from './bindings.js';
import { parseConnectionString, runConfigure, scanProjectConfigs, type ConfigureDeps, type ScanCandidate } from './configure.js';
import { createDbhubGatewayService } from './gateway-service.js';
import { dbSecretStore, listProjectState, resolveBindingForSession, saveProjectBinding } from './service.js';
import type { DbProbeResult, ResolvedDbBinding } from './types.js';

const dirs: string[] = [];

const makeProject = async (options: { blockOpencode?: boolean } = {}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-configure-'));
  dirs.push(root);
  const project = path.join(root, 'repo');
  const dataDir = path.join(root, 'data');
  await mkdir(project, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  if (options.blockOpencode === true) {
    await writeFile(path.join(project, '.opencode'), 'not a directory', 'utf8');
  } else {
    await mkdir(path.join(project, '.opencode'), { recursive: true });
  }
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCHAMBER_DATA_DIR: dataDir };
  return { project, dataDir, env };
};

const baseInput = (overrides: Partial<Parameters<typeof saveProjectBinding>[0]['input']> = {}) => ({
  alias: 'orders',
  engine: 'postgresql' as const,
  host: 'db.internal',
  port: '5432',
  database: 'orders',
  username: 'svc_user',
  password: 'cfgpass9012',
  sslMode: 'require' as const,
  readonly: false,
  dbhubVersion: '2.2.0',
  ...overrides,
});

const runCfg = (
  project: string,
  env: NodeJS.ProcessEnv,
  args: JsonObject,
  deps?: ConfigureDeps,
  extra?: { approvalGranted?: 'scan' | 'overwrite'; expectedBindingId?: string; expectedBindingRevision?: string },
) => runConfigure(args, { directory: project, env, deps, ...extra });

const probeRecorder = (result: DbProbeResult = { ok: true, detail: 'server ready' }) => {
  const calls: ResolvedDbBinding[] = [];
  const deps: ConfigureDeps = {
    probe: async (binding) => {
      calls.push(binding);
      return result;
    },
  };
  return { calls, deps };
};

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe('parseConnectionString', () => {
  test('parses URL strings with credentials and ssl mode', () => {
    const parsed = parseConnectionString('postgres://svc:cfgpass9012@db.internal:5432/orders?sslmode=require');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fields).toMatchObject({
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      username: 'svc',
      password: 'cfgpass9012',
      sslMode: 'require',
    });
  });

  test('parses JDBC URLs for mysql, mariadb and postgresql', () => {
    const mysql = parseConnectionString('jdbc:mysql://my.internal:3306/app?user=root&password=mysqlpass');
    expect(mysql.ok).toBe(true);
    if (mysql.ok) {
      expect(mysql.fields).toMatchObject({ engine: 'mysql', host: 'my.internal', port: '3306', database: 'app', username: 'root', password: 'mysqlpass' });
    }
    const mariadb = parseConnectionString('mariadb://mdb.internal/warehouse');
    expect(mariadb.ok).toBe(true);
    if (mariadb.ok) expect(mariadb.fields).toMatchObject({ engine: 'mariadb', host: 'mdb.internal', database: 'warehouse' });
    const postgresJdbc = parseConnectionString('jdbc:postgresql://pg.internal:5433/billing?user=bill&password=pgpass');
    expect(postgresJdbc.ok).toBe(true);
    if (postgresJdbc.ok) expect(postgresJdbc.fields).toMatchObject({ engine: 'postgresql', host: 'pg.internal', port: '5433', database: 'billing', username: 'bill' });
  });

  test('parses JDBC sqlserver authority and property strings', () => {
    const jdbc = parseConnectionString('jdbc:sqlserver://sql.internal:1433;databaseName=sales;user=sa;password=sqlpass;encrypt=false');
    expect(jdbc.ok).toBe(true);
    if (jdbc.ok) {
      expect(jdbc.fields).toMatchObject({
        engine: 'sqlserver',
        host: 'sql.internal',
        port: '1433',
        database: 'sales',
        username: 'sa',
        password: 'sqlpass',
      });
    }
    const props = parseConnectionString('Server=tcp:db.corp,1433;Database=erp;Uid=svc;Pwd=proppass;');
    expect(props.ok).toBe(true);
    if (props.ok) {
      expect(props.fields).toMatchObject({ engine: 'sqlserver', host: 'db.corp', port: '1433', database: 'erp', username: 'svc', password: 'proppass' });
    }
  });

  test('parses sqlite strings and rejects invalid input', () => {
    const sqlite = parseConnectionString('sqlite:./data/app.db');
    expect(sqlite.ok).toBe(true);
    if (sqlite.ok) expect(sqlite.fields).toEqual({ engine: 'sqlite', database: './data/app.db' });
    const absoluteSqlite = parseConnectionString('sqlite:///var/lib/app.db');
    expect(absoluteSqlite.ok).toBe(true);
    if (absoluteSqlite.ok) expect(absoluteSqlite.fields).toEqual({ engine: 'sqlite', database: '/var/lib/app.db' });
    for (const raw of ['', 'not a connection string', 'mongodb://host/db', 'postgres://host:99999/db', 'jdbc:sqlserver://;database=db']) {
      expect(parseConnectionString(raw).ok).toBe(false);
    }
  });
});

describe('dbhub_configure flows', () => {
  test('missing fields are returned without probing or saving', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder();
    const saved: Parameters<typeof saveProjectBinding>[0][] = [];
    const deps: ConfigureDeps = {
      ...probe.deps,
      save: async (input) => {
        saved.push(input);
        return saveProjectBinding(input);
      },
    };
    const result = await runCfg(project, env, { engine: 'postgresql' }, deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.ok).toBe(true);
    expect(result.outcome.data).toMatchObject({ missing: ['host', 'port', 'database', 'user'] });
    expect(JSON.stringify(result.outcome.data)).toContain('ask the user only for these fields');
    expect(probe.calls).toHaveLength(0);
    expect(saved).toHaveLength(0);

    const noEngine = await runCfg(project, env, { host: 'db.internal' }, deps);
    expect(noEngine.status === 'done' && noEngine.outcome.data).toMatchObject({ missing: ['engine'] });

    const sqliteMissing = await runCfg(project, env, { engine: 'sqlite' }, deps);
    expect(sqliteMissing.status === 'done' && sqliteMissing.outcome.data).toMatchObject({ missing: ['database'] });

    for (const args of [
      { engine: 'sqlite', database: './app.db', user: 'svc' },
      { engine: 'sqlite', database: './app.db', password: 'sqlitepass' },
      { engine: 'sqlite', database: './app.db', sslMode: 'require' },
      { engine: 'sqlite', database: './app.db', sshHost: 'jump' },
    ]) {
      const rejected = await runCfg(project, env, args, deps);
      expect(rejected.status).toBe('done');
      if (rejected.status === 'done') expect(rejected.outcome.code).toBe('sqlite_fields');
    }
  });

  test('successful probe saves the binding and the receipt has no secret, username or path', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder({ ok: true, detail: 'connected as postgres' });
    const saved: Parameters<typeof saveProjectBinding>[0][] = [];
    const deps: ConfigureDeps = {
      ...probe.deps,
      save: async (input) => {
        saved.push(input);
        return saveProjectBinding(input);
      },
    };
    const result = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
      password: 'cfgpass9012',
      sslMode: 'require',
    }, deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.ok).toBe(true);
    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0]?.password).toBe('cfgpass9012');
    expect(saved).toHaveLength(1);
    expect(result.outcome.data).toMatchObject({
      alias: 'orders',
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      readonly: true,
      probe: { ok: true, detail: 'connected as postgres' },
    });
    const receipt = JSON.stringify(result.outcome);
    expect(receipt).not.toContain('cfgpass9012');
    expect(receipt).not.toContain('svc_user');
    expect(receipt).not.toContain(project);
    expect(receipt).not.toContain(project.replaceAll('\\', '\\\\'));
    const stored = await listProjectState(project, env);
    expect(stored.bindings).toHaveLength(1);
    expect(stored.bindings[0]?.status).toBe('ready');
  });

  test('probe auth failure asks for the password and saves nothing', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder({ ok: false, kind: 'connection', error: 'password authentication failed for svc_user at /home/svc/app' });
    const saved: Parameters<typeof saveProjectBinding>[0][] = [];
    const deps: ConfigureDeps = {
      ...probe.deps,
      save: async (input) => {
        saved.push(input);
        return saveProjectBinding(input);
      },
    };
    const result = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
    }, deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.ok).toBe(false);
    expect(result.outcome.code).toBe('auth_failed');
    expect(result.outcome.data).toMatchObject({ missing: ['password'], probe: { ok: false, kind: 'connection' } });
    expect(saved).toHaveLength(0);
    const text = JSON.stringify(result.outcome);
    expect(text).not.toContain('svc_user');
    expect(text).not.toContain('/home/svc');
  });

  test('probe connection failure saves nothing while runtime missing saves with a warning', async () => {
    const { project, env } = await makeProject();
    const failedProbe = probeRecorder({ ok: false, kind: 'connection', error: 'connection refused' });
    const failed = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
    }, failedProbe.deps);
    expect(failed.status === 'done' && failed.outcome.code).toBe('connection_failed');
    expect((await listProjectState(project, env)).bindings).toHaveLength(0);

    const runtimeProbe = probeRecorder({ ok: false, kind: 'startup', error: 'spawn npx ENOENT' });
    const runtime = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
    }, runtimeProbe.deps);
    expect(runtime.status).toBe('done');
    if (runtime.status !== 'done') return;
    expect(runtime.outcome.ok).toBe(true);
    expect(runtime.outcome.data).toMatchObject({ probe: { ok: false, kind: 'startup' } });
    const warnings = runtime.outcome.data?.warnings;
    expect(JSON.stringify(warnings)).toContain('runtime missing');
    expect((await listProjectState(project, env)).bindings).toHaveLength(1);
  });

  test('probe exception leaves nothing saved', async () => {
    const { project, env } = await makeProject();
    const deps: ConfigureDeps = {
      probe: async () => {
        throw new Error('probe exploded at /home/svc/private');
      },
    };
    const result = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
    }, deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.code).toBe('probe_failed');
    expect(JSON.stringify(result.outcome)).not.toContain('/home/svc');
    expect((await listProjectState(project, env)).bindings).toHaveLength(0);
  });

  test('options-only changes skip the probe and keep stored credentials', async () => {
    const { project, env } = await makeProject();
    const created = await saveProjectBinding({ directory: project, input: baseInput(), env });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const probe = probeRecorder();
    const result = await runCfg(project, env, {
      source: created.binding.id,
      maxRows: 25,
      queryTimeout: 30,
    }, probe.deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.ok).toBe(true);
    expect(probe.calls).toHaveLength(0);
    expect(result.outcome.data).toMatchObject({ probe: { skipped: true }, readonly: false });
    const record = await readBinding(project, created.binding.id);
    expect(record).toMatchObject({ maxRows: 25, queryTimeout: 30, database: 'orders' });
    expect(record?.secrets.dsn).toBeTruthy();
  });

  test('read-only can be turned on from chat but never off', async () => {
    const { project, env } = await makeProject();
    const deniedNew = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
      readonly: false,
      overwrite: true,
    });
    expect(deniedNew.status === 'done' && deniedNew.outcome.code).toBe('readonly_denied');

    const created = await saveProjectBinding({ directory: project, input: baseInput({ readonly: false }), env });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const turnedOn = await runCfg(project, env, { source: created.binding.id, readonly: true });
    expect(turnedOn.status === 'done' && turnedOn.outcome.ok).toBe(true);
    const record = await readBinding(project, created.binding.id);
    expect(record?.readonly).toBe(true);

    const turnOff = await runCfg(project, env, { source: created.binding.id, readonly: false });
    expect(turnOff.status === 'done' && turnOff.outcome.code).toBe('readonly_denied');
    expect((await readBinding(project, created.binding.id))?.readonly).toBe(true);

    const writable = await saveProjectBinding({ directory: project, input: baseInput({ alias: 'billing', readonly: false }), env });
    expect(writable.ok).toBe(true);
    if (!writable.ok) return;
    const stillWritable = await runCfg(project, env, { source: writable.binding.id, maxRows: 5 }, probeRecorder().deps);
    expect(stillWritable.status === 'done' && stillWritable.outcome.ok).toBe(true);
    expect((await readBinding(project, writable.binding.id))?.readonly).toBe(false);
  });

  test('rejects SSH password inputs and never echoes them', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder();
    for (const key of ['sshPassword', 'sshPassphrase', 'passphrase']) {
      const args: JsonObject = {
        engine: 'postgresql',
        host: 'db.internal',
        port: '5432',
        database: 'orders',
        user: 'svc_user',
        [key]: 'sshcanary777',
      };
      const result = await runCfg(project, env, args, probe.deps);
      expect(result.status).toBe('done');
      if (result.status !== 'done') continue;
      expect(result.outcome.ok).toBe(false);
      expect(result.outcome.code).toBe('ssh_secret_rejected');
      expect(JSON.stringify(result.outcome)).not.toContain('sshcanary777');
    }
    expect(probe.calls).toHaveLength(0);
    expect((await listProjectState(project, env)).bindings).toHaveLength(0);
  });

  test('SSH password auth is rejected for new bindings and allowed only when already stored', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder();
    const rejected = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
      sshHost: 'jump.internal',
      sshUser: 'ops',
      sshAuthKind: 'password',
    }, probe.deps);
    expect(rejected.status === 'done' && rejected.outcome.code).toBe('ssh_secret_rejected');
    expect(JSON.stringify(rejected)).not.toContain('jump.internal');

    const created = await saveProjectBinding({
      directory: project,
      input: baseInput({
        ssh: {
          host: 'jump.internal',
          port: 22,
          user: 'ops',
          auth: 'password',
          password: 'sshstored555',
        },
      }),
      env,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const allowedProbe = probeRecorder();
    const pending = await runCfg(project, env, {
      source: created.binding.id,
      sshHost: 'jump2.internal',
      sshAuthKind: 'password',
      overwrite: true,
    }, allowedProbe.deps);
    expect(pending.status).toBe('approval');
    if (pending.status !== 'approval') return;
    const allowed = await runCfg(project, env, pending.args, allowedProbe.deps, {
      approvalGranted: 'overwrite',
      expectedBindingId: pending.bindingId ?? '',
      expectedBindingRevision: pending.bindingRevision ?? '',
    });
    expect(allowed.status).toBe('done');
    if (allowed.status !== 'done') return;
    expect(allowed.outcome.ok).toBe(true);
    expect(allowedProbe.calls[0]?.ssh?.['password']).toBe('sshstored555');
    expect(JSON.stringify(allowed.outcome)).not.toContain('sshstored555');
    expect(JSON.stringify(allowed.outcome)).not.toContain('jump2.internal');
  });

  test('SSH key fields are saved, sshOff clears SSH, and key paths stay out of receipts', async () => {
    const { project, env } = await makeProject();
    const probe = probeRecorder();
    const created = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
      sshHost: 'jump.internal',
      sshPort: '2222',
      sshUser: 'ops',
      sshAuthKind: 'key',
      sshKeyPath: '/home/ops/.ssh/id_ed25519',
      sshProxyJump: 'bastion.internal',
    }, probe.deps);
    expect(created.status).toBe('done');
    if (created.status !== 'done') return;
    expect(created.outcome.ok).toBe(true);
    expect(probe.calls[0]?.ssh).toMatchObject({ host: 'jump.internal', port: 2222, user: 'ops', auth: 'key', keyPath: '/home/ops/.ssh/id_ed25519' });
    expect(JSON.stringify(created.outcome)).not.toContain('id_ed25519');
    expect(JSON.stringify(created.outcome)).not.toContain('jump.internal');
    const state = await listProjectState(project, env);
    const id = state.bindings[0]?.id ?? '';
    const record = await readBinding(project, id);
    expect(record?.ssh?.host).toBe('jump.internal');

    const clearedProbe = probeRecorder();
    const pendingClear = await runCfg(project, env, { source: id, sshOff: true, overwrite: true }, clearedProbe.deps);
    expect(pendingClear.status).toBe('approval');
    if (pendingClear.status !== 'approval') return;
    const cleared = await runCfg(project, env, pendingClear.args, clearedProbe.deps, {
      approvalGranted: 'overwrite',
      expectedBindingId: pendingClear.bindingId ?? '',
      expectedBindingRevision: pendingClear.bindingRevision ?? '',
    });
    expect(cleared.status).toBe('done');
    if (cleared.status !== 'done') return;
    expect(cleared.outcome.ok).toBe(true);
    expect(clearedProbe.calls[0]?.ssh).toBeNull();
    expect((await readBinding(project, id))?.ssh).toBeNull();
  });

  test('renameFrom and alias updates work and derive aliases from the database name', async () => {
    const { project, env } = await makeProject();
    const created = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'Sales Reports',
      user: 'svc_user',
    }, probeRecorder().deps);
    expect(created.status).toBe('done');
    if (created.status !== 'done') return;
    expect(created.outcome.ok).toBe(true);
    expect(created.outcome.data).toMatchObject({ alias: 'sales-reports' });

    const renamed = await runCfg(project, env, { renameFrom: 'sales-reports', alias: 'reports' });
    expect(renamed.status).toBe('done');
    if (renamed.status !== 'done') return;
    expect(renamed.outcome.ok).toBe(true);
    expect(renamed.outcome.data).toMatchObject({ alias: 'reports' });
    const missing = await runCfg(project, env, { renameFrom: 'nope' });
    expect(missing.status === 'done' && missing.outcome.code).toBe('source_not_found');

    const duplicate = await runCfg(project, env, {
      engine: 'sqlite',
      database: './reports.db',
    }, probeRecorder().deps);
    expect(duplicate.status === 'done' && duplicate.outcome.code).toBe('alias_taken');
  });

  test('database-only updates reuse credentials, host changes require overwrite and drop the old secret', async () => {
    const { project, env } = await makeProject();
    const created = await saveProjectBinding({ directory: project, input: baseInput(), env });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = created.binding.id;
    const originalRef = (await readBinding(project, id))?.secrets.dsn ?? '';

    const noOverwrite = await runCfg(project, env, { source: id, database: 'orders_v2' });
    expect(noOverwrite.status === 'done' && noOverwrite.outcome.code).toBe('confirmation_required');

    const databaseProbe = probeRecorder();
    const pendingDatabase = await runCfg(project, env, { source: id, database: 'orders_v2', overwrite: true }, databaseProbe.deps);
    expect(pendingDatabase.status).toBe('approval');
    if (pendingDatabase.status !== 'approval') return;
    expect(pendingDatabase.kind).toBe('overwrite');
    expect(databaseProbe.calls).toHaveLength(0);

    const databaseSaved = await runCfg(project, env, { source: id, database: 'orders_v2', overwrite: true }, databaseProbe.deps, {
      approvalGranted: 'overwrite',
      expectedBindingId: id,
    });
    expect(databaseSaved.status).toBe('done');
    if (databaseSaved.status !== 'done') return;
    expect(databaseSaved.outcome.ok).toBe(true);
    expect(databaseProbe.calls[0]?.password).toBe('cfgpass9012');
    expect(databaseProbe.calls[0]?.database).toBe('orders_v2');
    expect((await readBinding(project, id))?.secrets.dsn).toBe(originalRef);
    expect((await readBinding(project, id))?.database).toBe('orders_v2');

    const hostProbe = probeRecorder();
    const pendingHost = await runCfg(project, env, { source: id, host: 'new.internal', overwrite: true }, hostProbe.deps);
    expect(pendingHost.status).toBe('approval');
    const hostSaved = await runCfg(project, env, { source: id, host: 'new.internal', overwrite: true }, hostProbe.deps, {
      approvalGranted: 'overwrite',
      expectedBindingId: id,
    });
    expect(hostSaved.status === 'done' && hostSaved.outcome.ok).toBe(true);
    expect(hostProbe.calls[0]?.password).toBe('');
    expect((await readBinding(project, id))?.secrets.dsn).toBeUndefined();
    expect(await dbSecretStore(env).get(originalRef)).toBeNull();
    const resolved = await resolveBindingForSession({ directory: project, env });
    expect(resolved.ok && resolved.binding.password).toBe('');
  });

  test('save failure rolls back the stored secret', async () => {
    const { project, dataDir, env } = await makeProject({ blockOpencode: true });
    const result = await runCfg(project, env, {
      engine: 'postgresql',
      host: 'db.internal',
      port: '5432',
      database: 'orders',
      user: 'svc_user',
      password: 'rollbackcanary321',
    }, probeRecorder().deps);
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.outcome.ok).toBe(false);
    expect(result.outcome.code).toBe('save_failed');
    expect(JSON.stringify(result.outcome)).not.toContain('rollbackcanary321');
    const secretsText = await readFile(path.join(dataDir, 'dbhub-secrets.json'), 'utf8').catch(() => '');
    expect(secretsText).not.toContain('rollbackcanary321');
  });
});

describe('workspace configuration scan', () => {
  const scanFixtures = async (project: string): Promise<void> => {
    await writeFile(
      path.join(project, '.env'),
      'DATABASE_URL=postgres://scanuser:cfgscanpass111@scan.db.internal:5432/analytics?sslmode=require\n',
      'utf8',
    );
    await mkdir(path.join(project, 'config'), { recursive: true });
    await writeFile(
      path.join(project, 'config', 'application.yml'),
      [
        'spring:',
        '  datasource:',
        '    url: jdbc:mysql://mysql.internal:3306/appdb',
        '    username: appuser',
        '    password: appsecret222',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(project, 'dbconfig.properties'),
      [
        'db.host=prop.internal',
        'db.port=5432',
        'db.database=proddb',
        'db.user=produser',
        'db.password=propsecret333',
      ].join('\n'),
      'utf8',
    );
    await mkdir(path.join(project, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(
      path.join(project, 'node_modules', 'pkg', '.env'),
      'DATABASE_URL=postgres://ignored:nodesecret444@ignored.internal:5432/ignored\n',
      'utf8',
    );
  };

  test('scanProjectConfigs returns metadata only with no secrets or absolute paths', async () => {
    const { project } = await makeProject();
    await scanFixtures(project);
    const candidates = await scanProjectConfigs(project);
    expect(candidates.length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(candidates);
    expect(text).toContain('.env');
    expect(text).toContain('config/application.yml');
    expect(text).toContain('dbconfig.properties');
    for (const secret of ['cfgscanpass111', 'appsecret222', 'propsecret333', 'nodesecret444']) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('node_modules');
    expect(text).not.toContain(project);
    expect(text).not.toContain(project.replaceAll('\\', '/'));
    expect(candidates.some((candidate) => candidate.host === 'scan.db.internal' && candidate.hasPassword)).toBe(true);
    expect(candidates.some((candidate) => candidate.engine === 'mysql' && candidate.username === 'appuser')).toBe(true);
    expect(candidates.some((candidate) => candidate.database === 'proddb' && candidate.hasPassword)).toBe(true);
  });

  test('configure scan requires approval and acknowledges candidates only after it', async () => {
    const { project, env } = await makeProject();
    await scanFixtures(project);
    const pending = await runCfg(project, env, { scan: true });
    expect(pending.status).toBe('approval');
    if (pending.status !== 'approval') return;
    expect(pending.kind).toBe('scan');
    expect(pending.resources).toEqual(['scan workspace configuration files for database connections']);
    const granted = await runCfg(project, env, pending.args, undefined, { approvalGranted: 'scan' });
    expect(granted.status).toBe('done');
    if (granted.status !== 'done') return;
    expect(granted.outcome.ok).toBe(true);
    const text = JSON.stringify(granted.outcome);
    expect(text).toContain('scan.db.internal');
    expect(text).not.toContain('cfgscanpass111');
    expect((await listProjectState(project, env)).bindings).toHaveLength(0);
  });
});

describe('gateway service configure approvals', () => {
  test('scan uses a single-use configure approval token and revalidates the directory', async () => {
    const { project, env } = await makeProject();
    let currentDirectory = project;
    let scanCalls = 0;
    const scanCandidates: ScanCandidate[] = [{ file: '.env', engine: 'postgresql', host: 'scan.db.internal', hasPassword: true }];
    const service = createDbhubGatewayService({
      resolveSessionDirectory: async () => currentDirectory,
      readSettings: () => ({ defaultMaxRows: 200 }),
      env,
      configureDeps: {
        scan: async () => {
          scanCalls += 1;
          return scanCandidates;
        },
      },
    });

    const request = await service.handleToolCall({ tool: 'dbhub_configure', args: { scan: true }, sessionID: 'ses_scan' });
    expect(request.status).toBe('approval_required');
    expect(request.approval?.action).toBe('dbhub_configure');
    expect(request.approval?.resources[0]).toContain('scan workspace configuration files');
    expect(scanCalls).toBe(0);
    const denied = await service.handleApproval({ token: request.token, approved: false, reason: 'denied' });
    expect(denied.code).toBe('configure_denied');
    const reused = await service.handleApproval({ token: request.token, approved: true });
    expect(reused.code).toBe('approval_expired');

    const unavailableRequest = await service.handleToolCall({ tool: 'dbhub_configure', args: { scan: true }, sessionID: 'ses_scan' });
    const unavailable = await service.handleApproval({ token: unavailableRequest.token, approved: false, reason: 'unavailable' });
    expect(unavailable.code).toBe('configure_approval_unavailable');

    const approvedRequest = await service.handleToolCall({ tool: 'dbhub_configure', args: { scan: true }, sessionID: 'ses_scan' });
    const approved = await service.handleApproval({ token: approvedRequest.token, approved: true });
    expect(approved.ok).toBe(true);
    expect(scanCalls).toBe(1);
    expect(JSON.stringify(approved.data)).toContain('scan.db.internal');
    expect((await service.handleApproval({ token: approvedRequest.token, approved: true })).code).toBe('approval_expired');

    const staleRequest = await service.handleToolCall({ tool: 'dbhub_configure', args: { scan: true }, sessionID: 'ses_scan' });
    currentDirectory = path.join(project, 'moved');
    const changed = await service.handleApproval({ token: staleRequest.token, approved: true });
    expect(changed.code).toBe('session_changed');
    expect(scanCalls).toBe(1);
  });

  test('SSL changes require overwrite approval and stop if the binding changed meanwhile', async () => {
    const { project, env } = await makeProject();
    const created = await saveProjectBinding({ directory: project, input: baseInput(), env });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = created.binding.id;
    const service = createDbhubGatewayService({
      resolveSessionDirectory: async () => project,
      readSettings: () => ({ defaultMaxRows: 200 }),
      env,
      configureDeps: { probe: async () => ({ ok: true }) },
    });

    const unconfirmed = await service.handleToolCall({
      tool: 'dbhub_configure',
      args: { source: id, sslMode: 'verify-full' },
      sessionID: 'ses_ssl',
    });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.code).toBe('confirmation_required');

    const pending = await service.handleToolCall({
      tool: 'dbhub_configure',
      args: { source: id, sslMode: 'verify-full', overwrite: true },
      sessionID: 'ses_ssl',
    });
    expect(pending.status).toBe('approval_required');
    if (pending.status !== 'approval_required') return;
    const record = await readBinding(project, id);
    expect(record).not.toBeNull();
    if (record === null) return;
    const advanced = await writeBinding(project, { ...record, updatedAt: new Date(Date.now() + 1000).toISOString() });
    expect(advanced.ok).toBe(true);
    const approved = await service.handleApproval({ token: pending.token, approved: true });
    expect(approved.ok).toBe(false);
    expect(approved.code).toBe('binding_changed');
    expect((await readBinding(project, id))?.sslMode).toBe('require');
  });

  test('overwrite requires approval and saves only after the approved resume', async () => {
    const { project, env } = await makeProject();
    const created = await saveProjectBinding({ directory: project, input: baseInput(), env });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = created.binding.id;
    const probes: ResolvedDbBinding[] = [];
    const service = createDbhubGatewayService({
      resolveSessionDirectory: async () => project,
      readSettings: () => ({ defaultMaxRows: 200 }),
      env,
      configureDeps: {
        probe: async (binding) => {
          probes.push(binding);
          return { ok: true };
        },
      },
    });

    const unconfirmed = await service.handleToolCall({
      tool: 'dbhub_configure',
      args: { source: id, host: 'new.internal' },
      sessionID: 'ses_overwrite',
    });
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.code).toBe('confirmation_required');
    expect(probes).toHaveLength(0);

    const pending = await service.handleToolCall({
      tool: 'dbhub_configure',
      args: { source: id, host: 'new.internal', overwrite: true },
      sessionID: 'ses_overwrite',
    });
    expect(pending.status).toBe('approval_required');
    expect(pending.approval?.action).toBe('dbhub_configure');
    expect(pending.approval?.resources[0]).toContain('overwrite connection for "orders"');
    expect(JSON.stringify(pending)).not.toContain('svc_user');
    expect(probes).toHaveLength(0);

    const approved = await service.handleApproval({ token: pending.token, approved: true });
    expect(approved.ok).toBe(true);
    expect(probes).toHaveLength(1);
    expect(probes[0]?.host).toBe('new.internal');
    expect((await readBinding(project, id))?.host).toBe('new.internal');
    expect((await service.handleApproval({ token: pending.token, approved: true })).code).toBe('approval_expired');
  });
});

describe('oracle and clickhouse connection strings', () => {
  test('parses oracle and clickhouse URLs', () => {
    expect(parseConnectionString('oracle://scott:pw@ora.internal:1521/ORCL')).toEqual({
      ok: true,
      fields: {
        engine: 'oracle',
        host: 'ora.internal',
        port: '1521',
        database: 'ORCL',
        username: 'scott',
        password: 'pw',
      },
    });
    expect(parseConnectionString('clickhouse://analytics:pw@ch.internal:8443/events?sslmode=verify-full')).toEqual({
      ok: true,
      fields: {
        engine: 'clickhouse',
        host: 'ch.internal',
        port: '8443',
        database: 'events',
        username: 'analytics',
        password: 'pw',
        sslMode: 'verify-full',
      },
    });
  });
});
