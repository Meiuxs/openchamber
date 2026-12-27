/**
 * Database binding helpers for the dbhub gateway (v2 HTTP API).
 *
 * A project binding lives in server-side storage and is addressed by an
 * immutable binding id — the model-facing source handle. Secrets never reach
 * the browser; the API only reports `hasPassword`-style booleans, so forms
 * accept a write-only password that stays unchanged when left blank.
 */
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

export const DB_ENGINES = ['mysql', 'postgresql', 'mariadb', 'sqlserver', 'sqlite', 'oracle', 'clickhouse'] as const;
export type DbEngine = (typeof DB_ENGINES)[number];

export interface DbToolsConfig {
  explainSql?: boolean;
  healthCheck?: boolean;
}

/** libpq-style sslmode values; anything else is dropped instead of guessed at. */
export const DB_SSL_MODES = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
export type DbSslMode = (typeof DB_SSL_MODES)[number];

/** Mirrors the backend's supportedSslModesFor so forms never offer a rejected mode. */
export const dbSslModesForEngine = (engine: DbEngine): readonly DbSslMode[] => {
  if (engine === 'sqlite') return [''];
  if (engine === 'sqlserver' || engine === 'oracle' || engine === 'clickhouse') {
    return ['', 'disable', 'require', 'verify-full'];
  }
  return ['', 'disable', 'require', 'verify-ca', 'verify-full'];
};

export type DbSshAuthKind = 'key' | 'password' | 'agent';

export interface DbSshConfig {
  host: string;
  port: number;
  user: string;
  auth: DbSshAuthKind;
  keyPath?: string;
  proxyJump?: string;
  hostKeyFingerprint?: string;
  /** Write-only secret fields used by the edit form; never returned by the server. */
  password?: string;
  passphrase?: string;
}

export type DbBindingStatus =
  | 'ready'
  | 'missingSecret'
  | 'definitionMissing'
  | 'outOfScope'
  | 'disabled'
  | 'unsupportedRuntime';

/** Project binding metadata as returned by `GET /api/db/v2/state`. */
export interface DbBindingView {
  id: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
  hasPassword: boolean;
  hasSshPassword: boolean;
  hasSshPassphrase: boolean;
  sharedSlug: string | null;
  disabled: boolean;
  status: DbBindingStatus;
  createdAt: string;
  updatedAt: string;
}

/** Shared definition metadata as returned by the shared-library routes. */
export interface DbSharedView {
  slug: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
  hasPassword: boolean;
  hasSshPassword: boolean;
  hasSshPassphrase: boolean;
  projectIds?: string[];
  status?: 'ready' | 'missingSecret';
  createdAt: string;
  updatedAt: string;
}

export interface DbConnectionFields {
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
}

export interface DbBindingSpec extends DbConnectionFields {
  id: string | null;
  alias: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
  hasPassword: boolean;
  hasSshPassword: boolean;
  hasSshPassphrase: boolean;
  /** True when the binding reuses a shared definition. */
  shared?: boolean;
}

/** Payload accepted by `POST /api/db/v2/bindings` and `PUT /api/db/v2/bindings/:id`. */
export interface DbBindingInputPayload {
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password?: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
}

export interface SharedDbInput extends DbBindingInputPayload {
  projectIds?: string[];
}

export const DEFAULT_DBHUB_VERSION = '2.2.0';
export const DEFAULT_SSH_KEY_PATH = '~/.ssh/id_ed25519';

/**
 * Turn the SSH form state into the payload the server accepts. Blank optional
 * strings and blank secrets are omitted so existing stored secrets stay put; an
 * empty key path with key auth falls back to the default key path.
 */
