import { randomBytes } from 'node:crypto';
import { chmod, lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import {
  deleteBinding,
  deleteSharedEnable,
  deleteSharedRecord,
  listBindings,
  listSharedEnables,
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
import { isBoolean, isPlainObject, isString } from '../shared/guards.js';
import { isNumber } from '../shared/object-guards.js';
import { parseJsonFileText, stripByteOrderMark, type JsonObject, type JsonValue } from '../shared/json-values.js';
import { errorCodeOf } from './db-error.js';
import { newSecretRef, type DbSecretStore } from './secrets.js';
import { SHARED_BINDING_DIR_NAME } from './shared-bindings.js';
import {
  DBHUB_DEFAULT_VERSION,
  DB_ENGINES,
  DB_SSL_MODES,
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  MAX_QUERY_TIMEOUT_SECONDS,
  type DbBindingRecord,
  type DbEngine,
  type DbSecretRefs,
  type DbSharedRecord,
  type DbSshAuthKind,
  type DbSshConfig,
  type DbSslMode,
} from './types.js';

export interface MigrationResult {
  migratedBindings: number;
  migratedShared: number;
  migratedSharedEnables: number;
  skipped: string[];
  errors: string[];
}

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LEGACY_TOML_RE = /^dbhub-([a-z0-9][a-z0-9-]{0,39})\.toml$/;
const LEGACY_SHARED_TOML_RE = /^([a-z0-9][a-z0-9-]{0,39})\.(readonly|readwrite)\.toml$/;
const DBHUB_PACKAGE = '@bytebase/dbhub';
const MAX_HOST_LENGTH = 255;
const MAX_DATABASE_LENGTH = 255;
const MAX_USERNAME_LENGTH = 255;
const MAX_PROJECT_ID_LENGTH = 512;
const MAX_SCOPE_PROJECTS = 200;

const legacySharedSchema = z.object({
  version: z.literal(1),
  alias: z.string().regex(ALIAS_RE),
  engine: z.enum(DB_ENGINES),
  host: z.string().trim().min(1).max(MAX_HOST_LENGTH),
  port: z.string().trim().min(1).max(5),
  database: z.string().trim().min(1).max(MAX_DATABASE_LENGTH),
  username: z.string().trim().max(MAX_USERNAME_LENGTH),
  password: z.string().max(1024),
  sslMode: z.enum(DB_SSL_MODES),
  projectIds: z.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH)).max(MAX_SCOPE_PROJECTS).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const locks = new Map<string, Promise<void>>();

const withLock = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const prior = locks.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queued = prior.catch(() => undefined).then(() => gate);
  locks.set(key, queued);
  await prior.catch(() => undefined);
  try {
    return await run();
  } finally {
    release();
    if (locks.get(key) === queued) locks.delete(key);
  }
};

const isJsonObject = (value: JsonValue | undefined): value is JsonObject => isPlainObject(value);

interface LegacyEnvironment {
  readonlyValue?: string;
  shared: string;
}

const EMPTY_ENVIRONMENT: LegacyEnvironment = { shared: '' };

const isWithin = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const cleanupSecrets = async (store: DbSecretStore, refs: readonly string[]): Promise<void> => {
  for (const ref of refs) await store.delete(ref).catch(() => undefined);
};

const secretRefsOf = (secrets: DbSecretRefs): string[] => (
  [secrets.dsn, secrets.sshPassword, secrets.sshPassphrase].filter((ref): ref is string => typeof ref === 'string')
);

type TomlScalar = string | boolean | number;

interface TomlTable {
  path: string;
  values: Record<string, TomlScalar>;
}

const stripTomlComment = (line: string): string => {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#') return line.slice(0, index);
  }
  return line;
};

const parseTomlScalar = (raw: string): TomlScalar | null => {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed: JsonValue = parseJsonFileText(value);
      return isString(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (/^[+-]?\d+$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
  }
  return null;
};

const parseTomlTables = (text: string): TomlTable[] => {
  const tables: TomlTable[] = [];
  let current: TomlTable | null = null;
  for (const rawLine of stripByteOrderMark(text).split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === '') continue;
    const arrayHeader = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/.exec(line);
    if (arrayHeader?.[1]) {
      current = { path: arrayHeader[1], values: {} };
      tables.push(current);
      continue;
    }
    const tableHeader = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (tableHeader?.[1]) {
      current = { path: tableHeader[1], values: {} };
      tables.push(current);
      continue;
    }
    if (!current) continue;
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!assignment?.[1] || assignment[2] === undefined) continue;
    const value = parseTomlScalar(assignment[2]);
    if (value !== null) current.values[assignment[1]] = value;
  }
  return tables;
};

interface LegacyTomlData {
  dsn: string | null;
  ssh: Record<string, TomlScalar>;
  readonly: boolean | null;
  maxRows: number | null;
  queryTimeout: number | null;
}

