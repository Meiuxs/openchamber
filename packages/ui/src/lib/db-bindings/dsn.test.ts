import { describe, expect, test } from 'bun:test';
import {
  bindingInputOf,
  bindingSignatureOf,
  buildDbBindingPrompt,
  buildDbDsn,
  dbBindingPromptFor,
  dbSslModesForEngine,
  defaultDbPortFor,
  isBindingComplete,
  isValidBindingAlias,
  listDbBindings,
  parseDbConnectionUrl,
  resolveEffectiveBinding,
  sharedInputOf,
  specOfBindingView,
  specOfSharedView,
  suggestBindingAlias,
  summarizeDbhubError,
  type DbBindingSpec,
  type DbBindingView,
  type DbConnectionFields,
  type DbSslMode,
} from './dsn';

const fields = (overrides: Partial<DbConnectionFields> = {}): DbConnectionFields => ({
  engine: 'mysql',
  host: 'db-internal.local',
  port: '3306',
  database: 'orders',
  username: 'svc_agent',
  password: 'hunter2',
  sslMode: '',
  ...overrides,
});

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'bnd_orders',
  alias: 'orders',
  engine: 'mysql',
  host: 'db.a',
  port: '3306',
  database: 'orders',
  username: 'u',
  sslMode: '' as DbSslMode,
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: null,
  disabled: false,
  status: 'ready',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...overrides,
});

describe('dbSslModesForEngine', () => {
  test('mirrors the backend supported modes per engine', () => {
    expect(dbSslModesForEngine('sqlite')).toEqual(['']);
    expect(dbSslModesForEngine('postgresql')).toEqual(['', 'disable', 'require', 'verify-ca', 'verify-full']);
    expect(dbSslModesForEngine('mysql')).toEqual(['', 'disable', 'require', 'verify-ca', 'verify-full']);
    expect(dbSslModesForEngine('sqlserver')).toEqual(['', 'disable', 'require', 'verify-full']);
    expect(dbSslModesForEngine('oracle')).toEqual(['', 'disable', 'require', 'verify-full']);
    expect(dbSslModesForEngine('clickhouse')).toEqual(['', 'disable', 'require', 'verify-full']);
  });
});

describe('parseDbConnectionUrl', () => {
  test('parses a mysql URL with credentials', () => {
    expect(parseDbConnectionUrl('mysql://svc_agent:hunter2@db-internal.local:3307/orders?sslmode=require'))
      .toEqual(fields({ port: '3307', sslMode: 'require' }));
  });

  test('parses postgres and postgresql schemes', () => {
    const expected = fields({ engine: 'postgresql', port: '5432', host: 'db.internal', database: 'analytics', username: 'u', password: 'p' });
    expect(parseDbConnectionUrl('postgres://u:p@db.internal/analytics')).toEqual(expected);
    expect(parseDbConnectionUrl('postgresql://u:p@db.internal/analytics')).toEqual(expected);
  });

  test('parses mariadb URLs as mariadb', () => {
    expect(parseDbConnectionUrl('mariadb://u:p@db.local:3307/shop')?.engine).toBe('mariadb');
  });

  test('fills the default port per engine', () => {
    expect(parseDbConnectionUrl('mysql://u@host/db')?.port).toBe('3306');
    expect(parseDbConnectionUrl('mariadb://u@host/db')?.port).toBe('3306');
    expect(parseDbConnectionUrl('postgres://u@host/db')?.port).toBe('5432');
    expect(parseDbConnectionUrl('oracle://u@host/db')?.port).toBe('1521');
    expect(parseDbConnectionUrl('clickhouse://u@host/db')?.port).toBe('8123');
    expect(parseDbConnectionUrl('clickhouse://u@host/db?sslmode=require')?.port).toBe('8443');
  });

  test('parses oracle and clickhouse schemes', () => {
    expect(parseDbConnectionUrl('oracle://scott:pw@ora.internal:1521/ORCL')).toMatchObject({
      engine: 'oracle',
      host: 'ora.internal',
      port: '1521',
      database: 'ORCL',
      username: 'scott',
      password: 'pw',
    });
    expect(parseDbConnectionUrl('clickhouse://reader:pw@ch.internal:8443/events?sslmode=verify-full')).toMatchObject({
      engine: 'clickhouse',
      host: 'ch.internal',
      port: '8443',
      database: 'events',
      sslMode: 'verify-full',
    });
  });

  test('decodes URL-encoded passwords', () => {
    const value = 'ab:cd12';
    const parsed = parseDbConnectionUrl(`mysql://u:${encodeURIComponent(value)}@host/db`);
    expect(parsed?.password).toBe(value);
  });

  test('strips a jdbc: prefix', () => {
    const parsed = parseDbConnectionUrl('jdbc:mysql://u:p@host:3306/db');
    expect(parsed?.host).toBe('host');
    expect(parsed?.database).toBe('db');
  });

  test('rejects non-database URLs', () => {
    expect(parseDbConnectionUrl('https://example.com/path')).toBeNull();
    expect(parseDbConnectionUrl('npx -y @bytebase/dbhub')).toBeNull();
    expect(parseDbConnectionUrl('')).toBeNull();
    expect(parseDbConnectionUrl('mysql://u:p@host/db and more words')).toBeNull();
  });
});