export const sshInputOf = (ssh: DbSshConfig | null | undefined): DbSshConfig | null => {
  if (!ssh) return null;
  const auth = ssh.auth;
  const result: DbSshConfig = {
    host: ssh.host.trim(),
    port: Number.isInteger(ssh.port) && ssh.port > 0 ? ssh.port : 22,
    user: ssh.user.trim(),
    auth,
  };
  const keyPath = (ssh.keyPath ?? '').trim();
  if (auth === 'key') result.keyPath = keyPath || DEFAULT_SSH_KEY_PATH;
  else if (keyPath !== '') result.keyPath = keyPath;
  const proxyJump = (ssh.proxyJump ?? '').trim();
  if (proxyJump !== '') result.proxyJump = proxyJump;
  const fingerprint = (ssh.hostKeyFingerprint ?? '').trim();
  if (fingerprint !== '') result.hostKeyFingerprint = fingerprint;
  if (auth === 'password' && ssh.password) result.password = ssh.password;
  if (auth === 'key' && ssh.passphrase) result.passphrase = ssh.passphrase;
  return result;
};
export const DEFAULT_QUERY_TIMEOUT_SECONDS = 60;

export const DB_ENGINE_PORTS: Record<DbEngine, string> = {
  mysql: '3306',
  postgresql: '5432',
  mariadb: '3306',
  sqlserver: '1433',
  sqlite: '',
  oracle: '1521',
  clickhouse: '8123',
};

export const defaultDbPortFor = (engine: DbEngine, sslMode: DbSslMode = ''): string => {
  if (engine === 'clickhouse' && (sslMode === 'require' || sslMode === 'verify-full')) return '8443';
  return DB_ENGINE_PORTS[engine];
};

export const isDefaultDbPortFor = (engine: DbEngine, port: string, sslMode: DbSslMode = ''): boolean => {
  const value = port.trim();
  if (value === '') return true;
  return value === DB_ENGINE_PORTS[engine] || value === defaultDbPortFor(engine, sslMode);
};

const DB_ENGINE_BY_SCHEME: Record<string, DbEngine> = {
  'mysql:': 'mysql',
  'mariadb:': 'mariadb',
  'postgres:': 'postgresql',
  'postgresql:': 'postgresql',
  'sqlserver:': 'sqlserver',
  'mssql:': 'sqlserver',
  'oracle:': 'oracle',
  'clickhouse:': 'clickhouse',
};

const isSslMode = (value: unknown): value is DbSslMode =>
  typeof value === 'string' && (DB_SSL_MODES as readonly string[]).includes(value.toLowerCase());

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Parse a pasted connection URL (`mysql://user:password@host:3306/db`,
 * `mariadb://…`, `postgres://…`, `postgresql://…`) into form fields.
 * Returns null when the text is not a database URL we understand.
 */
export const parseDbConnectionUrl = (raw: string): DbConnectionFields | null => {
  const text = raw.trim().replace(/^jdbc:/i, '');
  if (!text || /\s/.test(text)) return null;
  if (/^sqlite:/i.test(text)) {
    let pathPart = text.slice('sqlite:'.length);
    const queryIndex = pathPart.indexOf('?');
    if (queryIndex !== -1) pathPart = pathPart.slice(0, queryIndex);
    if (pathPart.startsWith('//')) {
      pathPart = pathPart.slice(2);
      pathPart = pathPart.replace(/^\/([A-Za-z]:[\\/])/, '$1');
    }
    const database = safeDecode(pathPart).trim();
    if (!database) return null;
    return { engine: 'sqlite', host: '', port: '', database, username: '', password: '', sslMode: '' };
  }
  const colon = text.indexOf(':');
  if (colon < 1) return null;
  const engine = DB_ENGINE_BY_SCHEME[text.slice(0, colon + 1).toLowerCase()];
  if (!engine) return null;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }

  const host = safeDecode(url.hostname);
  if (!host) return null;
  const encodedDatabase = url.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  const database = safeDecode(encodedDatabase);
  const rawSsl = url.searchParams.get('sslmode') ?? url.searchParams.get('sslMode') ?? '';
  const sslMode = isSslMode(rawSsl) ? (rawSsl.toLowerCase() as DbSslMode) : '';
  const sslRootCert = url.searchParams.get('sslrootcert')?.trim() ?? '';
  const sslCert = url.searchParams.get('sslcert')?.trim() ?? '';
  const sslKey = url.searchParams.get('sslkey')?.trim() ?? '';

  const parsed: DbConnectionFields = {
    engine,
    host,
    port: url.port || defaultDbPortFor(engine, sslMode),
    database,
    username: safeDecode(url.username),
    password: safeDecode(url.password),
    sslMode,
  };
  if (sslRootCert) parsed.sslRootCert = sslRootCert;
  if (sslCert) parsed.sslCert = sslCert;
  if (sslKey) parsed.sslKey = sslKey;
  return parsed;
};