const parseLegacyToml = (text: string): LegacyTomlData => {
  const tables = parseTomlTables(text);
  const sourceTables = tables.filter((table) => table.path === 'sources' || table.path.startsWith('sources.'));
  const source = sourceTables.find((table) => isString(table.values.dsn) && table.values.dsn.trim() !== '') ?? null;
  const toolTables = tables.filter((table) => table.path === 'tools' || table.path.startsWith('tools.'));
  const executeTool = toolTables.find((table) => table.values.name === 'execute_sql') ?? null;
  const toolReadonly = executeTool?.values.readonly;
  const readonly = isBoolean(toolReadonly) ? toolReadonly : null;
  const rawMaxRows = executeTool?.values.max_rows ?? source?.values.max_rows;
  const maxRows = isNumber(rawMaxRows) && Number.isInteger(rawMaxRows) && rawMaxRows >= 0 ? rawMaxRows : null;
  const rawTimeout = executeTool?.values.query_timeout ?? source?.values.query_timeout;
  const queryTimeout = isNumber(rawTimeout)
    && Number.isInteger(rawTimeout)
    && rawTimeout >= 1
    && rawTimeout <= MAX_QUERY_TIMEOUT_SECONDS
    ? rawTimeout
    : null;
  const ssh: Record<string, TomlScalar> = {};
  if (source) {
    for (const [key, value] of Object.entries(source.values)) {
      if (key.startsWith('ssh_')) ssh[key] = value;
    }
  }
  const sourceDsn = source?.values.dsn;
  return {
    dsn: isString(sourceDsn) ? sourceDsn : null,
    ssh,
    readonly,
    maxRows,
    queryTimeout,
  };
};

const stringValueOf = (value: TomlScalar | undefined): string => (
  isString(value) ? value.trim() : ''
);

interface LegacySshResult {
  config: DbSshConfig | null;
  password: string;
  passphrase: string;
  error: string | null;
}

const sshFromToml = (values: Record<string, TomlScalar>): LegacySshResult => {
  if (Object.keys(values).length === 0) {
    return { config: null, password: '', passphrase: '', error: null };
  }
  const host = stringValueOf(values.ssh_host);
  const user = stringValueOf(values.ssh_user);
  if (host === '' && user === '') {
    return { config: null, password: '', passphrase: '', error: null };
  }
  if (host === '' || user === '') {
    return { config: null, password: '', passphrase: '', error: 'SSH configuration is incomplete' };
  }
  let port = 22;
  if (values.ssh_port !== undefined) {
    const rawPort = values.ssh_port;
    let parsedPort = Number.NaN;
    if (isNumber(rawPort)) parsedPort = rawPort;
    else if (isString(rawPort) && /^\d{1,5}$/.test(rawPort.trim())) parsedPort = Number(rawPort.trim());
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return { config: null, password: '', passphrase: '', error: 'SSH port is invalid' };
    }
    port = parsedPort;
  }
  const agent = values.ssh_agent === true || stringValueOf(values.ssh_agent).toLowerCase() === 'true';
  const password = stringValueOf(values.ssh_password);
  const passphrase = stringValueOf(values.ssh_passphrase);
  const keyPath = stringValueOf(values.ssh_key);
  const proxyJump = stringValueOf(values.ssh_proxy_jump);
  const hostKeyFingerprint = stringValueOf(values.ssh_host_key_fingerprint);
  const auth: DbSshAuthKind = agent ? 'agent' : password !== '' ? 'password' : 'key';
  const config: DbSshConfig = { host, port, user, auth };
  if (keyPath !== '') config.keyPath = keyPath;
  if (proxyJump !== '') config.proxyJump = proxyJump;
  if (hostKeyFingerprint !== '') config.hostKeyFingerprint = hostKeyFingerprint;
  return {
    config,
    password,
    passphrase,
    error: null,
  };
};

interface ParsedDsn {
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  credential: string;
  sslMode: DbSslMode;
}

const DEFAULT_PORTS = {
  mysql: '3306',
  mariadb: '3306',
  postgresql: '5432',
  sqlserver: '1433',
  sqlite: '',
} satisfies Record<DbEngine, string>;

const engineForScheme = (scheme: string): DbEngine | null => {
  switch (scheme) {
    case 'mysql': return 'mysql';
    case 'mariadb': return 'mariadb';
    case 'postgres':
    case 'postgresql': return 'postgresql';
    case 'sqlserver':
    case 'mssql': return 'sqlserver';
    case 'sqlite': return 'sqlite';
    default: return null;
  }
};

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseSslMode = (raw: string): DbSslMode => {
  const normalized = raw.trim().toLowerCase();
  const match = DB_SSL_MODES.find((mode) => mode === normalized);
  return match ?? '';
};

const parseSqliteDsn = (rest: string): ParsedDsn | null => {
  let pathPart = rest;
  const query = pathPart.indexOf('?');
  if (query >= 0) pathPart = pathPart.slice(0, query);
  const hash = pathPart.indexOf('#');
  if (hash >= 0) pathPart = pathPart.slice(0, hash);
  if (pathPart.startsWith('///')) pathPart = pathPart.slice(2);
  else if (pathPart.startsWith('//')) pathPart = pathPart.slice(2);
  const database = safeDecode(pathPart).trim();
  if (database === '') return null;
  return { engine: 'sqlite', host: '', port: '', database, username: '', credential: '', sslMode: '' };
};