describe('buildDbDsn', () => {
  test('round-trips through the parser', () => {
    const dsn = buildDbDsn(fields());
    expect(parseDbConnectionUrl(dsn)).toEqual(fields());
  });

  test('encodes special characters and optional ssl', () => {
    const value = 'ab:cd12';
    const dsn = buildDbDsn(fields({ password: value, sslMode: 'disable' }));
    expect(dsn).toBe(`mysql://svc_agent:${encodeURIComponent(value)}@db-internal.local:3306/orders?sslmode=disable`);
  });

  test('omits auth when no username and skips empty port', () => {
    const dsn = buildDbDsn(fields({ username: '', password: '', port: '' }));
    expect(dsn).toBe('mysql://db-internal.local/orders');
  });

  test('builds a sqlite file URL', () => {
    const dsn = buildDbDsn(fields({ engine: 'sqlite', host: '', port: '', username: '', password: '', database: '/data/app.db' }));
    expect(dsn.startsWith('sqlite:///')).toBe(true);
  });

  test('builds oracle and clickhouse URLs with their schemes and sslmode', () => {
    expect(buildDbDsn(fields({ engine: 'oracle', host: 'ora.internal', port: '1521', database: 'ORCL', username: 'scott', password: 'pw' })))
      .toBe('oracle://scott:pw@ora.internal:1521/ORCL');
    expect(buildDbDsn(fields({ engine: 'clickhouse', host: 'ch.internal', port: '8443', database: 'events', username: 'reader', password: 'pw', sslMode: 'verify-full' })))
      .toBe('clickhouse://reader:pw@ch.internal:8443/events?sslmode=verify-full');
  });

  test('derives the clickhouse TLS port from the ssl mode', () => {
    expect(defaultDbPortFor('oracle', '')).toBe('1521');
    expect(defaultDbPortFor('clickhouse', '')).toBe('8123');
    expect(defaultDbPortFor('clickhouse', 'require')).toBe('8443');
    expect(defaultDbPortFor('clickhouse', 'verify-full')).toBe('8443');
    expect(defaultDbPortFor('clickhouse', 'disable')).toBe('8123');
  });
});

