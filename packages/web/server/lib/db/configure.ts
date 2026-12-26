import { lstat, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { isString } from '../shared/guards.js';
import type { JsonObject } from '../shared/json-values.js';
import { readBinding } from './bindings.js';
import { probeBinding } from './probe.js';
import { assessDbhubVersion, normalizeDbhubVersion } from './runtime.js';
import { scrubText } from './scrub.js';
import { dbhubDataDirOf } from './session-selection.js';
import { dbSecretStore, listProjectState, saveProjectBinding } from './service.js';
import {
  DB_ENGINES,
  DB_SSH_AUTH_KINDS,
  DB_SSL_MODES,
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  MAX_QUERY_TIMEOUT_SECONDS,
  type DbBindingInput,
  type DbBindingRecord,
  type DbBindingView,
  type DbEngine,
  type DbProbeResult,
  type DbSshConfig,
  type DbSslMode,
  type ResolvedDbBinding,
} from './types.js';

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_CONNECTION_TEXT_BYTES = 8192;
const MAX_SCAN_FILES = 240;
const MAX_SCAN_ENTRIES = 2000;
const MAX_SCAN_DEPTH = 5;
const MAX_SCAN_FILE_BYTES = 256 * 1024;
const MAX_SCAN_CANDIDATES = 50;
const MAX_SCAN_LINE_LENGTH = 8192;
const APPROVAL_TTL_MS = 2 * 60 * 1000;

const FORBIDDEN_SECRET_KEYS = [
  'sshPassword',
  'sshPassphrase',
  'ssh_passphrase',
  'sshKeyPassphrase',
  'ssh_password',
  'passphrase',
] as const;

const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'target',
  '__pycache__',
]);

const RUNTIME_MISSING_PATTERN = /could not (?:start|locate) npx|spawn npx|\bnpx\b|\bnpm\b|ENOENT|EACCES|not found|not installed|install(?:ed|ing)?\s+(?:node|dbhub)|dbhub runtime/i;
const AUTH_FAILURE_PATTERN = /access denied|authentication failed|auth failed|login failed|password authentication failed|invalid password|incorrect password|not authorized/i;
const SSH_FAILURE_PATTERN = /ssh|tunnel|private key|passphrase|proxyjump|proxy jump|host key|handshake/i;
const ABSOLUTE_PATH_PATTERN = /(?<![\w:/])(?:[A-Za-z]:[\\/]|\/(?:home|Users|tmp|var|opt|etc|usr|mnt|private)\/)[^\s'",;)]*/gi;
const CONNECTION_URL_PATTERN = /jdbc:sqlserver:[^\s'"`]+|(?:jdbc:)?(?:mysql|mariadb|postgres(?:ql)?|pgsql|sqlserver|mssql|sqlite):\/\/[^\s'"`]+/gi;
const PLACEHOLDER_VALUE_PATTERN = /^\$\{[^}]*\}$|^\$\([^)]*\)$|^\{\{[^}]*\}\}$/;
const PASSWORD_KEY_PATTERN = /password|passwd|passphrase|(?:^|[._-])(?:pwd|pass)(?:$|[._-])/i;

export interface ParsedConnectionFields {
  engine?: DbEngine;
  host?: string;
  port?: string;
  database?: string;
  username?: string;
  password?: string;
  sslMode?: DbSslMode;
}

export type ParseConnectionResult =
  | { ok: true; fields: ParsedConnectionFields }
  | { ok: false; error: string };

export interface ScanCandidate {
  file: string;
  engine?: DbEngine;
  host?: string;
  port?: string;
  database?: string;
  username?: string;
  hasPassword: boolean;
}

export interface ConfigureOutcome {
  ok: boolean;
  code?: string;
  message?: string;
  data?: JsonObject;
}

export interface ConfigureDeps {
  probe?: (binding: ResolvedDbBinding) => Promise<DbProbeResult>;
  save?: (input: Parameters<typeof saveProjectBinding>[0]) => Promise<Awaited<ReturnType<typeof saveProjectBinding>>>;
  scan?: (directory: string) => Promise<ScanCandidate[]>;
}

export type ConfigureRunResult =
  | { status: 'done'; outcome: ConfigureOutcome }
  | {
    status: 'approval';
    kind: 'scan' | 'overwrite';
    args: JsonObject;
    bindingId?: string | undefined;
    resources: string[];
  };

export interface ConfigureContext {
  directory: string;
  env?: NodeJS.ProcessEnv | undefined;
  approvalGranted?: 'scan' | 'overwrite' | undefined;
  expectedBindingId?: string | undefined;
  deps?: ConfigureDeps | undefined;
}

const portSchema = z.union([z.string(), z.number().int()]).transform((value) => String(value).trim());

const configureArgsSchema = z.object({
  source: z.string().optional(),
  alias: z.string().optional(),
  engine: z.enum(DB_ENGINES).optional(),
  host: z.string().optional(),
  port: portSchema.optional(),
  database: z.string().optional(),
  user: z.string().optional(),
  password: z.string().optional(),
  dsn: z.string().optional(),
  sslMode: z.string().transform((value) => value.trim().toLowerCase()).pipe(z.enum(DB_SSL_MODES)).optional(),
  readonly: z.boolean().optional(),
  maxRows: z.union([z.number().int().min(0), z.null()]).optional(),
  queryTimeout: z.number().int().min(1).max(MAX_QUERY_TIMEOUT_SECONDS).optional(),
  sshHost: z.string().optional(),
  sshPort: portSchema.optional(),
  sshUser: z.string().optional(),
  sshAuthKind: z.enum(DB_SSH_AUTH_KINDS).optional(),
  sshKeyPath: z.string().optional(),
  sshProxyJump: z.string().optional(),
  sshOff: z.boolean().optional(),
  renameFrom: z.string().optional(),
  overwrite: z.boolean().optional(),
  scan: z.boolean().optional(),
});

type ConfigureArgs = z.infer<typeof configureArgsSchema>;

interface SshPlanSuccess {
  ok: true;
  ssh: DbSshConfig | null;
  changed: boolean;
  missing: string[];
}

interface SshPlanFailure {
  ok: false;
  code: string;
  message: string;
}

type SshPlan = SshPlanSuccess | SshPlanFailure;

interface PrintRoots {
  roots: string[];
}

const errorOutcome = (code: string, message: string): ConfigureOutcome => ({ ok: false, code, message });

const probeBindingForConfigure = (binding: ResolvedDbBinding): Promise<DbProbeResult> => probeBinding({ binding });