const parseSqlserverAttributes = (text: string): ParsedDsn | null => {
  const [base, ...restParts] = text.split(';');
  if (!base) return null;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
  } catch {
    return null;
  }
  const host = safeDecode(baseUrl.hostname);
  if (host === '') return null;
  const attributes = new Map<string, string>();
  for (const part of restParts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    attributes.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  const database = safeDecode(baseUrl.pathname.replace(/^\/+/, '').split('/')[0] ?? '')
    || attributes.get('databasename')
    || attributes.get('database')
    || '';
  if (database === '') return null;
  const username = safeDecode(baseUrl.username)
    || attributes.get('user')
    || attributes.get('username')
    || attributes.get('userid')
    || attributes.get('uid')
    || '';
  const credential = safeDecode(baseUrl.password)
    || attributes.get('password')
    || attributes.get('pwd')
    || '';
  return {
    engine: 'sqlserver',
    host,
    port: baseUrl.port || DEFAULT_PORTS.sqlserver,
    database,
    username,
    credential,
    sslMode: parseSslMode(attributes.get('sslmode') ?? ''),
  };
};

const parseDsn = (raw: string): ParsedDsn | null => {
  const text = raw.trim();
  if (text === '') return null;
  if (path.isAbsolute(text) && !text.includes('://') && /\.(db|sqlite|sqlite3)$/i.test(text)) {
    return { engine: 'sqlite', host: '', port: '', database: text, username: '', credential: '', sslMode: '' };
  }
  const withoutJdbc = /^jdbc:/i.test(text) ? text.slice('jdbc:'.length) : text;
  const colon = withoutJdbc.indexOf(':');
  if (colon < 1) return null;
  const scheme = withoutJdbc.slice(0, colon).toLowerCase();
  const engine = engineForScheme(scheme);
  if (engine === null) return null;
  if (engine === 'sqlite') return parseSqliteDsn(withoutJdbc.slice(colon + 1));
  if (engine === 'sqlserver' && withoutJdbc.includes(';')) return parseSqlserverAttributes(withoutJdbc);
  let url: URL;
  try {
    url = new URL(withoutJdbc);
  } catch {
    return null;
  }
  const host = safeDecode(url.hostname);
  if (host === '') return null;
  const encodedDatabase = url.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  const database = safeDecode(encodedDatabase) || safeDecode(url.searchParams.get('database') ?? '');
  if (database === '') return null;
  return {
    engine,
    host,
    port: url.port || DEFAULT_PORTS[engine],
    database,
    username: safeDecode(url.username),
    credential: safeDecode(url.password),
    sslMode: parseSslMode(url.searchParams.get('sslmode') ?? url.searchParams.get('sslMode') ?? ''),
  };
};

const commandPartsOf = (entry: JsonObject): string[] => {
  const command = entry.command;
  if (Array.isArray(command)) return command.filter(isString);
  if (isString(command)) return command.split(/\s+/).filter(Boolean);
  return [];
};

const configPathFromCommand = (parts: readonly string[]): string | null => {
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === undefined) continue;
    if (part === '--config') {
      const next = parts[index + 1];
      if (next !== undefined && next !== '' && !next.startsWith('-')) return next;
    }
    if (part.startsWith('--config=')) {
      const value = part.slice('--config='.length);
      if (value !== '') return value;
    }
  }
  return null;
};

const dbhubVersionFromCommand = (parts: readonly string[]): string => {
  for (const part of parts) {
    if (part === DBHUB_PACKAGE || part === `${DBHUB_PACKAGE}@latest`) return DBHUB_DEFAULT_VERSION;
    if (part.startsWith(`${DBHUB_PACKAGE}@`)) {
      const version = part.slice(`${DBHUB_PACKAGE}@`.length).trim();
      if (version === '' || version === 'latest') return DBHUB_DEFAULT_VERSION;
      return version.length <= 64 ? version : DBHUB_DEFAULT_VERSION;
    }
  }
  return DBHUB_DEFAULT_VERSION;
};

const environmentOf = (entry: JsonObject): LegacyEnvironment => {
  const raw = entry.environment;
  let readonlyValue: string | undefined;
  let shared = '';
  const consider = (key: string, value: string): void => {
    if (key === 'OPENCHAMBER_DB_READONLY') readonlyValue = value;
    if (key === 'OPENCHAMBER_DB_SHARED') shared = value;
  };
  if (isJsonObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (isString(value)) consider(key, value);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isJsonObject(item) && isString(item.key) && isString(item.value)) consider(item.key, item.value);
    }
  }
  const result: LegacyEnvironment = { shared };
  if (readonlyValue !== undefined) result.readonlyValue = readonlyValue;
  return result;
};

const entryDisabled = (entry: JsonObject): boolean => (
  entry.disabled === true || entry.enabled === false
);

