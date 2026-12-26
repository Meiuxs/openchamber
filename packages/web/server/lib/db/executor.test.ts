import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import {
  buildDbhubDsn,
  buildDbhubToml,
  dbhubVersionFromInitializeResult,
  defaultMaxRowsOf,
  executeDbTool,
  executeMaxRowsOf,
  parseGatewayToolEnvelope,
  resolveExportDir,
} from './executor.js';
import type { ResolvedDbBinding } from './types.js';

const TEST_SECRET = 'alpha-secret-123';

const bindingOf = (overrides: Partial<ResolvedDbBinding> = {}): ResolvedDbBinding => ({
  bindingId: 'dbh_a1b2c3d4',
  alias: 'orders',
  engine: 'postgresql',
  host: 'db.internal',
  port: '5432',
  database: 'orders',
  username: 'svc_agent',
  password: TEST_SECRET,
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  shared: false,
  sharedSlug: null,
  directory: '',
  ...overrides,
});

test('the TOML uses placeholders for every secret and declares both tools', () => {
  const built = buildDbhubToml({
    binding: bindingOf({ sslMode: 'require' }),
    readonly: true,
    maxRows: 200,
  });
  expect(built.toml).toContain('[[sources]]');
  expect(built.toml).toContain('id = "default"');
  expect(built.toml).toContain('dsn = "${OPENCHAMBER_DB_DSN}"');
  expect(built.toml).toContain('sslmode = "require"');
  expect(built.toml).toContain('query_timeout = 60');
  expect(built.toml).toContain('connection_timeout = 15');
  expect(built.toml).not.toContain(TEST_SECRET);
  expect(built.toml).not.toContain('svc_agent');

  const executeBlock = built.toml.slice(built.toml.indexOf('name = "execute_sql"'));
  expect(executeBlock).toContain('source = "default"');
  expect(executeBlock).toContain('readonly = true');
  expect(executeBlock).toContain('max_rows = 200');

  expect(built.toml).toContain('[[tools]]\nname = "search_objects"\nsource = "default"');
  const searchBlock = built.toml.slice(built.toml.lastIndexOf('name = "search_objects"'));
  expect(searchBlock).not.toContain('readonly');
  expect(searchBlock).not.toContain('max_rows');

  expect(built.env.OPENCHAMBER_DB_DSN).toBe(`postgresql://svc_agent:${TEST_SECRET}@db.internal:5432/orders`);
  expect(built.secrets).toContain(TEST_SECRET);
});

test('max_rows is omitted for null and zero and readonly can be false', () => {
  const omittedNull = buildDbhubToml({ binding: bindingOf(), readonly: false, maxRows: null });
  expect(omittedNull.toml).toContain('readonly = false');
  expect(omittedNull.toml).not.toContain('max_rows');

  const omittedZero = buildDbhubToml({ binding: bindingOf(), readonly: true, maxRows: 0 });
  expect(omittedZero.toml).not.toContain('max_rows');
});

test('the DSN encodes credentials and database names', () => {
  const dsn = buildDbhubDsn(bindingOf({
    username: 'user name@corp',
    password: 'p@ss:word/?#',
    database: 'orders db/2026',
  }));
  expect(dsn).toBe(
    'postgresql://user%20name%40corp:p%40ss%3Aword%2F%3F%23@db.internal:5432/orders%20db%2F2026',
  );
});

test('SQL Server keeps sslmode in the DSN query and TOML', () => {
  const binding = bindingOf({ engine: 'sqlserver', port: '1433', sslMode: 'require' });
  expect(buildDbhubDsn(binding)).toBe(
    `sqlserver://svc_agent:${TEST_SECRET}@db.internal:1433/orders?sslmode=require`,
  );
  const built = buildDbhubToml({ binding, readonly: true, maxRows: null });
  expect(built.toml).toContain('sslmode = "require"');
});

test('SQLite uses a URI encoded file DSN and no account or SSL fields', () => {
  const binding = bindingOf({
    engine: 'sqlite',
    host: '',
    port: '',
    database: 'C:\\Data\\orders 1#?.db',
    username: '',
    password: '',
    sslMode: 'require',
  });
  const dsn = buildDbhubDsn(binding);
  expect(dsn).toBe('sqlite:///C:/Data/orders%201%23%3F.db');
  const built = buildDbhubToml({ binding, readonly: true, maxRows: null });
  expect(built.toml).not.toContain('sslmode');
  expect(built.toml).not.toContain('ssh_');
  expect(built.env.OPENCHAMBER_DB_DSN).toBe(dsn);
});