describe('validation', () => {
  test('validates aliases with the server rule', () => {
    expect(isValidBindingAlias('orders-db')).toBe(true);
    expect(isValidBindingAlias('Orders-DB')).toBe(true);
    expect(isValidBindingAlias('Orders DB')).toBe(false);
    expect(isValidBindingAlias('a')).toBe(true);
    expect(isValidBindingAlias('-bad')).toBe(false);
    expect(isValidBindingAlias('bad-')).toBe(true);
    expect(isValidBindingAlias('')).toBe(false);
  });

  test('binding completeness requires alias, host, database and only the file path for sqlite', () => {
    const base: DbBindingSpec = {
      ...fields(),
      id: null,
      alias: 'orders',
      readonly: true,
      dbhubVersion: '2.2.0',
      maxRows: null,
      queryTimeout: 60,
      ssh: null,
      hasPassword: false,
      hasSshPassword: false,
      hasSshPassphrase: false,
    };
    expect(isBindingComplete(base)).toBe(true);
    expect(isBindingComplete({ ...base, host: '' })).toBe(false);
    expect(isBindingComplete({ ...base, database: '' })).toBe(false);
    expect(isBindingComplete({ ...base, alias: 'bad!' })).toBe(false);
    expect(isBindingComplete({ ...base, engine: 'sqlite', host: '', port: '', database: '/tmp/app.db' })).toBe(true);
    expect(isBindingComplete({ ...base, engine: 'sqlite', host: '', port: '', database: '' })).toBe(false);
  });

  test('suggestBindingAlias derives a free alias from the database name', () => {
    expect(suggestBindingAlias('orders_archive', [])).toBe('orders-archive');
    expect(suggestBindingAlias('Orders.DB', [])).toBe('orders-db');
    expect(suggestBindingAlias('', ['x'])).toBe('db');
    expect(suggestBindingAlias('orders', ['orders'])).toBe('orders-2');
    expect(suggestBindingAlias('orders', ['orders', 'orders-2'])).toBe('orders-3');
    expect(suggestBindingAlias('Orders', ['orders'])).toBe('orders-2');
  });

  test('summarizeDbhubError keeps the cause and drops stack frames', () => {
    const denied = [
      'Configuration source: environment variable Connecting to 1 database source(s)...',
      '- default: mysql://app@db.local:3306/orders',
      'Failed to connect to MySQL database: Error: connect ECONNREFUSED 10.0.0.9:3306',
      '    at _MySQLConnector.connect (file:///tmp/dbhub/dist/mysql.js:201:38)',
      '    at async ConnectorManager.connectSource (file:///tmp/dbhub/dist/chunk.js:2324:7)',
      'Fatal error: Error: connect ECONNREFUSED 10.0.0.9:3306',
      '    at main (file:///tmp/dbhub/dist/index.js:1975:5)',
    ].join('\n');
    expect(summarizeDbhubError(denied)).toBe('connect ECONNREFUSED 10.0.0.9:3306');

    const sqlMessage = 'boom ... { code: \'ER_ACCESS_DENIED_ERROR\', sqlMessage: "Access denied for user \'app\'@\'10.1.1.1\'" }';
    expect(summarizeDbhubError(sqlMessage)).toBe("Access denied for user 'app'@'10.1.1.1'");

    expect(summarizeDbhubError('Connection test timed out')).toBe('Connection test timed out');
  });
});