const done = (outcome: ConfigureOutcome): ConfigureRunResult => ({ status: 'done', outcome });

const textOf = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const localRootsOf = (directory: string, env: NodeJS.ProcessEnv): PrintRoots => {
  const roots = new Set<string>();
  const add = (raw: string | undefined): void => {
    if (raw === undefined) return;
    const trimmed = raw.trim().replace(/[\\/]+$/g, '');
    if (trimmed.length < 2) return;
    roots.add(trimmed);
    roots.add(trimmed.replaceAll('\\', '/'));
    roots.add(trimmed.replaceAll('/', '\\'));
  };
  add(directory);
  add(dbhubDataDirOf(env));
  add(os.homedir());
  add(os.tmpdir());
  return { roots: [...roots].sort((left, right) => right.length - left.length) };
};

const stripLocalRoots = (text: string, printRoots: PrintRoots): string => {
  let result = text;
  for (const root of printRoots.roots) {
    result = result.replace(new RegExp(escapeRegExp(root), 'gi'), '<path>');
  }
  return result.replace(ABSOLUTE_PATH_PATTERN, '<path>');
};

const portProblemOf = (value: string): string | null => {
  if (!/^\d{1,5}$/.test(value)) return 'Port must be a number between 1 and 65535.';
  const port = Number(value);
  return port >= 1 && port <= 65535 ? null : 'Port must be a number between 1 and 65535.';
};

const normalizedPortOf = (raw: string): { ok: true; value: string } | { ok: false } => {
  const value = raw.trim();
  if (portProblemOf(value) !== null) return { ok: false };
  return { ok: true, value: String(Number(value)) };
};

const sqliteLabelOf = (database: string): string => {
  const normalized = database.replaceAll('\\', '/');
  const leaf = path.posix.basename(normalized);
  return leaf === '' ? 'sqlite file' : leaf;
};

const endpointLabelOf = (engine: DbEngine, host: string, port: string, database: string): string =>
  engine === 'sqlite' ? sqliteLabelOf(database) : `${host}:${port}/${database}`;

const aliasFromDatabase = (database: string): string => {
  const label = sqliteLabelOf(database).toLowerCase().replace(/\.(?:db|sqlite|sqlite3)$/i, '');
  const slug = label.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return slug === '' ? 'database' : slug;
};

const decodePart = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseSslModeValue = (raw: string | null | undefined): { ok: true; value: DbSslMode | undefined } | { ok: false } => {
  if (raw === null || raw === undefined || raw.trim() === '') return { ok: true, value: undefined };
  const parsed = z.enum(DB_SSL_MODES).safeParse(raw.trim().toLowerCase());
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
};

const engineForScheme = (scheme: string): DbEngine | undefined => {
  switch (scheme.toLowerCase()) {
    case 'mysql':
      return 'mysql';
    case 'mariadb':
      return 'mariadb';
    case 'postgres':
    case 'postgresql':
    case 'pgsql':
      return 'postgresql';
    case 'sqlserver':
    case 'mssql':
      return 'sqlserver';
    case 'sqlite':
      return 'sqlite';
    default:
      return undefined;
  }
};

const engineFromText = (value: string): DbEngine | undefined => {
  const lower = value.toLowerCase();
  if (lower.includes('mariadb')) return 'mariadb';
  if (lower.includes('mysql')) return 'mysql';
  if (lower.includes('postgres') || lower.includes('pgsql')) return 'postgresql';
  if (lower.includes('sqlserver') || lower.includes('mssql') || lower.includes('sql server')) return 'sqlserver';
  if (lower.includes('sqlite')) return 'sqlite';
  return undefined;
};

const engineFromKey = (rawKey: string): DbEngine | undefined => {
  if (rawKey.includes('mariadb')) return 'mariadb';
  if (rawKey.includes('mysql')) return 'mysql';
  if (rawKey.includes('postgres') || rawKey.includes('pgsql') || /(?:^|[._-])pg(?:[._-]|$)/.test(rawKey) || /^pg[a-z]/.test(rawKey)) {
    return 'postgresql';
  }
  if (rawKey.includes('sqlserver') || rawKey.includes('mssql') || rawKey.includes('sql_server')) return 'sqlserver';
  if (rawKey.includes('sqlite')) return 'sqlite';
  return undefined;
};

const parseSqliteConnection = (text: string): ParseConnectionResult => {
  const match = /^sqlite:(.*)$/i.exec(text);
  if (!match) return { ok: false, error: 'The connection string could not be parsed' };
  let remainder = match[1] ?? '';
  const queryIndex = remainder.indexOf('?');
  if (queryIndex !== -1) remainder = remainder.slice(0, queryIndex);
  if (remainder.startsWith('//')) {
    remainder = remainder.slice(2);
    remainder = remainder.replace(/^\/([A-Za-z]:[\\/])/, '$1');
  }
  const database = decodePart(remainder).trim();
  if (database === '') return { ok: false, error: 'SQLite connection strings need a database path' };
  return { ok: true, fields: { engine: 'sqlite', database } };
};

const parseUrlConnection = (withoutJdbc: string): ParseConnectionResult => {
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(withoutJdbc);
  if (!schemeMatch) return { ok: false, error: 'The connection string could not be parsed' };
  const engine = engineForScheme(schemeMatch[1] ?? '');
  if (engine === undefined) return { ok: false, error: 'The connection string uses an unsupported database type' };
  let url: URL;
  try {
    url = new URL(withoutJdbc);
  } catch {
    return { ok: false, error: 'The connection string could not be parsed' };
  }
  const host = decodePart(url.hostname).replace(/^\[|\]$/g, '');
  if (host === '') return { ok: false, error: 'The connection string needs a host' };
  let port = '';
  if (url.port !== '') {
    const normalized = normalizedPortOf(url.port);
    if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
    port = normalized.value;
  }
  let sslMode: DbSslMode | undefined;
  let username = decodePart(url.username);
  let password = decodePart(url.password);
  for (const [key, value] of url.searchParams) {
    const normalizedKey = key.toLowerCase();
    if (sslMode === undefined && (normalizedKey === 'sslmode' || normalizedKey === 'ssl_mode')) {
      const parsedSsl = parseSslModeValue(value);
      if (!parsedSsl.ok) return { ok: false, error: 'The connection string has an unsupported sslMode' };
      sslMode = parsedSsl.value;
    }
    if (username === '' && (normalizedKey === 'user' || normalizedKey === 'username' || normalizedKey === 'uid')) {
      username = value;
    }
    if (password === '' && (normalizedKey === 'password' || normalizedKey === 'pwd' || normalizedKey === 'pass')) {
      password = value;
    }
  }
  const rawPath = url.pathname.replace(/^\/+/, '');
  const database = decodePart(rawPath.split('/')[0] ?? '').trim();
  const fields: ParsedConnectionFields = { engine };
  if (port !== '') fields.port = port;
  if (database !== '') fields.database = database;
  if (username !== '') fields.username = username;
  if (password !== '') fields.password = password;
  if (sslMode !== undefined) fields.sslMode = sslMode;
  if (host !== '') fields.host = host;
  return { ok: true, fields };
};