interface SharedPointer {
  slug: string;
  readonly: boolean;
  configPath: string | null;
}

const detectSharedPointer = (
  entry: JsonObject,
  projectRoot: string,
  sharedDir: string,
): SharedPointer | null => {
  const environment = environmentOf(entry);
  const parts = commandPartsOf(entry);
  const rawConfig = configPathFromCommand(parts);
  const configPath = rawConfig === null ? null : path.resolve(projectRoot, rawConfig);
  const sharedRoot = path.resolve(sharedDir);
  const match = configPath === null ? null : LEGACY_SHARED_TOML_RE.exec(path.basename(configPath));
  const pathInsideShared = configPath !== null && match !== null && isWithin(sharedRoot, configPath);
  const envSlug = environment.shared.trim().toLowerCase();
  const slug = ALIAS_RE.test(envSlug) ? envSlug : pathInsideShared && match ? match[1] ?? '' : '';
  if (slug === '') return null;
  let readonly = true;
  if (pathInsideShared && match?.[2] === 'readwrite') readonly = false;
  const envReadonly = environment.readonlyValue;
  if (envReadonly !== undefined) readonly = envReadonly !== '0';
  return { slug, readonly, configPath };
};

interface LegacyEntry {
  name: string;
  alias: string;
  value: JsonObject;
}

const collectLegacyEntries = (config: JsonObject): Map<string, LegacyEntry> => {
  const result = new Map<string, LegacyEntry>();
  const mcp = config.mcp;
  if (!isJsonObject(mcp)) return result;
  const servers = mcp.servers;
  if (isJsonObject(servers)) {
    for (const [name, value] of Object.entries(servers)) {
      if (!name.startsWith('dbhub-') || !isJsonObject(value)) continue;
      const alias = name.slice('dbhub-'.length);
      if (!ALIAS_RE.test(alias)) continue;
      result.set(alias, { name, alias, value });
    }
  }
  for (const [name, value] of Object.entries(mcp)) {
    if (name === 'servers' || name === 'timeout' || !name.startsWith('dbhub-') || !isJsonObject(value)) continue;
    const alias = name.slice('dbhub-'.length);
    if (!ALIAS_RE.test(alias) || result.has(alias)) continue;
    result.set(alias, { name, alias, value });
  }
  return result;
};

const removeMcpEntry = (config: JsonObject, name: string): void => {
  const mcp = config.mcp;
  if (!isJsonObject(mcp)) return;
  const servers = mcp.servers;
  if (isJsonObject(servers) && Object.hasOwn(servers, name)) {
    delete servers[name];
    if (Object.keys(servers).length === 0) delete mcp.servers;
  }
  if (name !== 'servers' && name !== 'timeout' && Object.hasOwn(mcp, name)) {
    delete mcp[name];
  }
  if (Object.keys(mcp).length === 0) delete config.mcp;
};

const writeTextAtomic = async (target: string, content: string): Promise<boolean> => {
  const temp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600 });
    await chmod(temp, 0o600).catch(() => undefined);
    await rename(temp, target);
    return true;
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    return false;
  }
};

const cleanupLegacySharedTomls = async (
  sharedDir: string,
  slug: string,
  errors: string[],
): Promise<void> => {
  for (const mode of ['readonly', 'readwrite'] as const) {
    const target = path.join(sharedDir, `${slug}.${mode}.toml`);
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isFile()) {
        errors.push(`shared database "${slug}": legacy config cleanup failed`);
        continue;
      }
      await rm(target);
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') continue;
      errors.push(`shared database "${slug}": legacy config cleanup failed`);
    }
  }
};

interface SharedMigrationOutcome {
  migrated: number;
  failedSlugs: Set<string>;
  errors: string[];
}