describe('v2 binding forms', () => {
  test('specOfBindingView never pre-fills the password and preserves SSH non-secrets', () => {
    const spec = specOfBindingView(binding({
      hasPassword: true,
      ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: '/home/ops/.ssh/id_ed25519' },
      sharedSlug: 'orders',
      maxRows: 50,
      queryTimeout: 30,
    }));
    expect(spec).toMatchObject({
      id: 'bnd_orders',
      alias: 'orders',
      password: '',
      hasPassword: true,
      maxRows: 50,
      queryTimeout: 30,
      shared: true,
    });
    expect(spec.ssh).toEqual({ host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: '/home/ops/.ssh/id_ed25519' });
  });

  test('specOfSharedView also starts with a blank password', () => {
    const spec = specOfSharedView({
      slug: 'team',
      alias: 'team',
      engine: 'postgresql',
      host: 'db.local',
      port: '5432',
      database: 'app',
      username: 'u',
      sslMode: 'require',
      readonly: true,
      maxRows: 100,
      queryTimeout: 45,
      ssh: null,
      hasPassword: true,
      hasSshPassword: false,
      hasSshPassphrase: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(spec).toMatchObject({ id: null, alias: 'team', password: '', hasPassword: true, dbhubVersion: '2.2.0' });
  });

  test('bindingInputOf omits a blank password, keeps SSH and advanced fields', () => {
    const spec: DbBindingSpec = {
      ...fields({ password: '' }),
      id: 'bnd_orders',
      alias: 'Orders',
      readonly: false,
      dbhubVersion: '2.2.0',
      maxRows: 25,
      queryTimeout: 15,
      ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: '/k' },
      hasPassword: true,
      hasSshPassword: false,
      hasSshPassphrase: false,
    };
    const input = bindingInputOf(spec);
    expect(input.alias).toBe('orders');
    expect('password' in input).toBe(false);
    expect(input.ssh).toEqual({ host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: '/k' });
    expect(input.maxRows).toBe(25);
    expect(input.queryTimeout).toBe(15);
    expect(input.tools).toEqual({ explainSql: false, healthCheck: false });
    expect(bindingInputOf({ ...spec, password: 'new-secret' }).password).toBe('new-secret');  });

  test('specOfBindingView and bindingInputOf round-trip tool toggles', () => {
    const spec = specOfBindingView(binding({ tools: { explainSql: true, healthCheck: true } }));
    expect(spec.tools).toEqual({ explainSql: true, healthCheck: true });
    const input = bindingInputOf({ ...spec, tools: { explainSql: false, healthCheck: true } });
    expect(input.tools).toEqual({ explainSql: false, healthCheck: true });
    expect(bindingInputOf({ ...spec, tools: undefined }).tools).toEqual({ explainSql: false, healthCheck: false });
  });

  test('bindingInputOf blanks connection fields the server rejects for sqlite', () => {
    const spec: DbBindingSpec = {
      ...fields({ engine: 'sqlite', host: 'ignored', port: '3306', username: 'u', password: 'secret', database: '/data/app.db', sslMode: 'require' }),
      id: null,
      alias: 'local',
      readonly: true,
      dbhubVersion: '2.2.0',
      maxRows: null,
      queryTimeout: 60,
      ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' },
      hasPassword: false,
      hasSshPassword: false,
      hasSshPassphrase: false,
    };
    const input = bindingInputOf(spec);
    expect(input).toMatchObject({ engine: 'sqlite', host: '', port: '', username: '', sslMode: '', ssh: null });
    expect('password' in input).toBe(false);
    expect(input.database).toBe('/data/app.db');
  });

  test('sharedInputOf forces read-only and includes maxRows, queryTimeout and scope', () => {
    const spec: DbBindingSpec = {
      ...fields({ password: '' }),
      id: null,
      alias: 'team',
      readonly: false,
      dbhubVersion: '2.2.0',
      maxRows: 100,
      queryTimeout: 30,
      ssh: null,
      hasPassword: true,
      hasSshPassword: false,
      hasSshPassphrase: false,
    };
    expect(sharedInputOf(spec, ['path_a'])).toMatchObject({
      alias: 'team',
      readonly: true,
      maxRows: 100,
      queryTimeout: 30,
      projectIds: ['path_a'],
    });
    expect(sharedInputOf(spec).projectIds).toEqual([]);
  });
});