const normalizePropertyKey = (rawKey: string): string => rawKey.toLowerCase().replace(/[\s_-]+/g, '');

const parsePropertyConnection = (text: string): ParseConnectionResult => {
  const segments = text.includes(';') ? text.split(';') : text.split(/\s+(?=[A-Za-z][A-Za-z0-9 _.-]*=)/);
  const props = new Map<string, string>();
  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (segment === '') continue;
    const equality = segment.indexOf('=');
    if (equality <= 0) return { ok: false, error: 'The connection string could not be parsed' };
    const key = normalizePropertyKey(segment.slice(0, equality).trim());
    let value = segment.slice(equality + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    if (key !== '') props.set(key, value);
  }
  if (props.size === 0) return { ok: false, error: 'The connection string could not be parsed' };
  const fields: ParsedConnectionFields = {};
  let recognized = false;
  const hostValue = props.get('host') ?? props.get('hostname') ?? props.get('server') ?? props.get('servername') ?? props.get('datasource') ?? props.get('address');
  const rawServer = props.get('server') ?? props.get('servername') ?? props.get('datasource') ?? '';
  if (hostValue !== undefined && hostValue.trim() !== '') {
    recognized = true;
    let hostPart = hostValue.trim().replace(/^tcp:/i, '');
    const comma = hostPart.lastIndexOf(',');
    if (comma > 0) {
      const normalized = normalizedPortOf(hostPart.slice(comma + 1));
      if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
      fields.port = normalized.value;
      hostPart = hostPart.slice(0, comma).trim();
    }
    const backslash = hostPart.indexOf('\\');
    if (backslash > 0) hostPart = hostPart.slice(0, backslash);
    if (hostPart !== '') fields.host = hostPart;
  }
  const rawPort = props.get('port') ?? props.get('portnumber');
  if (rawPort !== undefined && rawPort.trim() !== '') {
    recognized = true;
    const normalized = normalizedPortOf(rawPort);
    if (!normalized.ok) return { ok: false, error: 'The connection string has an invalid port' };
    fields.port = normalized.value;
  }
  for (const key of ['database', 'databasename', 'initialcatalog', 'dbname', 'db']) {
    const value = props.get(key);
    if (value !== undefined && value.trim() !== '') {
      recognized = true;
      fields.database = value.trim();
      break;
    }
  }
  for (const key of ['user', 'userid', 'username', 'uid', 'login']) {
    const value = props.get(key);
    if (value !== undefined && value.trim() !== '') {
      recognized = true;
      fields.username = value.trim();
      break;
    }
  }
  for (const key of ['password', 'pwd', 'pass']) {
    const value = props.get(key);
    if (value !== undefined && value !== '') {
      recognized = true;
      fields.password = value;
      break;
    }
  }
  const rawSsl = props.get('sslmode');
  if (rawSsl !== undefined) {
    const parsedSsl = parseSslModeValue(rawSsl);
    if (!parsedSsl.ok) return { ok: false, error: 'The connection string has an unsupported sslMode' };
    if (parsedSsl.value !== undefined) fields.sslMode = parsedSsl.value;
  }
  const engineText = props.get('engine') ?? props.get('driver') ?? props.get('dbtype') ?? props.get('dbms');
  if (engineText !== undefined && engineText.trim() !== '') {
    const engine = engineFromText(engineText);
    if (engine === undefined) return { ok: false, error: 'The connection string uses an unsupported database type' };
    fields.engine = engine;
    recognized = true;
  }
  if (fields.engine === undefined) {
    const sqlLike = props.has('server') || props.has('servername') || props.has('datasource')
      || props.has('initialcatalog') || props.has('databasename') || props.has('integratedsecurity')
      || props.has('trustedconnection') || fields.port === '1433' || /^tcp:/i.test(rawServer);
    if (sqlLike) fields.engine = 'sqlserver';
  }
  if (!recognized) return { ok: false, error: 'The connection string could not be parsed' };
  return { ok: true, fields };
};

const parseSqlServerJdbc = (text: string): ParseConnectionResult => {
  const after = text.slice('jdbc:sqlserver://'.length);
  const semicolon = after.indexOf(';');
  const authority = semicolon === -1 ? after : after.slice(0, semicolon);
  const properties = semicolon === -1 ? '' : after.slice(semicolon + 1);
  if (authority.trim() === '') return { ok: false, error: 'The connection string needs a host' };
  let hostPart = authority.trim();
  let authorityPort = '';
  const colon = hostPart.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(hostPart.slice(colon + 1))) {
    authorityPort = hostPart.slice(colon + 1);
    hostPart = hostPart.slice(0, colon);
  }
  const backslash = hostPart.indexOf('\\');
  if (backslash > 0) hostPart = hostPart.slice(0, backslash);
  const base = parsePropertyConnection(`host=${hostPart};${authorityPort === '' ? '' : `port=${authorityPort};`}${properties}`);
  if (!base.ok) return base;
  base.fields.engine = 'sqlserver';
  if (base.fields.host === undefined || base.fields.host === '') return { ok: false, error: 'The connection string needs a host' };
  return base;
};