/** Build a display/round-trip DSN from connection fields (never sent to the server). */
export const buildDbDsn = (fields: DbConnectionFields): string => {
  if (fields.engine === 'sqlite') {
    return `sqlite:///${encodeURIComponent(fields.database.trim())}`;
  }
  const auth = fields.username
    ? `${encodeURIComponent(fields.username)}${fields.password ? `:${encodeURIComponent(fields.password)}` : ''}@`
    : '';
  const port = fields.port.trim() ? `:${fields.port.trim()}` : '';
  const params = new URLSearchParams();
  if (fields.sslMode) params.set('sslmode', fields.sslMode);
  if (fields.sslRootCert?.trim()) params.set('sslrootcert', fields.sslRootCert.trim());
  if (fields.sslCert?.trim()) params.set('sslcert', fields.sslCert.trim());
  if (fields.sslKey?.trim()) params.set('sslkey', fields.sslKey.trim());
  const query = params.toString();
  const scheme = fields.engine === 'postgresql' ? 'postgresql' : fields.engine;
  return `${scheme}://${auth}${fields.host.trim()}${port}/${encodeURIComponent(fields.database.trim())}${query ? `?${query}` : ''}`;
};

export const DBHUB_NAME_PREFIX = 'dbhub-';

/** Legacy marker still read by the MCP page to label an old shared pointer. */
export const SHARED_ENV = 'OPENCHAMBER_DB_SHARED';

export const isSharedBindingPointer = (server: McpServerWithScope): boolean => {
  const slug = (server.environment ?? {})[SHARED_ENV];
  return typeof slug === 'string' && slug.trim() !== '';
};

/** True when the alias matches what the server accepts for a new binding. */
export const isValidBindingAlias = (alias: string): boolean =>
  /^[a-z0-9][a-z0-9-]{0,39}$/.test(alias.trim().toLowerCase());

/** Fields the save button requires before the binding can be submitted. */
export const isBindingComplete = (spec: DbBindingSpec): boolean => {
  if (!isValidBindingAlias(spec.alias)) return false;
  if (spec.engine === 'sqlite') return spec.database.trim() !== '';
  return spec.host.trim() !== '' && spec.database.trim() !== '';
};

export const isUsableDbBinding = (binding: DbBindingView): boolean =>
  !binding.disabled
  && binding.status !== 'disabled'
  && binding.status !== 'missingSecret'
  && binding.status !== 'definitionMissing'
  && binding.status !== 'outOfScope'
  && binding.status !== 'unsupportedRuntime';

/**
 * dbhub reports a failed probe as one run-on line that repeats the cause at the
 * end, wrapped in stack frames. Pull the cause back out so the dialog can say
 * "Access denied…" or "connect ETIMEDOUT" instead of 2 KB of " at …" frames.
 */