describe('session binding choice', () => {
  test('lists only usable bindings and resolves selected, primary, then first', () => {
    const all = [
      binding({ id: 'bnd_orders', alias: 'orders', host: 'db.a' }),
      binding({ id: 'bnd_archive', alias: 'archive', host: 'db.b' }),
      binding({ id: 'bnd_remote', alias: 'remote', host: '', status: 'unsupportedRuntime' }),
    ];
    const list = listDbBindings(all);
    expect(list.map((entry) => entry.id)).toEqual(['bnd_orders', 'bnd_archive']);
    expect(resolveEffectiveBinding(list, 'bnd_archive', null)?.id).toBe('bnd_archive');
    expect(resolveEffectiveBinding(list, 'bnd_archive', 'bnd_orders')?.id).toBe('bnd_orders');
    // A stale primary or a stale selection falls back to the first binding.
    expect(resolveEffectiveBinding(list, 'bnd_gone', null)?.id).toBe('bnd_orders');
    expect(resolveEffectiveBinding(list, null, 'bnd_gone')?.id).toBe('bnd_orders');
    expect(resolveEffectiveBinding([], null, null)).toBeNull();
  });

  test('skips disabled, missing-secret, missing-definition and out-of-scope bindings', () => {
    const list = listDbBindings([
      binding({ id: 'a', disabled: true }),
      binding({ id: 'b', status: 'missingSecret' }),
      binding({ id: 'c', status: 'definitionMissing' }),
      binding({ id: 'd', status: 'outOfScope' }),
      binding({ id: 'e', status: 'disabled' }),
      binding({ id: 'f', status: 'ready' }),
    ]);
    expect(list.map((entry) => entry.id)).toEqual(['f']);
  });

  test('builds a prompt naming the source handle and gateway tools', () => {
    const list = listDbBindings([binding({ id: 'bnd_orders', alias: 'orders', host: 'db.a' })]);
    const text = buildDbBindingPrompt(list[0]!);
    expect(text).toContain('orders');
    expect(text).toContain('bnd_orders');
    expect(text).toContain('db.a:3306/orders');
    expect(text).toContain('只读');
    expect(text).toContain('dbhub_list_sources');
    expect(text).toContain('dbhub_execute_sql');
    expect(text).toContain('dbhub_search_objects');
    expect(text).not.toContain('hunter2');
  });

  test('sqlite prompt target is the file path', () => {
    const list = listDbBindings([binding({
      id: 'bnd_local',
      alias: 'local',
      engine: 'sqlite',
      host: '',
      port: '',
      database: '/data/app.db',
      readonly: false,
    })]);
    const text = buildDbBindingPrompt(list[0]!, '{name} {entry} {target} {mode}', { readonly: 'read-only', readwrite: 'read-write' });
    expect(text).toBe('local bnd_local /data/app.db read-write');
  });

  test('announces once per binding and again when its connection changes', () => {
    const bindings = listDbBindings([binding({ id: 'bnd_orders', alias: 'orders', host: 'db.a' })]);
    const input = { bindings, primaryId: null, selectedId: null, announcedKey: null };
    const key = dbBindingPromptFor(input)?.key ?? '';
    expect(key).toContain('bnd_orders|ro|mysql|db.a|3306|orders');
    expect(dbBindingPromptFor({ ...input, announcedKey: key })).toBeNull();
    expect(dbBindingPromptFor({ ...input, bindings: [] })).toBeNull();
    const moved = listDbBindings([binding({ id: 'bnd_orders', alias: 'orders', host: 'db.b' })]);
    expect(dbBindingPromptFor({ ...input, bindings: moved, announcedKey: key })?.key).not.toBe(key);
  });

  test('uses the localized template and mode labels', () => {
    const bindings = listDbBindings([binding({ id: 'bnd_orders', alias: 'orders', host: 'db.a' })]);
    const note = dbBindingPromptFor({
      bindings,
      primaryId: null,
      selectedId: null,
      announcedKey: null,
      template: 'Session DB: {name} ({entry}) at {target} [{mode}]',
      modeLabel: { readonly: 'read-only', readwrite: 'read-write' },
    });
    expect(note?.text).toBe('Session DB: orders (bnd_orders) at db.a:3306/orders [read-only]');
    expect(bindingSignatureOf(bindings[0]!)).toBe('bnd_orders|ro|mysql|db.a|3306|orders|u||');
  });
});

test('parseDbConnectionUrl accepts SQL Server, SQLite and PostgreSQL certificate fields', () => {
  expect(parseDbConnectionUrl('jdbc:sqlserver://db.internal:1433/orders')).toMatchObject({ engine: 'sqlserver', host: 'db.internal', port: '1433', database: 'orders' });
  expect(parseDbConnectionUrl('sqlite:///data/orders.db')).toMatchObject({ engine: 'sqlite', database: '/data/orders.db' });
  expect(parseDbConnectionUrl('postgresql://u:p@db.internal:5432/orders?sslmode=verify-full&sslrootcert=%2Fcerts%2Fca.pem&sslcert=%2Fcerts%2Fclient.crt&sslkey=%2Fcerts%2Fclient.key')).toMatchObject({
    engine: 'postgresql',
    sslMode: 'verify-full',
    sslRootCert: '/certs/ca.pem',
    sslCert: '/certs/client.crt',
    sslKey: '/certs/client.key',
  });
});