export const parseConnectionString = (raw: string): ParseConnectionResult => {
  const text = raw.trim();
  if (text === '') return { ok: false, error: 'The connection string is empty' };
  if (Buffer.byteLength(text, 'utf8') > MAX_CONNECTION_TEXT_BYTES) {
    return { ok: false, error: 'The connection string is too long' };
  }
  const withoutJdbc = /^jdbc:/i.test(text) ? text.slice(5) : text;
  if (/^sqlite:/i.test(withoutJdbc)) return parseSqliteConnection(withoutJdbc);
  if (/^jdbc:sqlserver:\/\//i.test(text)) return parseSqlServerJdbc(text);
  if (withoutJdbc.includes('://')) return parseUrlConnection(withoutJdbc);
  if (text.includes('=')) return parsePropertyConnection(text);
  return { ok: false, error: 'The connection string could not be parsed' };
};

interface ScanAggregate {
  engine?: DbEngine;
  host?: string;
  port?: string;
  database?: string;
  username?: string;
  hasPassword: boolean;
}

const isCandidateFile = (name: string): boolean => {
  const lower = name.toLowerCase();
  if (lower.startsWith('.env')) return true;
  if (/^application.*\.(?:ya?ml|properties)$/.test(lower)) return true;
  if (/^docker-compose.*\.ya?ml$/.test(lower)) return true;
  return /^(?:dbconfig|jdbc|database)\.properties$/.test(lower);
};

const isConcreteValue = (value: string): boolean => value.trim() !== '' && !PLACEHOLDER_VALUE_PATTERN.test(value.trim());

const parseKeyValueLine = (line: string): { key: string; value: string } | null => {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith('#')) return null;
  const content = trimmed.startsWith('- ') ? trimmed.slice(2).trim() : trimmed;
  const equality = content.indexOf('=');
  const colon = content.indexOf(':');
  let separator = -1;
  if (equality > 0 && (colon === -1 || equality < colon)) separator = equality;
  else if (colon > 0) separator = colon;
  if (separator <= 0) return null;
  const key = content.slice(0, separator).trim().replace(/^["']|["']$/g, '');
  let value = content.slice(separator + 1).trim().replace(/,$/, '').trim();
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1);
  }
  if (key === '' || value === '') return null;
  return { key, value };
};

const scanCandidateOfParsed = (file: string, parsed: ParsedConnectionFields): ScanCandidate => {
  const candidate: ScanCandidate = {
    file,
    hasPassword: parsed.password !== undefined && parsed.password !== '',
  };
  if (parsed.engine !== undefined) candidate.engine = parsed.engine;
  if (parsed.host !== undefined && parsed.host !== '') candidate.host = parsed.host;
  if (parsed.port !== undefined && parsed.port !== '') candidate.port = parsed.port;
  if (parsed.database !== undefined && parsed.database !== '') candidate.database = parsed.database;
  if (parsed.username !== undefined && parsed.username !== '') candidate.username = parsed.username;
  return candidate;
};

const applyScanPair = (aggregate: ScanAggregate, rawKey: string, value: string): void => {
  const key = rawKey.toLowerCase();
  if (aggregate.engine === undefined) {
    const fromKey = engineFromKey(key);
    if (fromKey !== undefined) aggregate.engine = fromKey;
  }
  if (PASSWORD_KEY_PATTERN.test(key)) {
    if (isConcreteValue(value)) aggregate.hasPassword = true;
    return;
  }
  if (!isConcreteValue(value) || value.includes('://')) return;
  if (aggregate.host === undefined && (/(?:^|[._-])host(?:name)?$/.test(key) || /^(?:db|pg|mysql|mariadb|postgres|postgresql|mssql|sqlserver|database)host$/.test(key))) {
    const hostValue = value.trim();
    if (!/\s/.test(hostValue)) aggregate.host = hostValue;
    return;
  }
  if (aggregate.port === undefined && /(?:^|[._-])port$/.test(key)) {
    const normalized = normalizedPortOf(value);
    if (normalized.ok) aggregate.port = normalized.value;
    return;
  }
  if (aggregate.database === undefined && (
    /(?:^|[._-])(?:database|dbname|db|db_name|database_name)$/.test(key)
    || /^(?:pg|mysql|mariadb|mssql|sqlserver)database$/.test(key)
    || key.endsWith('database')
  )) {
    const database = value.trim();
    if (!/\s/.test(database) || /[\\/]/.test(database)) aggregate.database = database;
    return;
  }
  if (aggregate.username === undefined && (/(?:^|[._-])(?:user|username|userid|dbuser)$/.test(key) || /^(?:pg|mysql|mariadb|mssql|sqlserver|db)user(?:name)?$/.test(key))) {
    const username = value.trim();
    if (!/\s/.test(username)) aggregate.username = username;
  }
};

const scanFileContent = (file: string, text: string): ScanCandidate[] => {
  const urlCandidates: ScanCandidate[] = [];
  const seenUrl = new Set<string>();
  const aggregate: ScanAggregate = { hasPassword: false };
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.length > MAX_SCAN_LINE_LENGTH) continue;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    for (const match of trimmed.matchAll(CONNECTION_URL_PATTERN)) {
      const token = (match[0] ?? '').replace(/[;,.]+$/, '');
      if (token === '') continue;
      const parsed = parseConnectionString(token);
      if (!parsed.ok) continue;
      const candidate = scanCandidateOfParsed(file, parsed.fields);
      if (candidate.engine === undefined && candidate.host === undefined && candidate.database === undefined) continue;
      const signature = JSON.stringify(candidate);
      if (seenUrl.has(signature)) continue;
      seenUrl.add(signature);
      urlCandidates.push(candidate);
    }
    const pair = parseKeyValueLine(line);
    if (pair === null) continue;
    const value = pair.value;
    if (/^(?:jdbc:)?(?:mysql|mariadb|postgres|postgresql|pgsql|sqlserver|mssql|sqlite):/i.test(value)) {
      const parsed = parseConnectionString(value.replace(/[;,.]+$/, ''));
      if (parsed.ok && parsed.fields.engine !== undefined && aggregate.engine === undefined) aggregate.engine = parsed.fields.engine;
    }
    applyScanPair(aggregate, pair.key, value);
  }
  if (urlCandidates.length > 0) {
    for (const candidate of urlCandidates) {
      if (candidate.username === undefined && aggregate.username !== undefined) candidate.username = aggregate.username;
      if (aggregate.hasPassword) candidate.hasPassword = true;
    }
    return urlCandidates;
  }
  const hasMetadata = aggregate.engine !== undefined || aggregate.host !== undefined || aggregate.port !== undefined
    || aggregate.database !== undefined || aggregate.username !== undefined || aggregate.hasPassword;
  if (!hasMetadata) return [];
  const candidate: ScanCandidate = { file, hasPassword: aggregate.hasPassword };
  if (aggregate.engine !== undefined) candidate.engine = aggregate.engine;
  if (aggregate.host !== undefined) candidate.host = aggregate.host;
  if (aggregate.port !== undefined) candidate.port = aggregate.port;
  if (aggregate.database !== undefined) candidate.database = aggregate.database;
  if (aggregate.username !== undefined) candidate.username = aggregate.username;
  return [candidate];
};