export const summarizeDbhubError = (raw: string): string => {
  const flat = raw.replace(/\s+/g, ' ').trim();
  const withoutFrames = flat
    .replace(/ at (?:async )?[\w$.]+ ?\([^)]*\)/g, '')
    .replace(/ at (?:async )?\S+/g, '')
    .replace(/Fatal error:\s*/gi, '')
    .trim();
  const sqlMessage = withoutFrames.match(/sqlMessage:\s*"([^"]{1,300})"/i);
  if (sqlMessage?.[1]) return sqlMessage[1];
  const failed = withoutFrames.match(
    /Failed to connect[^:]*:\s*(?:Error:\s*)?(.{1,300}?)(?=\s+(?:Error:|Fatal)|\s*\{|$)/i,
  );
  if (failed?.[1]?.trim()) return failed[1].trim();
  const generic = withoutFrames.match(/(?:^|\s)(?:Error|error):\s*(.{1,300}?)(?:\s*\{|$)/);
  if (generic?.[1]?.trim()) return generic[1].trim();
  return withoutFrames.length > 300 ? `${withoutFrames.slice(0, 300)}…` : withoutFrames;
};

/**
 * Propose a binding alias from a database (or host) name, kept clear of the
 * aliases already bound in this project so pasting two URLs never collides.
 */
export const suggestBindingAlias = (source: string, taken: readonly string[]): string => {
  const base =
    source.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'db';
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
};

/** The form spec for editing an existing project binding. Password always starts blank. */
export const specOfBindingView = (binding: DbBindingView): DbBindingSpec => ({
  id: binding.id,
  alias: binding.alias,
  engine: binding.engine,
  host: binding.host,
  port: binding.port,
  database: binding.database,
  username: binding.username,
  password: '',
  sslMode: binding.sslMode,
  sslRootCert: binding.sslRootCert ?? '',
  sslCert: binding.sslCert ?? '',
  sslKey: binding.sslKey ?? '',
  readonly: binding.readonly,
  dbhubVersion: binding.dbhubVersion,
  maxRows: binding.maxRows,
  queryTimeout: binding.queryTimeout,
  ssh: binding.ssh ? { ...binding.ssh } : null,
  tools: { explainSql: binding.tools?.explainSql === true, healthCheck: binding.tools?.healthCheck === true },
  hasPassword: binding.hasPassword,
  hasSshPassword: binding.hasSshPassword,
  hasSshPassphrase: binding.hasSshPassphrase,
  shared: binding.sharedSlug !== null,
});

/** The form spec for editing a shared definition. Shared definitions are always read-only. */
export const specOfSharedView = (definition: DbSharedView): DbBindingSpec => ({
  id: null,
  alias: definition.alias,
  engine: definition.engine,
  host: definition.host,
  port: definition.port,
  database: definition.database,
  username: definition.username,
  password: '',
  sslMode: definition.sslMode,
  sslRootCert: definition.sslRootCert ?? '',
  sslCert: definition.sslCert ?? '',
  sslKey: definition.sslKey ?? '',
  readonly: true,
  dbhubVersion: DEFAULT_DBHUB_VERSION,
  maxRows: definition.maxRows,
  queryTimeout: definition.queryTimeout,
  ssh: definition.ssh ? { ...definition.ssh } : null,
  tools: { explainSql: definition.tools?.explainSql === true, healthCheck: definition.tools?.healthCheck === true },
  hasPassword: definition.hasPassword,
  hasSshPassword: definition.hasSshPassword,
  hasSshPassphrase: definition.hasSshPassphrase,
  shared: true,
});

const connectionFieldsOf = (spec: DbBindingSpec): DbBindingInputPayload => {
  const sqlite = spec.engine === 'sqlite';
  const payload: DbBindingInputPayload = {
    alias: spec.alias.trim().toLowerCase(),
    engine: spec.engine,
    host: sqlite ? '' : spec.host.trim(),
    port: sqlite ? '' : spec.port.trim(),
    database: spec.database.trim(),
    username: sqlite ? '' : spec.username.trim(),
    sslMode: sqlite ? '' : spec.sslMode,
    readonly: spec.readonly,
    dbhubVersion: spec.dbhubVersion.trim() || DEFAULT_DBHUB_VERSION,
    maxRows: spec.maxRows,
    queryTimeout: spec.queryTimeout,
    ssh: sqlite ? null : sshInputOf(spec.ssh),
    tools: { explainSql: spec.tools?.explainSql === true, healthCheck: spec.tools?.healthCheck === true },
  };
  if (!sqlite && spec.password) payload.password = spec.password;
  if (!sqlite && spec.sslRootCert?.trim()) payload.sslRootCert = spec.sslRootCert.trim();
  if (!sqlite && spec.sslCert?.trim()) payload.sslCert = spec.sslCert.trim();
  if (!sqlite && spec.sslKey?.trim()) payload.sslKey = spec.sslKey.trim();
  return payload;
};

/** Turn a form spec into the binding payload the v2 routes accept. */
export const bindingInputOf = (spec: DbBindingSpec): DbBindingInputPayload => connectionFieldsOf(spec);

/** Turn a form spec into a shared-definition payload. */
export const sharedInputOf = (spec: DbBindingSpec, projectIds?: string[]): SharedDbInput => ({
  ...connectionFieldsOf({ ...spec, readonly: true }),
  projectIds: [...(projectIds ?? [])],
});

export type DbBindingChoice = DbBindingView;

/** Bindings a session may use, in server order. Unusable entries stay on the cards only. */
export const listDbBindings = (bindings: readonly DbBindingView[]): DbBindingChoice[] =>
  (Array.isArray(bindings) ? bindings : []).filter(isUsableDbBinding);

/**
 * The binding a session should use: an explicit per-session pick wins, then the
 * project's primary, then the first usable binding. Stale ids are ignored.
 */
export const resolveEffectiveBinding = (
  bindings: readonly DbBindingChoice[],
  primaryId: string | null,
  selectedId: string | null,
): DbBindingChoice | null => {
  const byId = (id: string | null) => (id ? bindings.find((binding) => binding.id === id) ?? null : null);
  return byId(selectedId) ?? byId(primaryId) ?? bindings[0] ?? null;
};

const endpointOf = (binding: Pick<DbBindingView, 'engine' | 'host' | 'port' | 'database'>): string =>
  binding.engine === 'sqlite'
    ? binding.database
    : `${binding.host}:${binding.port}/${binding.database}`;

/** Default wording for {@link buildDbBindingPrompt}; callers pass the localized template. */
const DB_BINDING_PROMPT_TEMPLATE =
  'Database for this session: {name} (source {entry}, {target}, {mode}). Unless another source is named, use source {entry}; call dbhub_list_sources to list sources, dbhub_execute_sql to run SQL and dbhub_search_objects to search objects.';

/**
 * Tells the session which database it is meant to use and which gateway tools
 * address it. `{entry}` is the binding id (the source handle); the alias is in
 * `{name}`.
 */
export const buildDbBindingPrompt = (
  choice: DbBindingChoice,
  template: string = DB_BINDING_PROMPT_TEMPLATE,
  modeLabel?: { readonly: string; readwrite: string },
): string => {
  const name = choice.alias.trim() || choice.id;
  const target = endpointOf(choice);
  const mode = choice.readonly
    ? (modeLabel?.readonly ?? '只读')
    : (modeLabel?.readwrite ?? '读写');
  return template
    .replaceAll('{name}', name)
    .replaceAll('{entry}', choice.id)
    .replaceAll('{target}', target)
    .replaceAll('{mode}', mode);
};

/**
 * What counts as "already announced": the source handle, its mode and the
 * connection fields that would change what the prompt claims.
 */
export const bindingSignatureOf = (choice: DbBindingChoice): string => [
  choice.id,
  choice.readonly ? 'ro' : 'rw',
  choice.engine,
  choice.host.trim(),
  choice.port.trim(),
  choice.database.trim(),
  choice.username.trim(),
  choice.sslMode,
  choice.sharedSlug ?? '',
].join('|');

/**
 * The prompt to inject before a send, or null when this session already saw the
 * same binding announced (so a long conversation does not repeat it).
 */
export const dbBindingPromptFor = (input: {
  bindings: readonly DbBindingChoice[];
  primaryId: string | null;
  selectedId: string | null;
  announcedKey: string | null;
  template?: string;
  modeLabel?: { readonly: string; readwrite: string };
}): { key: string; text: string } | null => {
  const choice = resolveEffectiveBinding(input.bindings, input.primaryId, input.selectedId);
  if (!choice) return null;
  const key = bindingSignatureOf(choice);
  if (key === input.announcedKey) return null;
  return {
    key,
    text: buildDbBindingPrompt(choice, input.template, input.modeLabel),
  };
};