test('SSH secrets move to environment variables while non-secret tunnel fields stay in TOML', () => {
  const sshPassword = 'ssh-pass-456';
  const passphrase = 'key-pass-789';
  const binding = bindingOf({
    ssh: {
      host: 'bastion.internal',
      port: 2222,
      user: 'jump',
      auth: 'password',
      proxyJump: 'edge.internal',
      hostKeyFingerprint: 'SHA256:abc',
      password: sshPassword,
      passphrase,
    },
  });
  const built = buildDbhubToml({ binding, readonly: true, maxRows: null });
  expect(built.toml).toContain('ssh_host = "bastion.internal"');
  expect(built.toml).toContain('ssh_port = 2222');
  expect(built.toml).toContain('ssh_user = "jump"');
  expect(built.toml).toContain('ssh_password = "${OPENCHAMBER_DB_SSH_PASSWORD}"');
  expect(built.toml).toContain('ssh_passphrase = "${OPENCHAMBER_DB_SSH_PASSPHRASE}"');
  expect(built.toml).toContain('ssh_proxy_jump = "edge.internal"');
  expect(built.toml).toContain('ssh_host_key_fingerprint = "SHA256:abc"');
  expect(built.toml).not.toContain(sshPassword);
  expect(built.toml).not.toContain(passphrase);
  expect(built.env.OPENCHAMBER_DB_SSH_PASSWORD).toBe(sshPassword);
  expect(built.env.OPENCHAMBER_DB_SSH_PASSPHRASE).toBe(passphrase);
  expect(built.secrets).toContain(sshPassword);
  expect(built.secrets).toContain(passphrase);
});

test('SSH key and agent authentication map to their dbhub fields', () => {
  const keyBinding = bindingOf({
    ssh: {
      host: 'bastion',
      port: 22,
      user: 'jump',
      auth: 'key',
      keyPath: 'C:\\keys\\id_ed25519',
    },
  });
  const keyBuilt = buildDbhubToml({ binding: keyBinding, readonly: true, maxRows: null });
  expect(keyBuilt.toml).toContain('ssh_key = "C:\\\\keys\\\\id_ed25519"');
  expect(keyBuilt.toml).not.toContain('ssh_agent');

  const agentBinding = bindingOf({
    ssh: { host: 'bastion', port: 22, user: 'jump', auth: 'agent' },
  });
  const agentBuilt = buildDbhubToml({ binding: agentBinding, readonly: true, maxRows: null, sshAgentSocket: '/tmp/ssh-agent.sock' });
  expect(agentBuilt.toml).toContain('ssh_agent = "/tmp/ssh-agent.sock"');
  expect(agentBuilt.toml).not.toContain('ssh_password');
});

test('the actual dbhub version is read from the initialize result', () => {
  expect(dbhubVersionFromInitializeResult({ serverInfo: { name: 'dbhub', version: '2.2.0' } })).toBe('2.2.0');
  expect(dbhubVersionFromInitializeResult({ _meta: { 'io.modelcontextprotocol/serverInfo': { version: '2.3.0' } } })).toBe('2.3.0');
  expect(dbhubVersionFromInitializeResult({})).toBeUndefined();
});

test('default max rows resolves the global setting', () => {
  expect(defaultMaxRowsOf(undefined)).toBe(200);
  expect(defaultMaxRowsOf(200)).toBe(200);
  expect(defaultMaxRowsOf(0)).toBeNull();
  expect(defaultMaxRowsOf(null)).toBeNull();
  expect(defaultMaxRowsOf(-1)).toBe(200);
  expect(defaultMaxRowsOf(1.5)).toBe(200);
  expect(executeMaxRowsOf(null, 75)).toBe(75);
  expect(executeMaxRowsOf(0, 75)).toBe(0);
  expect(executeMaxRowsOf(10, 75)).toBe(10);
});

test('the export directory resolves defaults, home and relative paths', () => {
  const previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  const dataDir = path.join(os.tmpdir(), 'oc-executor-data');
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  try {
    expect(resolveExportDir(null)).toBe(path.join(dataDir, 'dbhub-exports'));
    expect(resolveExportDir('reports')).toBe(path.resolve(dataDir, 'reports'));
    expect(resolveExportDir('~')).toBe(os.homedir());
    expect(resolveExportDir('~/out')).toBe(path.join(os.homedir(), 'out'));
    expect(resolveExportDir(path.join(os.tmpdir(), 'abs'))).toBe(path.join(os.tmpdir(), 'abs'));
  } finally {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
  }
});

test('a success envelope normalizes count and shown and scrubs secrets', () => {
  const text = JSON.stringify({
    success: true,
    data: {
      statements: [{
        sql: `SELECT '${TEST_SECRET}'`,
        rows: [{ note: `value ${TEST_SECRET}`, nested: [`${TEST_SECRET}`] }],
        count: 5,
        truncated: true,
      }],
      messages: [`done ${TEST_SECRET}`],
    },
  });
  const result = parseGatewayToolEnvelope(text, false, [TEST_SECRET]);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.statements).toHaveLength(1);
  const statement = result.statements[0];
  expect(statement).toBeDefined();
  if (!statement) return;
  expect(statement.count).toBe(5);
  expect(statement.shown).toBe(1);
  expect(statement.truncated).toBe(true);
  expect(statement.sql).not.toContain(TEST_SECRET);
  expect(JSON.stringify(statement.rows)).not.toContain(TEST_SECRET);
  expect(result.messages?.[0]).not.toContain(TEST_SECRET);
});