const listCandidateFiles = async (directory: string): Promise<string[]> => {
  const files: string[] = [];
  const queue: { dir: string; depth: number }[] = [{ dir: directory, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && files.length < MAX_SCAN_FILES && visited < MAX_SCAN_ENTRIES) {
    const current = queue.shift();
    if (current === undefined) break;
    const entries = await readdir(current.dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) continue;
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_SCAN_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth >= MAX_SCAN_DEPTH) continue;
        if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name)) continue;
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && isCandidateFile(entry.name)) {
        files.push(path.join(current.dir, entry.name));
        if (files.length >= MAX_SCAN_FILES) break;
      }
    }
  }
  return files;
};

const finalizeScanCandidate = (candidate: ScanCandidate): ScanCandidate | null => {
  const result: ScanCandidate = {
    file: candidate.file.replaceAll('\\', '/'),
    hasPassword: candidate.hasPassword === true,
  };
  if (candidate.engine !== undefined) {
    const parsed = z.enum(DB_ENGINES).safeParse(candidate.engine);
    if (parsed.success) result.engine = parsed.data;
  }
  if (candidate.host !== undefined && candidate.host.trim() !== '') result.host = candidate.host.trim();
  if (candidate.port !== undefined && candidate.port.trim() !== '') {
    const normalized = normalizedPortOf(candidate.port);
    if (normalized.ok) result.port = normalized.value;
  }
  if (candidate.database !== undefined && candidate.database.trim() !== '') {
    result.database = result.engine === 'sqlite' ? sqliteLabelOf(candidate.database.trim()) : candidate.database.trim();
  }
  if (candidate.username !== undefined && candidate.username.trim() !== '') result.username = candidate.username.trim();
  if (result.engine === 'sqlite' && result.host !== undefined) delete result.host;
  if (result.engine === 'sqlite' && result.port !== undefined) delete result.port;
  if (result.engine === 'sqlite' && result.username !== undefined) delete result.username;
  const meaningful = result.engine !== undefined || result.host !== undefined || result.port !== undefined
    || result.database !== undefined || result.username !== undefined || result.hasPassword;
  return meaningful ? result : null;
};

export const scanProjectConfigs = async (directory: string): Promise<ScanCandidate[]> => {
  if (!path.isAbsolute(directory)) return [];
  const files = await listCandidateFiles(directory);
  const candidates: ScanCandidate[] = [];
  const seen = new Set<string>();
  for (const full of files) {
    if (candidates.length >= MAX_SCAN_CANDIDATES) break;
    const info = await lstat(full).catch(() => null);
    if (info === null || info.isSymbolicLink() || !info.isFile() || info.size > MAX_SCAN_FILE_BYTES) continue;
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null || text.includes('\u0000')) continue;
    const relative = path.relative(directory, full).replaceAll('\\', '/');
    if (relative.startsWith('..')) continue;
    for (const raw of scanFileContent(relative, text)) {
      const candidate = finalizeScanCandidate(raw);
      if (candidate === null) continue;
      const signature = JSON.stringify(candidate);
      if (seen.has(signature)) continue;
      seen.add(signature);
      candidates.push(candidate);
      if (candidates.length >= MAX_SCAN_CANDIDATES) break;
    }
  }
  return candidates;
};

const sshFieldProvided = (args: ConfigureArgs): boolean =>
  textOf(args.sshHost) !== undefined
  || textOf(args.sshPort) !== undefined
  || textOf(args.sshUser) !== undefined
  || args.sshAuthKind !== undefined
  || textOf(args.sshKeyPath) !== undefined
  || textOf(args.sshProxyJump) !== undefined;

const planSsh = (args: ConfigureArgs, existing: DbBindingRecord | null): SshPlan => {
  const current = existing?.ssh ?? null;
  if (args.sshOff === true) {
    if (sshFieldProvided(args)) {
      return { ok: false, code: 'request', message: 'sshOff cannot be combined with SSH connection fields.' };
    }
    return { ok: true, ssh: null, changed: current !== null, missing: [] };
  }
  if (!sshFieldProvided(args)) return { ok: true, ssh: current, changed: false, missing: [] };
  const host = textOf(args.sshHost) ?? current?.host;
  const user = textOf(args.sshUser) ?? current?.user;
  const portText = textOf(args.sshPort) ?? (current !== null ? String(current.port) : '22');
  const auth = args.sshAuthKind ?? current?.auth ?? 'key';
  const keyPath = textOf(args.sshKeyPath) ?? current?.keyPath;
  const proxyJump = textOf(args.sshProxyJump) ?? current?.proxyJump;
  if (auth === 'password') {
    const storedSshPassword = existing?.secrets.sshPassword;
    const stored = existing?.ssh?.auth === 'password'
      && isString(storedSshPassword)
      && storedSshPassword !== '';
    if (!stored) {
      return {
        ok: false,
        code: 'ssh_secret_rejected',
        message: 'SSH password authentication can only be set in OpenChamber database settings; ask the user to edit the binding there. Use key or agent authentication here.',
      };
    }
  }
  const missing: string[] = [];
  if (host === undefined || host === '') missing.push('sshHost');
  if (user === undefined || user === '') missing.push('sshUser');
  if (auth === 'key' && (keyPath === undefined || keyPath === '')) missing.push('sshKeyPath');
  const portProblem = portProblemOf(portText);
  if (portProblem !== null) return { ok: false, code: 'request', message: portProblem };
  if (missing.length > 0 || host === undefined || host === '' || user === undefined || user === '') {
    return { ok: true, ssh: current, changed: current !== null, missing };
  }
  const next: DbSshConfig = {
    host: host.trim(),
    port: Number.parseInt(portText, 10),
    user: user.trim(),
    auth,
  };
  if (keyPath !== undefined && keyPath !== '') next.keyPath = keyPath.trim();
  if (proxyJump !== undefined && proxyJump !== '') next.proxyJump = proxyJump.trim();
  if (current?.hostKeyFingerprint !== undefined) next.hostKeyFingerprint = current.hostKeyFingerprint;
  return { ok: true, ssh: next, changed: JSON.stringify(next) !== JSON.stringify(current), missing: [] };
};

const findSelectedBinding = (bindings: readonly DbBindingView[], selector: string): DbBindingView | null => {
  const raw = selector.trim();
  if (raw === '') return null;
  const byId = bindings.find((binding) => binding.id === raw);
  if (byId !== undefined) return byId;
  const alias = raw.toLowerCase();
  return bindings.find((binding) => binding.alias === alias) ?? null;
};