const migrateSharedDefinitions = async (input: {
  env: NodeJS.ProcessEnv;
  secretStore: DbSecretStore;
}): Promise<SharedMigrationOutcome> => {
  const sharedDir = path.resolve(sharedDirectoryOf(input.env));
  const outcome: SharedMigrationOutcome = { migrated: 0, failedSlugs: new Set(), errors: [] };
  return await withLock(`shared-migration:${sharedDir}`, async () => {
    if (path.basename(sharedDir) !== SHARED_BINDING_DIR_NAME) {
      outcome.errors.push('The shared database directory is not valid');
      return outcome;
    }
    let names: string[];
    try {
      const info = await lstat(sharedDir);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        outcome.errors.push('The shared database directory is not a directory');
        return outcome;
      }
      names = await readdir(sharedDir);
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return outcome;
      outcome.errors.push('Could not read the shared database directory');
      return outcome;
    }
    for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
      const slug = name.slice(0, -'.json'.length);
      if (!ALIAS_RE.test(slug)) continue;
      const filePath = path.join(sharedDir, name);
      let text: string;
      try {
        const info = await lstat(filePath);
        if (info.isSymbolicLink() || !info.isFile()) {
          outcome.errors.push(`shared database "${slug}": the definition file is not a regular file`);
          outcome.failedSlugs.add(slug);
          continue;
        }
        text = await readFile(filePath, 'utf8');
      } catch {
        outcome.errors.push(`shared database "${slug}": the definition file is unreadable`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      let raw: JsonValue;
      try {
        raw = parseJsonFileText(text);
      } catch {
        outcome.errors.push(`shared database "${slug}": invalid JSON`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      if (!isJsonObject(raw)) {
        outcome.errors.push(`shared database "${slug}": invalid JSON`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      if (raw.version === 2) {
        await cleanupLegacySharedTomls(sharedDir, slug, outcome.errors);
        continue;
      }
      if (raw.version !== 1) {
        outcome.errors.push(`shared database "${slug}": unsupported version`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      const legacy = legacySharedSchema.safeParse(raw);
      if (!legacy.success) {
        outcome.errors.push(`shared database "${slug}": invalid definition`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      if (legacy.data.alias !== slug) {
        outcome.errors.push(`shared database "${slug}": the definition name does not match its file name`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      const credential = legacy.data.password;
      const createdRefs: string[] = [];
      const secrets: DbSecretRefs = {};
      try {
        if (credential !== '') {
          const ref = newSecretRef();
          await input.secretStore.set(ref, credential);
          createdRefs.push(ref);
          secrets.dsn = ref;
        }
      } catch {
        await cleanupSecrets(input.secretStore, createdRefs);
        outcome.errors.push(`shared database "${slug}": could not store the credential`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      const now = new Date().toISOString();
      const projectIds = legacy.data.projectIds
        ? Array.from(new Set(legacy.data.projectIds.map((id) => id.trim()).filter((id) => id !== '')))
        : [];
      const record: DbSharedRecord = {
        version: 2,
        alias: slug,
        engine: legacy.data.engine,
        host: legacy.data.host.trim(),
        port: legacy.data.port.trim(),
        database: legacy.data.database.trim(),
        username: legacy.data.username.trim(),
        sslMode: legacy.data.sslMode,
        readonly: true,
        maxRows: null,
        queryTimeout: DEFAULT_QUERY_TIMEOUT_SECONDS,
        ssh: null,
        secrets,
        createdAt: legacy.data.createdAt,
        updatedAt: now,
      };
      if (projectIds.length > 0) record.projectIds = projectIds;
      const written = await writeSharedRecord(record, input.env);
      if (!written.ok) {
        await cleanupSecrets(input.secretStore, createdRefs);
        outcome.errors.push(`shared database "${slug}": could not save the migrated definition`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      const reread = await readSharedRecord(slug, input.env);
      const secretOk = secrets.dsn
        ? await input.secretStore.get(secrets.dsn).catch(() => null) === credential
        : true;
      if (!reread || reread.version !== 2 || reread.secrets.dsn !== record.secrets.dsn || !secretOk) {
        await deleteSharedRecord(slug, input.env).catch(() => undefined);
        const restored = await writeTextAtomic(filePath, text);
        if (!restored) outcome.errors.push(`shared database "${slug}": legacy definition could not be restored`);
        await cleanupSecrets(input.secretStore, createdRefs);
        outcome.errors.push(`shared database "${slug}": could not verify the migrated definition`);
        outcome.failedSlugs.add(slug);
        continue;
      }
      await cleanupLegacySharedTomls(sharedDir, slug, outcome.errors);
      outcome.migrated += 1;
    }
    return outcome;
  });
};

interface ProjectLayout {
  root: string;
  opencodeDir: string | null;
  dbhubDir: string | null;
}

const resolveProjectLayout = async (
  directory: string,
): Promise<{ ok: true; layout: ProjectLayout } | { ok: false; error: string }> => {
  if (!isString(directory) || !path.isAbsolute(directory)) {
    return { ok: false, error: 'The project directory is not valid' };
  }
  let root: string;
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { ok: false, error: 'The project directory is not valid' };
    }
    root = await realpath(directory);
  } catch {
    return { ok: false, error: 'The project directory is unavailable' };
  }
  const opencodePath = path.join(root, '.opencode');
  let opencodeDir: string | null = null;
  try {
    const info = await lstat(opencodePath);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { ok: false, error: '.opencode is not a directory' };
    }
    opencodeDir = opencodePath;
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') return { ok: false, error: '.opencode is unavailable' };
  }
  let dbhubDir: string | null = null;
  if (opencodeDir !== null) {
    const dbhubPath = path.join(opencodeDir, 'dbhub');
    try {
      const info = await lstat(dbhubPath);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        return { ok: false, error: '.opencode/dbhub is not a directory' };
      }
      dbhubDir = dbhubPath;
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') return { ok: false, error: '.opencode/dbhub is unavailable' };
    }
  }
  return { ok: true, layout: { root, opencodeDir, dbhubDir } };
};

const readLegacyPrimaryAlias = async (dbhubDir: string | null): Promise<string | null> => {
  if (dbhubDir === null) return null;
  try {
    const target = path.join(dbhubDir, 'primary.json');
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    const raw: JsonValue = parseJsonFileText(await readFile(target, 'utf8'));
    if (!isJsonObject(raw) || !isString(raw.alias)) return null;
    const alias = raw.alias.trim().toLowerCase();
    return ALIAS_RE.test(alias) ? alias : null;
  } catch {
    return null;
  }
};

const writeProjectConfig = async (
  layout: ProjectLayout,
  data: JsonObject,
): Promise<boolean> => {
  if (layout.opencodeDir === null) return false;
  const target = path.join(layout.opencodeDir, 'opencode.json');
  let mode = 0o644;
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    mode = info.mode & 0o777;
  } catch {
    return false;
  }
  const temp = path.join(layout.opencodeDir, `opencode.json.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode });
    await chmod(temp, mode).catch(() => undefined);
    await rename(temp, target);
    return true;
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    return false;
  }
};

interface PendingTomlCleanup {
  alias: string;
  path: string;
  requiresConfigWrite: boolean;
}

const removeLegacyToml = async (dbhubDir: string, target: string): Promise<boolean> => {
  if (!isWithin(dbhubDir, target)) return false;
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    await rm(target);
    return true;
  } catch (error) {
    return errorCodeOf(error) === 'ENOENT';
  }
};

const migrateProjectConfig = async (input: {
  directory: string;
  layout: ProjectLayout;
  env: NodeJS.ProcessEnv;
  secretStore: DbSecretStore;
  failedSharedSlugs: ReadonlySet<string>;
  result: MigrationResult;
}): Promise<void> => {
  const { layout, env, secretStore, result } = input;
  let configPath: string | null = null;
  let configData: JsonObject | null = null;
  if (layout.opencodeDir !== null) {
    const candidate = path.join(layout.opencodeDir, 'opencode.json');
    let exists = true;
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink() || !info.isFile()) {
        result.errors.push('opencode.json is not a regular file');
        return;
      }
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') exists = false;
      else {
        result.errors.push('opencode.json is unavailable');
        return;
      }
    }
    if (exists) {
      let text: string;
      try {
        text = await readFile(candidate, 'utf8');
      } catch {
        result.errors.push('opencode.json is unreadable');
        return;
      }
      let raw: JsonValue;
      try {
        raw = parseJsonFileText(text);
      } catch {
        result.errors.push('opencode.json contains invalid JSON');
        return;
      }
      if (!isJsonObject(raw)) {
        result.errors.push('opencode.json is not a JSON object');
        return;
      }
      configPath = candidate;
      configData = raw;
    }
  }

  const entries = configData ? collectLegacyEntries(configData) : new Map<string, LegacyEntry>();
  const localTomlByAlias = new Map<string, string>();
  if (layout.dbhubDir !== null) {
    let names: string[] = [];
    try {
      names = await readdir(layout.dbhubDir);
    } catch {
      result.errors.push('.opencode/dbhub is unreadable');
    }
    for (const name of names) {
      const match = LEGACY_TOML_RE.exec(name);
      if (!match?.[1]) continue;
      localTomlByAlias.set(match[1], path.join(layout.dbhubDir, name));
    }
  }
  const aliases = Array.from(new Set([...entries.keys(), ...localTomlByAlias.keys()])).sort();
  const legacyPrimaryAlias = await readLegacyPrimaryAlias(layout.dbhubDir);
  const sharedDir = path.resolve(sharedDirectoryOf(env));

  const mappedAliasToId = new Map<string, string>();
  const pendingConfigRemovals = new Set<string>();
  const pendingTomlCleanups: PendingTomlCleanup[] = [];

  const existingBindingByAlias = async (alias: string): Promise<DbBindingRecord | null> => {
    const listed = await listBindings(input.directory);
    return listed.bindings.find((binding) => binding.alias === alias) ?? null;
  };

  const queueExistingCleanup = async (
    alias: string,
    entry: LegacyEntry | undefined,
    tomlPath: string | null,
  ): Promise<void> => {
    if (entry) pendingConfigRemovals.add(alias);
    if (tomlPath !== null && layout.dbhubDir !== null && isWithin(layout.dbhubDir, tomlPath)) {
      pendingTomlCleanups.push({ alias, path: tomlPath, requiresConfigWrite: entry !== undefined });
    }
  };

  for (const alias of aliases) {
    const entry = entries.get(alias);
    if (entry) {
      const pointer = detectSharedPointer(entry.value, layout.root, sharedDir);
      if (pointer) {
        if (input.failedSharedSlugs.has(pointer.slug)) {
          result.errors.push(`binding "${alias}": shared database "${pointer.slug}" could not be migrated`);
          continue;
        }
        const enables = await listSharedEnables(input.directory);
        const existing = enables.enables.find((enabled) => enabled.sharedSlug === pointer.slug) ?? null;
        if (existing) {
          mappedAliasToId.set(alias, existing.id);
          await queueExistingCleanup(alias, entry, null);
          result.skipped.push(`binding "${alias}" already references shared database "${pointer.slug}"`);
          continue;
        }
        const now = new Date().toISOString();
        const record = {
          version: 2 as const,
          id: newBindingId(),
          sharedSlug: pointer.slug,
          readonly: pointer.readonly,
          dbhubVersion: dbhubVersionFromCommand(commandPartsOf(entry.value)),
          disabled: entryDisabled(entry.value),
          createdAt: now,
          updatedAt: now,
        };
        const written = await writeSharedEnable(input.directory, record);
        if (!written.ok) {
          result.errors.push(`binding "${alias}": could not save the shared database reference (${written.error})`);
          continue;
        }
        const verified = (await listSharedEnables(input.directory)).enables
          .some((enabled) => enabled.id === record.id && enabled.sharedSlug === pointer.slug && enabled.readonly === record.readonly);
        if (!verified) {
          await deleteSharedEnable(input.directory, record.id).catch(() => undefined);
          result.errors.push(`binding "${alias}": could not verify the shared database reference`);
          continue;
        }
        result.migratedSharedEnables += 1;
        mappedAliasToId.set(alias, record.id);
        pendingConfigRemovals.add(alias);
        continue;
      }
    }

    const existing = await existingBindingByAlias(alias);
    if (existing) {
      const refs = [...new Set(secretRefsOf(existing.secrets))];
      let usable = true;
      for (const ref of refs) {
        try {
          if (await secretStore.get(ref) === null) {
            usable = false;
            break;
          }
        } catch {
          usable = false;
          break;
        }
      }
      if (!usable) {
        result.errors.push(`binding "${alias}": the existing binding is missing its credential`);
        continue;
      }
      let tomlPath: string | null = localTomlByAlias.get(alias) ?? null;
      if (entry) {
        const rawConfig = configPathFromCommand(commandPartsOf(entry.value));
        if (rawConfig !== null) {
          const resolved = path.resolve(layout.root, rawConfig);
          if (layout.dbhubDir !== null && isWithin(layout.dbhubDir, resolved)) tomlPath = resolved;
        }
      }
      mappedAliasToId.set(alias, existing.id);
      await queueExistingCleanup(alias, entry, tomlPath);
      result.skipped.push(`binding "${alias}" already exists`);
      continue;
    }

    let tomlPath: string | null = null;
    if (entry) {
      const rawConfig = configPathFromCommand(commandPartsOf(entry.value));
      if (rawConfig !== null) {
        const resolved = path.resolve(layout.root, rawConfig);
        if (layout.dbhubDir === null || !isWithin(layout.dbhubDir, resolved) || path.basename(resolved) !== `dbhub-${alias}.toml`) {
          result.errors.push(`binding "${alias}": legacy config path is not supported`);
          continue;
        }
        tomlPath = resolved;
      } else {
        tomlPath = localTomlByAlias.get(alias) ?? (layout.dbhubDir !== null ? path.join(layout.dbhubDir, `dbhub-${alias}.toml`) : null);
      }
    } else {
      tomlPath = localTomlByAlias.get(alias) ?? null;
    }
    if (tomlPath === null || layout.dbhubDir === null || !isWithin(layout.dbhubDir, tomlPath)) {
      result.errors.push(`binding "${alias}": legacy config is missing`);
      continue;
    }

    let tomlText: string;
    try {
      const info = await lstat(tomlPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        result.errors.push(`binding "${alias}": legacy config is not a regular file`);
        continue;
      }
      tomlText = await readFile(tomlPath, 'utf8');
    } catch (error) {
      result.errors.push(`binding "${alias}": ${errorCodeOf(error) === 'ENOENT' ? 'legacy config is missing' : 'legacy config is unreadable'}`);
      continue;
    }
    const toml = parseLegacyToml(tomlText);
    if (toml.dsn === null) {
      result.errors.push(`binding "${alias}": legacy config has no DSN`);
      continue;
    }
    const parsed = parseDsn(toml.dsn);
    if (!parsed) {
      result.errors.push(`binding "${alias}": connection string is not supported`);
      continue;
    }
    const ssh = sshFromToml(toml.ssh);
    if (ssh.error !== null) {
      result.errors.push(`binding "${alias}": ${ssh.error}`);
      continue;
    }
    const environment = entry ? environmentOf(entry.value) : EMPTY_ENVIRONMENT;
    const envReadonlyRaw = environment.readonlyValue;
    const envReadonly = envReadonlyRaw === undefined ? null : envReadonlyRaw !== '0';
    const readonly = toml.readonly ?? envReadonly ?? true;
    const dbhubVersion = entry ? dbhubVersionFromCommand(commandPartsOf(entry.value)) : DBHUB_DEFAULT_VERSION;
    const now = new Date().toISOString();

    const createdRefs: string[] = [];
    const secrets: DbSecretRefs = {};
    try {
      if (parsed.credential !== '') {
        const ref = newSecretRef();
        await secretStore.set(ref, parsed.credential);
        createdRefs.push(ref);
        secrets.dsn = ref;
      }
      if (ssh.password !== '') {
        const ref = newSecretRef();
        await secretStore.set(ref, ssh.password);
        createdRefs.push(ref);
        secrets.sshPassword = ref;
      }
      if (ssh.passphrase !== '') {
        const ref = newSecretRef();
        await secretStore.set(ref, ssh.passphrase);
        createdRefs.push(ref);
        secrets.sshPassphrase = ref;
      }
    } catch {
      await cleanupSecrets(secretStore, createdRefs);
      result.errors.push(`binding "${alias}": could not store the credential`);
      continue;
    }

    let id = newBindingId();
    while ((await readBinding(input.directory, id)) !== null) id = newBindingId();
    const record: DbBindingRecord = {
      version: 2,
      id,
      alias,
      engine: parsed.engine,
      host: parsed.host,
      port: parsed.port,
      database: parsed.database,
      username: parsed.username,
      sslMode: parsed.sslMode,
      readonly,
      dbhubVersion,
      maxRows: toml.maxRows,
      queryTimeout: toml.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_SECONDS,
      ssh: ssh.config,
      secrets,
      createdAt: now,
      updatedAt: now,
    };
    const written = await writeBinding(input.directory, record);
    if (!written.ok) {
      await cleanupSecrets(secretStore, createdRefs);
      result.errors.push(`binding "${alias}": could not save the migrated binding (${written.error})`);
      continue;
    }
    const reread = await readBinding(input.directory, id);
    let verified = reread !== null
      && reread.id === record.id
      && reread.alias === alias
      && reread.secrets.dsn === record.secrets.dsn
      && reread.secrets.sshPassword === record.secrets.sshPassword
      && reread.secrets.sshPassphrase === record.secrets.sshPassphrase;
    if (verified && secrets.dsn !== undefined) {
      verified = await secretStore.get(secrets.dsn).catch(() => null) === parsed.credential;
    }
    if (verified && secrets.sshPassword !== undefined) {
      verified = await secretStore.get(secrets.sshPassword).catch(() => null) === ssh.password;
    }
    if (verified && secrets.sshPassphrase !== undefined) {
      verified = await secretStore.get(secrets.sshPassphrase).catch(() => null) === ssh.passphrase;
    }
    if (!verified) {
      await deleteBinding(input.directory, id).catch(() => undefined);
      await cleanupSecrets(secretStore, createdRefs);
      result.errors.push(`binding "${alias}": could not verify the migrated binding`);
      continue;
    }
    result.migratedBindings += 1;
    mappedAliasToId.set(alias, id);
    if (entry) pendingConfigRemovals.add(alias);
    pendingTomlCleanups.push({ alias, path: tomlPath, requiresConfigWrite: entry !== undefined });
  }

  let configWriteOk = true;
  if (pendingConfigRemovals.size > 0) {
    if (configData === null || configPath === null) {
      configWriteOk = false;
      result.errors.push('opencode.json could not remove migrated entries');
    } else {
      for (const alias of pendingConfigRemovals) removeMcpEntry(configData, `dbhub-${alias}`);
      configWriteOk = await writeProjectConfig(layout, configData);
      if (!configWriteOk) result.errors.push('opencode.json could not remove migrated entries');
    }
  }
  for (const cleanup of pendingTomlCleanups) {
    if (cleanup.requiresConfigWrite && !configWriteOk) continue;
    if (layout.dbhubDir === null || !(await removeLegacyToml(layout.dbhubDir, cleanup.path))) {
      result.errors.push(`binding "${cleanup.alias}": legacy config cleanup failed`);
    }
  }

  if (legacyPrimaryAlias !== null) {
    const mappedId = mappedAliasToId.get(legacyPrimaryAlias);
    if (mappedId !== undefined && await readPrimaryId(input.directory) === null) {
      const writtenPrimary = await writePrimaryId(input.directory, mappedId);
      if (!writtenPrimary.ok) result.errors.push('primary binding could not be saved');
    }
  }
};

export const migrateProject = async (input: {
  directory: string;
  secretStore: DbSecretStore;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<MigrationResult> => {
  const env = input.dataDir
    ? { ...(input.env ?? process.env), OPENCHAMBER_DATA_DIR: input.dataDir }
    : (input.env ?? process.env);
  const result: MigrationResult = {
    migratedBindings: 0,
    migratedShared: 0,
    migratedSharedEnables: 0,
    skipped: [],
    errors: [],
  };
  return await withLock(`migration:project:${path.resolve(input.directory)}`, async () => {
    const shared = await migrateSharedDefinitions({ env, secretStore: input.secretStore });
    result.migratedShared += shared.migrated;
    result.errors.push(...shared.errors);

    const layoutResult = await resolveProjectLayout(input.directory);
    if (!layoutResult.ok) {
      result.errors.push(layoutResult.error);
      return result;
    }
    await migrateProjectConfig({
      directory: input.directory,
      layout: layoutResult.layout,
      env,
      secretStore: input.secretStore,
      failedSharedSlugs: shared.failedSlugs,
      result,
    });
    return result;
  });
};