test('an error envelope keeps the dbhub code and hides secrets', () => {
  const text = JSON.stringify({
    success: false,
    error: `Access denied using ${TEST_SECRET}`,
    code: 'READONLY_VIOLATION',
  });
  const result = parseGatewayToolEnvelope(text, true, [TEST_SECRET]);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe('tool');
  expect(result.code).toBe('READONLY_VIOLATION');
  expect(result.error).not.toContain(TEST_SECRET);
});

test('unparseable output becomes a tool error', () => {
  expect(parseGatewayToolEnvelope('not json', false)).toEqual({
    ok: false,
    kind: 'tool',
    error: 'not json',
  });
});

test('invalid tool arguments fail before any process or temp file starts', async () => {
  const binding = bindingOf();
  expect(await executeDbTool({
    binding,
    tool: 'execute_sql',
    arguments: { sql: '   ' },
  })).toEqual({ ok: false, kind: 'request', error: 'SQL is required' });

  expect(await executeDbTool({
    binding,
    tool: 'execute_sql',
    arguments: { sql: 'x'.repeat(64 * 1024 + 1) },
  })).toEqual({ ok: false, kind: 'request', error: 'SQL is too large' });

  expect(await executeDbTool({
    binding,
    tool: 'search_objects',
    arguments: { pattern: 'orders' },
  })).toEqual({ ok: false, kind: 'request', error: 'object_type is required for object search' });

  expect(await executeDbTool({
    binding: bindingOf({ dbhubVersion: '0.9.0' }),
    tool: 'execute_sql',
    arguments: { sql: 'SELECT 1' },
  })).toMatchObject({ ok: false, kind: 'request' });
});

test('a missing SSH password fails before spawning dbhub', async () => {
  const binding = bindingOf({
    ssh: { host: 'bastion', port: 22, user: 'jump', auth: 'password' },
  });
  const result = await executeDbTool({
    binding,
    tool: 'execute_sql',
    arguments: { sql: 'SELECT 1' },
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe('request');
  expect(result.error).toMatch(/missing a stored secret/i);
});

test('a cancelled signal short-circuits the execution', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await executeDbTool({
    binding: bindingOf(),
    tool: 'execute_sql',
    arguments: { sql: 'SELECT 1' },
    signal: controller.signal,
  });
  expect(result).toEqual({ ok: false, kind: 'transport', error: 'The database request was cancelled' });
});

test('a missing npx fails without leaving a temp TOML behind', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'oc-executor-data-'));
  const emptyPath = await mkdtemp(path.join(os.tmpdir(), 'oc-executor-no-npx-'));
  const previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  const previousPath = process.env.PATH;
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  process.env.PATH = emptyPath;
  try {
    const result = await executeDbTool({
      binding: bindingOf(),
      tool: 'execute_sql',
      arguments: { sql: 'SELECT 1' },
      timeoutMs: 3000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('transport');
      expect(result.error).toMatch(/npx|ENOENT/i);
    }
    const remaining = await readdir(path.join(dataDir, 'dbhub', 'tmp'));
    expect(remaining.filter((name) => name.endsWith('.toml'))).toEqual([]);
  } finally {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
    process.env.PATH = previousPath;
    await rm(emptyPath, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('oracle and clickhouse DSNs use their native schemes and sslmode query', () => {
  const oracle = buildDbhubDsn(bindingOf({
    engine: 'oracle',
    port: '1521',
    database: 'ORCLPDB1',
    sslMode: 'require',
  }));
  expect(oracle).toBe(`oracle://svc_agent:${TEST_SECRET}@db.internal:1521/ORCLPDB1`);

  const clickhouse = buildDbhubDsn(bindingOf({
    engine: 'clickhouse',
    port: '8443',
    sslMode: 'verify-full',
  }));
  expect(clickhouse).toBe(`clickhouse://svc_agent:${TEST_SECRET}@db.internal:8443/orders?sslmode=verify-full`);
});

test('explain_sql and health_check tools are emitted only when enabled', () => {
  const disabled = buildDbhubToml({ binding: bindingOf(), readonly: true, maxRows: 200 });
  expect(disabled.toml).not.toContain('explain_sql');
  expect(disabled.toml).not.toContain('health_check');

  const built = buildDbhubToml({
    binding: bindingOf({ tools: { explainSql: true, healthCheck: true } }),
    readonly: true,
    maxRows: 200,
  });
  expect(built.toml).toContain('[[tools]]\nname = "explain_sql"\nsource = "default"');
  expect(built.toml).toContain('[[tools]]\nname = "health_check"\nsource = "default"');
  const explainBlock = built.toml.slice(built.toml.indexOf('name = "explain_sql"'), built.toml.indexOf('name = "health_check"'));
  expect(explainBlock).not.toContain('readonly');
  expect(explainBlock).not.toContain('max_rows');
  const healthBlock = built.toml.slice(built.toml.indexOf('name = "health_check"'));
  expect(healthBlock).not.toContain('readonly');
  expect(healthBlock).not.toContain('max_rows');
});