const availableAliases = (bindings: readonly DbBindingView[]): string => {
  const aliases = bindings.map((binding) => binding.alias);
  return aliases.length > 0 ? aliases.join(', ') : '(none)';
};

const candidateToJson = (candidate: ScanCandidate, clean: (text: string) => string): JsonObject => {
  const result: JsonObject = { file: clean(candidate.file), hasPassword: candidate.hasPassword === true };
  if (candidate.engine !== undefined) result.engine = candidate.engine;
  if (candidate.host !== undefined && candidate.host !== '') result.host = clean(candidate.host);
  if (candidate.port !== undefined && candidate.port !== '') result.port = clean(candidate.port);
  if (candidate.database !== undefined && candidate.database !== '') result.database = clean(candidate.database);
  if (candidate.username !== undefined && candidate.username !== '') result.username = clean(candidate.username);
  return result;
};

export const runConfigure = async (rawArgs: JsonObject, context: ConfigureContext): Promise<ConfigureRunResult> => {
  const env = context.env ?? process.env;
  const directory = context.directory;
  const printRoots = localRootsOf(directory, env);
  const redaction: string[] = [];
  const addRedaction = (value: string | undefined): void => {
    if (value === undefined || value === '') return;
    if (!redaction.includes(value)) redaction.push(value);
  };
  const clean = (text: string): string => scrubText(stripLocalRoots(text, printRoots), redaction);

  for (const key of FORBIDDEN_SECRET_KEYS) {
    if (Object.hasOwn(rawArgs, key)) {
      return done(errorOutcome(
        'ssh_secret_rejected',
        'SSH passwords and key passphrases cannot be provided to dbhub_configure; ask the user to enter them in OpenChamber database settings.',
      ));
    }
  }
  const rawPassword = rawArgs.password;
  if (isString(rawPassword) && rawPassword !== '') addRedaction(rawPassword);
  const rawDsn = rawArgs.dsn;
  if (isString(rawDsn) && rawDsn !== '') addRedaction(rawDsn);
  const parsedArgs = configureArgsSchema.safeParse(rawArgs);
  if (!parsedArgs.success) {
    return done(errorOutcome('request', parsedArgs.error.issues[0]?.message ?? 'Invalid database configuration'));
  }
  const args = parsedArgs.data;
  if (args.password !== undefined && args.password !== '') addRedaction(args.password);
  if (args.dsn !== undefined && args.dsn !== '') addRedaction(args.dsn);

  if (args.scan === true) {
    if (context.approvalGranted !== 'scan') {
      return {
        status: 'approval',
        kind: 'scan',
        args: { ...rawArgs },
        resources: ['scan workspace configuration files for database connections'],
      };
    }
    const scanFn = context.deps?.scan ?? scanProjectConfigs;
    let found: ScanCandidate[];
    try {
      found = await scanFn(directory);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The scan failed';
      return done(errorOutcome('scan_failed', `Could not scan workspace configuration files: ${clean(message)}`));
    }
    const candidates = found.slice(0, MAX_SCAN_CANDIDATES).map((candidate) => candidateToJson(candidate, clean));
    return done({
      ok: true,
      data: {
        candidates,
        next: 'present these candidates to the user and configure only a candidate the user confirms; nothing was saved by scanning',
      },
    });
  }

  const state = await listProjectState(directory, env);
  const renameFrom = textOf(args.renameFrom);
  const source = textOf(args.source);
  const aliasInput = textOf(args.alias);
  let target: DbBindingView | null = null;
  if (renameFrom !== undefined) {
    target = findSelectedBinding(state.bindings, renameFrom);
    if (target === null) {
      return done(errorOutcome(
        'source_not_found',
        `No database binding matches "${clean(renameFrom)}". Available bindings: ${availableAliases(state.bindings)}`,
      ));
    }
    if (source !== undefined) {
      const other = findSelectedBinding(state.bindings, source);
      if (other === null || other.id !== target.id) {
        return done(errorOutcome('request', 'source and renameFrom refer to different database bindings.'));
      }
    }
  } else if (source !== undefined) {
    target = findSelectedBinding(state.bindings, source);
    if (target === null) {
      return done(errorOutcome(
        'source_not_found',
        `No database source matches "${clean(source)}". Available sources: ${availableAliases(state.bindings)}`,
      ));
    }
  } else if (aliasInput !== undefined) {
    target = findSelectedBinding(state.bindings, aliasInput);
  }
  if (target !== null && target.sharedSlug !== null) {
    return done(errorOutcome(
      'shared_binding',
      `"${target.alias}" is a shared database reference; shared databases are managed in database settings.`,
    ));
  }
  const existing = target !== null ? await readBinding(directory, target.id) : null;
  if (target !== null && existing === null) {
    return done(errorOutcome('source_not_found', `The database binding "${target.alias}" is unavailable`));
  }
  if (existing !== null) addRedaction(existing.username);
  if (args.readonly === false) {
    const currentReadonly = existing !== null ? existing.readonly : true;
    if (currentReadonly) {
      return done(errorOutcome(
        'readonly_denied',
        'Read-only can only be turned on from chat. Ask the user to turn read-only off in OpenChamber database settings.',
      ));
    }
  }
  const finalReadonly = args.readonly === true ? true : existing !== null ? existing.readonly : true;

  const dsnText = textOf(args.dsn);
  let dsnFields: ParsedConnectionFields = {};
  if (dsnText !== undefined) {
    const parsedDsn = parseConnectionString(dsnText);
    if (!parsedDsn.ok) {
      return done(errorOutcome(
        'dsn_invalid',
        'Could not parse the connection string. Ask the user to paste a supported database URL, JDBC string or property string, or give the connection fields directly. Nothing was saved.',
      ));
    }
    dsnFields = parsedDsn.fields;
    addRedaction(dsnFields.password);
    addRedaction(dsnFields.username);
  }
  const engine: DbEngine | undefined = args.engine ?? dsnFields.engine ?? existing?.engine;
  const host = textOf(args.host) ?? dsnFields.host ?? existing?.host ?? '';
  const port = textOf(args.port) ?? dsnFields.port ?? existing?.port ?? '';
  const database = textOf(args.database) ?? dsnFields.database ?? existing?.database ?? '';
  const username = textOf(args.user) ?? dsnFields.username ?? existing?.username ?? '';
  const passwordFromInput = args.password !== undefined && args.password !== ''
    ? args.password
    : dsnFields.password;
  const newPassword = passwordFromInput !== undefined && passwordFromInput !== '' ? passwordFromInput : undefined;
  if (newPassword !== undefined) addRedaction(newPassword);
  addRedaction(username);
  const sslMode: DbSslMode = args.sslMode !== undefined
    ? args.sslMode
    : dsnFields.sslMode ?? existing?.sslMode ?? '';
  const maxRows = args.maxRows !== undefined ? args.maxRows : existing !== null ? existing.maxRows : null;
  const queryTimeout = args.queryTimeout ?? existing?.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_SECONDS;

  const missing: string[] = [];
  let plannedSsh: DbSshConfig | null = null;
  let sshChanged = false;
  if (engine === undefined) {
    missing.push('engine');
  } else if (engine === 'sqlite') {
    const explicitUser = textOf(args.user) ?? dsnFields.username;
    const explicitSsl = args.sslMode !== undefined ? args.sslMode : dsnFields.sslMode;
    const unsupported = (explicitUser !== undefined && explicitUser !== '')
      || newPassword !== undefined
      || (explicitSsl !== undefined && explicitSsl !== '')
      || sshFieldProvided(args)
      || (existing?.ssh !== null && existing?.ssh !== undefined && args.sshOff !== true);
    if (unsupported) {
      return done(errorOutcome(
        'sqlite_fields',
        'SQLite does not use a username, password, SSL or SSH settings; remove those fields.',
      ));
    }
    if (database === '') missing.push('database');
    plannedSsh = null;
    sshChanged = existing?.ssh !== null && existing?.ssh !== undefined;
  } else {
    if (host === '') missing.push('host');
    if (port === '') missing.push('port');
    else {
      const problem = portProblemOf(port);
      if (problem !== null) return done(errorOutcome('request', problem));
    }
    if (database === '') missing.push('database');
    if (username === '') missing.push('user');
    const sshPlan = planSsh(args, existing);
    if (!sshPlan.ok) return done(errorOutcome(sshPlan.code, sshPlan.message));
    plannedSsh = sshPlan.ssh;
    sshChanged = sshPlan.changed;
    for (const field of sshPlan.missing) missing.push(field);
  }
  if (missing.length > 0) {
    return done({ ok: true, data: { missing, next: 'ask the user only for these fields' } });
  }
  if (engine === undefined) return done(errorOutcome('request', 'A database engine is required.'));

  const finalHost = engine === 'sqlite' ? '' : host;
  const finalPort = engine === 'sqlite' ? '' : port;
  const finalUsername = engine === 'sqlite' ? '' : username;
  const finalSslMode: DbSslMode = engine === 'sqlite' ? '' : sslMode;
  const finalSsh = engine === 'sqlite' ? null : plannedSsh;

  let alias: string;
  if (existing !== null) {
    alias = existing.alias;
    if (aliasInput !== undefined) {
      const candidateAlias = aliasInput.toLowerCase();
      if (!ALIAS_RE.test(candidateAlias)) {
        return done(errorOutcome('request', 'A database binding name must use lowercase letters, digits and hyphens, up to 40 characters.'));
      }
      if (state.bindings.some((binding) => binding.id !== existing.id && binding.alias === candidateAlias)) {
        return done(errorOutcome('alias_taken', 'Another database binding already uses this name. Ask the user for a different alias.'));
      }
      alias = candidateAlias;
    }
  } else if (aliasInput !== undefined) {
    alias = aliasInput.toLowerCase();
    if (!ALIAS_RE.test(alias)) {
      return done(errorOutcome('request', 'A database binding name must use lowercase letters, digits and hyphens, up to 40 characters.'));
    }
    if (state.bindings.some((binding) => binding.alias === alias)) {
      return done(errorOutcome('alias_taken', 'A database binding with this name already exists. Ask the user for a different alias.'));
    }
  } else {
    alias = aliasFromDatabase(database);
    if (state.bindings.some((binding) => binding.alias === alias)) {
      return done(errorOutcome('alias_taken', `The derived alias "${alias}" is already in use. Ask the user for a different alias.`));
    }
  }

  const version = normalizeDbhubVersion(existing?.dbhubVersion);
  const assessment = assessDbhubVersion(version, { readonly: finalReadonly, ssh: finalSsh !== null });
  if (!assessment.ok) return done(errorOutcome('config', assessment.error ?? 'Unsupported dbhub version'));

  const endpointChanged = existing !== null && (
    engine !== existing.engine
    || finalHost !== existing.host
    || finalPort !== existing.port
    || database !== existing.database
    || finalUsername !== existing.username
  );
  if (existing !== null && endpointChanged) {
    if (args.overwrite !== true) {
      return done(errorOutcome(
        'confirmation_required',
        `Changing the connection of existing binding "${existing.alias}" requires user confirmation. Ask the user, then call dbhub_configure again with overwrite: true. Nothing was saved.`,
      ));
    }
    if (context.approvalGranted !== 'overwrite') {
      const oldEndpoint = endpointLabelOf(existing.engine, existing.host, existing.port, existing.database);
      const newEndpoint = endpointLabelOf(engine, finalHost, finalPort, database);
      return {
        status: 'approval',
        kind: 'overwrite',
        args: { ...rawArgs },
        bindingId: existing.id,
        resources: [clean(`overwrite connection for "${existing.alias}" (${existing.engine} -> ${engine}): ${oldEndpoint} -> ${newEndpoint}`)],
      };
    }
  }
  if (context.approvalGranted === 'overwrite' && context.expectedBindingId !== undefined && existing?.id !== context.expectedBindingId) {
    return done(errorOutcome('binding_changed', 'The database binding changed before approval completed. Nothing was saved.'));
  }

  const store = dbSecretStore(env);
  const passwordProvided = newPassword !== undefined;
  const identitySame = existing !== null
    && engine === existing.engine
    && finalHost === existing.host
    && finalPort === existing.port
    && finalUsername === existing.username;
  let probePassword = '';
  let dropPassword = false;
  if (newPassword !== undefined) {
    probePassword = newPassword;
  } else if (existing !== null && identitySame) {
    if (existing.secrets.dsn !== undefined && existing.secrets.dsn !== '') {
      const stored = await store.get(existing.secrets.dsn).catch(() => null);
      if (stored === null) {
        return done(errorOutcome(
          'secret_missing',
          'The stored password for this binding is missing; ask the user to re-enter it in OpenChamber database settings or provide it again.',
        ));
      }
      probePassword = stored;
      addRedaction(stored);
    }
  } else if (existing !== null) {
    dropPassword = existing.secrets.dsn !== undefined && existing.secrets.dsn !== '';
  }

  let sshPasswordValue: string | undefined;
  let sshPassphraseValue: string | undefined;
  if (finalSsh !== null) {
    if (finalSsh.auth === 'password') {
      if (existing === null || existing.ssh?.auth !== 'password' || existing.secrets.sshPassword === undefined) {
        return done(errorOutcome(
          'secret_missing',
          'The stored SSH password is missing; ask the user to re-enter it in OpenChamber database settings.',
        ));
      }
      const stored = await store.get(existing.secrets.sshPassword).catch(() => null);
      if (stored === null) {
        return done(errorOutcome(
          'secret_missing',
          'The stored SSH password is missing; ask the user to re-enter it in OpenChamber database settings.',
        ));
      }
      sshPasswordValue = stored;
      addRedaction(stored);
    }
    if (existing !== null && existing.secrets.sshPassphrase !== undefined) {
      const stored = await store.get(existing.secrets.sshPassphrase).catch(() => null);
      if (stored === null) {
        return done(errorOutcome(
          'secret_missing',
          'The stored SSH key passphrase is missing; ask the user to re-enter it in OpenChamber database settings.',
        ));
      }
      sshPassphraseValue = stored;
      addRedaction(stored);
    }
  }

  const sslChanged = existing === null || finalSslMode !== existing.sslMode;
  const probeNeeded = existing === null || passwordProvided || endpointChanged || sslChanged || sshChanged;
  let probeResult: DbProbeResult | undefined;
  if (probeNeeded) {
    let probeSsh: ResolvedDbBinding['ssh'] = null;
    if (finalSsh !== null) {
      probeSsh = { ...finalSsh };
      if (sshPasswordValue !== undefined) probeSsh.password = sshPasswordValue;
      if (sshPassphraseValue !== undefined) probeSsh.passphrase = sshPassphraseValue;
    }
    const probeBindingInput: ResolvedDbBinding = {
      bindingId: existing?.id ?? 'dbh_pending',
      alias,
      engine,
      host: finalHost,
      port: finalPort,
      database,
      username: finalUsername,
      password: probePassword,
      sslMode: finalSslMode,
      readonly: finalReadonly,
      dbhubVersion: version,
      maxRows,
      queryTimeout,
      ssh: probeSsh,
      shared: false,
      sharedSlug: null,
      directory,
    };
    const probeFn = context.deps?.probe ?? probeBindingForConfigure;
    try {
      probeResult = await probeFn(probeBindingInput);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connection test failed';
      return done(errorOutcome('probe_failed', `The connection test failed: ${clean(message)}. Nothing was saved.`));
    }
  }

  const warnings: string[] = [];
  if (assessment.warning !== undefined) warnings.push(clean(assessment.warning));
  const runtimeMissing = probeResult !== undefined
    && !probeResult.ok
    && probeResult.kind === 'startup'
    && RUNTIME_MISSING_PATTERN.test(probeResult.error ?? '');
  if (probeResult !== undefined && !probeResult.ok && !runtimeMissing) {
    const tail = clean(probeResult.error ?? '');
    const reason = tail === '' ? 'Connection test failed' : tail;
    const missingPassword = newPassword === undefined
      && AUTH_FAILURE_PATTERN.test(reason)
      && !(finalSsh !== null && SSH_FAILURE_PATTERN.test(reason));
    const failureData: JsonObject = {
      probe: { ok: false, kind: probeResult.kind ?? 'startup', error: reason },
    };
    if (missingPassword) {
      failureData.missing = ['password'];
      failureData.next = 'ask the user only for these fields';
    }
    return done({
      ok: false,
      code: missingPassword ? 'auth_failed' : 'connection_failed',
      message: `The connection test failed${probeResult.kind !== undefined ? ` (${probeResult.kind})` : ''}: ${reason}. ${missingPassword ? 'Ask the user for the database password. ' : ''}Nothing was saved; check the details with the user before trying again.`,
      data: failureData,
    });
  }
  if (runtimeMissing) {
    warnings.push('dbhub runtime missing; not verified; the first query may request installation.');
  }

  const bindingInput: DbBindingInput = {
    alias,
    engine,
    host: finalHost,
    port: finalPort,
    database,
    username: finalUsername,
    sslMode: finalSslMode,
    readonly: finalReadonly,
    dbhubVersion: version,
    maxRows,
    queryTimeout,
    ssh: finalSsh,
  };
  if (newPassword !== undefined) bindingInput.password = newPassword;
  const saveInput: Parameters<typeof saveProjectBinding>[0] = {
    directory,
    input: bindingInput,
    env,
  };
  if (existing !== null) saveInput.id = existing.id;
  if (dropPassword) saveInput.dropPassword = true;
  const saveFn = context.deps?.save ?? saveProjectBinding;
  let saved: Awaited<ReturnType<typeof saveProjectBinding>>;
  try {
    saved = await saveFn(saveInput);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The binding could not be saved';
    return done(errorOutcome('save_failed', `The database binding was not saved: ${clean(message)}`));
  }
  if (!saved.ok) {
    return done(errorOutcome('save_failed', `The database binding was not saved: ${clean(saved.error)}`));
  }

  let probeData: JsonObject;
  if (!probeNeeded || probeResult === undefined) {
    probeData = { skipped: true };
  } else if (probeResult.ok) {
    probeData = { ok: true };
    if (probeResult.detail !== undefined) probeData.detail = clean(probeResult.detail);
  } else {
    probeData = { ok: false, kind: probeResult.kind ?? 'startup' };
    if (probeResult.error !== undefined) probeData.error = clean(probeResult.error);
  }
  const binding = saved.binding;
  const data: JsonObject = {
    source: binding.id,
    alias: clean(binding.alias),
    engine: binding.engine,
    endpoint: clean(endpointLabelOf(binding.engine, binding.host, binding.port, binding.database)),
    readonly: binding.readonly,
    probe: probeData,
  };
  if (binding.engine === 'sqlite') {
    data.database = clean(sqliteLabelOf(binding.database));
  } else {
    data.host = clean(binding.host);
    data.port = clean(binding.port);
    data.database = clean(binding.database);
  }
  if (warnings.length > 0) data.warnings = warnings;
  return done({ ok: true, data });
};

export const configureApprovalTtlMs = APPROVAL_TTL_MS;
