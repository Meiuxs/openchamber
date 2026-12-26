import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { isPlainObject, isString } from '../shared/guards.js';
import { parseJsonFileText, type JsonValue } from '../shared/json-values.js';
import { errorCodeOf } from './db-error.js';
import { isValidSecretRef } from './secrets.js';
import { SHARED_BINDING_DIR_NAME, sharedDirectoryOf } from './shared-bindings.js';
import {
  DB_ENGINES,
  DB_SSL_MODES,
  DB_SSH_AUTH_KINDS,
  MAX_QUERY_TIMEOUT_SECONDS,
  type DbBindingRecord,
  type DbSecretRefs,
  type DbSharedEnableRecord,
  type DbSharedRecord,
  type DbSshConfig,
} from './types.js';

export { sharedDirectoryOf };

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BINDING_ID_RE = /^dbh_[a-z0-9]{8,12}$/;
const MAX_HOST_LENGTH = 255;
const MAX_DATABASE_LENGTH = 255;
const MAX_USERNAME_LENGTH = 255;
const MAX_VERSION_LENGTH = 64;
const MAX_PATH_LENGTH = 4096;
const MAX_PROXY_JUMP_LENGTH = 1024;
const MAX_FINGERPRINT_LENGTH = 512;
const MAX_SCOPE_PROJECTS = 200;
const MAX_PROJECT_ID_LENGTH = 512;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const BINDING_FILE_NAME = 'primary.json';
const BINDING_DIR_SEGMENTS = ['.opencode', 'dbhub', 'bindings'] as const;

const secretRefSchema = z.string().refine(isValidSecretRef, 'Invalid secret reference');

const secretRefsSchema = z.object({
  dsn: secretRefSchema.optional(),
  sshPassword: secretRefSchema.optional(),
  sshPassphrase: secretRefSchema.optional(),
});

const sshSchema = z.object({
  host: z.string().trim().min(1).max(MAX_HOST_LENGTH),
  port: z.number().int().min(1).max(65535),
  user: z.string().trim().min(1).max(MAX_USERNAME_LENGTH),
  auth: z.enum(DB_SSH_AUTH_KINDS),
  keyPath: z.string().trim().min(1).max(MAX_PATH_LENGTH).optional(),
  proxyJump: z.string().trim().min(1).max(MAX_PROXY_JUMP_LENGTH).optional(),
  hostKeyFingerprint: z.string().trim().min(1).max(MAX_FINGERPRINT_LENGTH).optional(),
});

const connectionBaseSchema = z.object({
  version: z.literal(2),
  alias: z.string().regex(ALIAS_RE, 'A database binding needs a valid name'),
  engine: z.enum(DB_ENGINES),
  host: z.string().trim().max(MAX_HOST_LENGTH, 'Host is too long'),
  port: z.string().trim().max(5, 'Port must be a number'),
  database: z.string().trim().min(1, 'Database is required').max(MAX_DATABASE_LENGTH, 'Database name is too long'),
  username: z.string().trim().max(MAX_USERNAME_LENGTH, 'Username is too long'),
  sslMode: z.enum(DB_SSL_MODES),
  readonly: z.boolean(),
  maxRows: z.number().int().min(0, 'maxRows must be a non-negative integer').nullable(),
  queryTimeout: z
    .number()
    .int()
    .min(1, `queryTimeout must be between 1 and ${MAX_QUERY_TIMEOUT_SECONDS}`)
    .max(MAX_QUERY_TIMEOUT_SECONDS, `queryTimeout must be between 1 and ${MAX_QUERY_TIMEOUT_SECONDS}`),
  ssh: sshSchema.nullable(),
  secrets: secretRefsSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

type ConnectionBase = z.infer<typeof connectionBaseSchema>;

const projectIdsSchema = z
  .array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH))
  .max(MAX_SCOPE_PROJECTS, 'Too many projects');

interface ValidationIssue {
  message: string;
  path: (string | number)[];
}

const portProblemOf = (value: string): string | null => {
  if (!/^\d{1,5}$/.test(value)) return 'Port must be a number';
  const port = Number(value);
  return port >= 1 && port <= 65535 ? null : 'Port must be between 1 and 65535';
};

const connectionIssuesOf = (value: ConnectionBase): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  const sqlite = value.engine === 'sqlite';
  if (sqlite) {
    if (value.username !== '') issues.push({ message: 'SQLite does not use a username', path: ['username'] });
    if (value.sslMode !== '') issues.push({ message: 'SQLite does not use SSL', path: ['sslMode'] });
    if (value.secrets.dsn !== undefined) {
      issues.push({ message: 'SQLite does not use a password', path: ['secrets', 'dsn'] });
    }
    if (value.secrets.sshPassword !== undefined || value.secrets.sshPassphrase !== undefined) {
      issues.push({ message: 'SQLite does not use SSH secrets', path: ['secrets'] });
    }
    if (value.ssh !== null) issues.push({ message: 'SQLite does not use SSH', path: ['ssh'] });
    if (value.port !== '') {
      const problem = portProblemOf(value.port);
      if (problem) issues.push({ message: problem, path: ['port'] });
    }
  } else {
    if (value.host === '') issues.push({ message: 'Host is required', path: ['host'] });
    const problem = portProblemOf(value.port);
    if (problem) issues.push({ message: problem, path: ['port'] });
  }
  return issues;
};

const addConnectionIssues = (
  issues: ValidationIssue[],
  context: { addIssue: (issue: { code: 'custom'; message: string; path: (string | number)[] }) => void },
): void => {
  for (const issue of issues) {
    context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  }
};

const bindingRecordSchema = connectionBaseSchema
  .extend({
    id: z.string().regex(BINDING_ID_RE, 'Invalid database binding identifier'),
    dbhubVersion: z.string().trim().min(1).max(MAX_VERSION_LENGTH),
  })
  .superRefine((value, context) => addConnectionIssues(connectionIssuesOf(value), context));

const sharedRecordSchema = connectionBaseSchema
  .extend({
    projectIds: projectIdsSchema.optional(),
  })
  .superRefine((value, context) => addConnectionIssues(connectionIssuesOf(value), context));

const sharedEnableSchema = z.object({
  version: z.literal(2),
  id: z.string().regex(BINDING_ID_RE, 'Invalid database binding identifier'),
  sharedSlug: z.string().regex(ALIAS_RE, 'A shared database needs a valid name'),
  readonly: z.boolean(),
  dbhubVersion: z.string().trim().min(1).max(MAX_VERSION_LENGTH),
  disabled: z.boolean().optional(),
  maxRows: z.number().int().min(0, 'maxRows must be a non-negative integer').nullable().optional(),
  queryTimeout: z
    .number()
    .int()
    .min(1, `queryTimeout must be between 1 and ${MAX_QUERY_TIMEOUT_SECONDS}`)
    .max(MAX_QUERY_TIMEOUT_SECONDS, `queryTimeout must be between 1 and ${MAX_QUERY_TIMEOUT_SECONDS}`)
    .optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const primaryFileSchema = z.object({
  bindingId: z.string().regex(BINDING_ID_RE),
});

type BindingSchemaOutput = z.infer<typeof bindingRecordSchema>;
type SharedSchemaOutput = z.infer<typeof sharedRecordSchema>;
type EnableSchemaOutput = z.infer<typeof sharedEnableSchema>;
type SshOutput = z.infer<typeof sshSchema>;
type SecretsOutput = z.infer<typeof secretRefsSchema>;

const normalizeSsh = (ssh: SshOutput | null): DbSshConfig | null => {
  if (ssh === null) return null;
  const result: DbSshConfig = {
    host: ssh.host,
    port: ssh.port,
    user: ssh.user,
    auth: ssh.auth,
  };
  if (ssh.keyPath !== undefined) result.keyPath = ssh.keyPath;
  if (ssh.proxyJump !== undefined) result.proxyJump = ssh.proxyJump;
  if (ssh.hostKeyFingerprint !== undefined) result.hostKeyFingerprint = ssh.hostKeyFingerprint;
  return result;
};

const normalizeSecrets = (secrets: SecretsOutput): DbSecretRefs => {
  const result: DbSecretRefs = {};
  if (secrets.dsn !== undefined) result.dsn = secrets.dsn;
  if (secrets.sshPassword !== undefined) result.sshPassword = secrets.sshPassword;
  if (secrets.sshPassphrase !== undefined) result.sshPassphrase = secrets.sshPassphrase;
  return result;
};

const normalizeBindingRecord = (data: BindingSchemaOutput): DbBindingRecord => ({
  version: 2,
  id: data.id,
  alias: data.alias,
  engine: data.engine,
  host: data.host,
  port: data.port,
  database: data.database,
  username: data.username,
  sslMode: data.sslMode,
  readonly: data.readonly,
  dbhubVersion: data.dbhubVersion,
  maxRows: data.maxRows,
  queryTimeout: data.queryTimeout,
  ssh: normalizeSsh(data.ssh),
  secrets: normalizeSecrets(data.secrets),
  createdAt: data.createdAt,
  updatedAt: data.updatedAt,
});

const normalizeSharedRecord = (data: SharedSchemaOutput): DbSharedRecord => {
  const result: DbSharedRecord = {
    version: 2,
    alias: data.alias,
    engine: data.engine,
    host: data.host,
    port: data.port,
    database: data.database,
    username: data.username,
    sslMode: data.sslMode,
    readonly: data.readonly,
    maxRows: data.maxRows,
    queryTimeout: data.queryTimeout,
    ssh: normalizeSsh(data.ssh),
    secrets: normalizeSecrets(data.secrets),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
  if (data.projectIds !== undefined && data.projectIds.length > 0) result.projectIds = [...data.projectIds];
  return result;
};

const normalizeSharedEnable = (data: EnableSchemaOutput): DbSharedEnableRecord => {
  const result: DbSharedEnableRecord = {
    version: 2,
    id: data.id,
    sharedSlug: data.sharedSlug,
    readonly: data.readonly,
    dbhubVersion: data.dbhubVersion,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
  if (data.disabled !== undefined) result.disabled = data.disabled;
  if (data.maxRows !== undefined) result.maxRows = data.maxRows;
  if (data.queryTimeout !== undefined) result.queryTimeout = data.queryTimeout;
  return result;
};

const errorMessageOf = (error: z.ZodError): string => {
  const issue = error.issues[0];
  if (!issue) return 'Invalid database record';
  const pathText = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  return `${pathText}${issue.message}`;
};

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

const resolveProjectRoot = async (directory: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  if (!isString(directory) || !path.isAbsolute(directory)) {
    return { ok: false, error: 'A binding needs an absolute project directory' };
  }
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { ok: false, error: 'The project directory is not a directory' };
    }
    return { ok: true, path: await realpath(directory) };
  } catch (error) {
    return { ok: false, error: errorCodeOf(error) === 'ENOENT' ? 'The project directory does not exist' : 'The project directory is unavailable' };
  }
};

const resolveBindingsDirectory = async (
  directory: string,
  create: boolean,
): Promise<{ ok: true; path: string | null } | { ok: false; error: string }> => {
  const root = await resolveProjectRoot(directory);
  if (!root.ok) return root;
  let current = root.path;
  for (const segment of BINDING_DIR_SEGMENTS) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) return { ok: false, error: 'The dbhub bindings directory must not be a symbolic link' };
      if (!info.isDirectory()) return { ok: false, error: 'The dbhub bindings path is not a directory' };
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') return { ok: false, error: 'The dbhub bindings directory is unavailable' };
      if (!create) return { ok: true, path: null };
      try {
        await mkdir(current, { mode: DIR_MODE });
      } catch (mkdirError) {
        if (errorCodeOf(mkdirError) !== 'EEXIST') {
          return {
            ok: false,
            error: mkdirError instanceof Error ? mkdirError.message : 'Could not create the dbhub bindings directory',
          };
        }
      }
      try {
        const created = await lstat(current);
        if (created.isSymbolicLink() || !created.isDirectory()) {
          return { ok: false, error: 'The dbhub bindings path is not a directory' };
        }
      } catch {
        return { ok: false, error: 'The dbhub bindings directory is unavailable' };
      }
    }
  }
  return { ok: true, path: current };
};

const resolveSharedDirectory = async (
  env: NodeJS.ProcessEnv,
  create: boolean,
): Promise<{ ok: true; path: string | null } | { ok: false; error: string }> => {
  const configured = sharedDirectoryOf(env);
  const resolved = path.resolve(configured);
  if (!path.isAbsolute(configured) || path.basename(resolved) !== SHARED_BINDING_DIR_NAME) {
    return { ok: false, error: 'The shared database directory is not valid' };
  }
  try {
    const info = await lstat(resolved);
    if (info.isSymbolicLink()) return { ok: false, error: 'The shared database directory must not be a symbolic link' };
    if (!info.isDirectory()) return { ok: false, error: 'The shared database directory is not a directory' };
    return { ok: true, path: resolved };
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') return { ok: false, error: 'The shared database directory is unavailable' };
    if (!create) return { ok: true, path: null };
    try {
      await mkdir(resolved, { recursive: true, mode: DIR_MODE });
    } catch (mkdirError) {
      return {
        ok: false,
        error: mkdirError instanceof Error ? mkdirError.message : 'Could not create the shared database directory',
      };
    }
    try {
      const created = await lstat(resolved);
      if (created.isSymbolicLink() || !created.isDirectory()) {
        return { ok: false, error: 'The shared database directory is not a directory' };
      }
    } catch {
      return { ok: false, error: 'The shared database directory is unavailable' };
    }
    return { ok: true, path: resolved };
  }
};

const ensureRegularTarget = async (
  directoryPath: string,
  fileName: string,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  const target = path.join(directoryPath, fileName);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) return { ok: false, error: 'The database file must not be a symbolic link' };
    if (!info.isFile()) return { ok: false, error: 'The database path is not a regular file' };
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') return { ok: false, error: 'The database file is unavailable' };
  }
  return { ok: true, path: target };
};

const writeAtomicFile = async (
  directoryPath: string,
  fileName: string,
  content: string,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const target = await ensureRegularTarget(directoryPath, fileName);
  if (!target.ok) return { ok: false, error: target.error };
  const temp = path.join(directoryPath, `${fileName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, content, { encoding: 'utf8', mode: FILE_MODE });
    await chmod(temp, FILE_MODE).catch(() => undefined);
    await rename(temp, target.path);
    return { ok: true };
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    return { ok: false, error: error instanceof Error ? error.message : 'Could not write the database file' };
  }
};

const readRegularText = async (directoryPath: string, fileName: string): Promise<string | null> => {
  const target = path.join(directoryPath, fileName);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return await readFile(target, 'utf8');
  } catch {
    return null;
  }
};

const parseJson = (text: string): { ok: true; value: JsonValue } | { ok: false } => {
  try {
    return { ok: true, value: parseJsonFileText(text) };
  } catch {
    return { ok: false };
  }
};

export const bindingDirectoryOf = (directory: string): string =>
  path.join(directory, '.opencode', 'dbhub', 'bindings');

export const newBindingId = (): string => `dbh_${randomBytes(5).toString('hex')}`;

export const ensureUniqueAlias = (list: readonly DbBindingRecord[], alias: string): boolean =>
  !list.some((binding) => binding.alias === alias);

export const readBinding = async (directory: string, id: string): Promise<DbBindingRecord | null> => {
  if (!isString(id) || !BINDING_ID_RE.test(id)) return null;
  const dir = await resolveBindingsDirectory(directory, false);
  if (!dir.ok || !dir.path) return null;
  const text = await readRegularText(dir.path, `${id}.json`);
  if (text === null) return null;
  const parsed = parseJson(text);
  if (!parsed.ok) return null;
  const record = bindingRecordSchema.safeParse(parsed.value);
  if (!record.success) return null;
  const normalized = normalizeBindingRecord(record.data);
  return normalized.id === id ? normalized : null;
};

export const listBindings = async (
  directory: string,
): Promise<{ bindings: DbBindingRecord[]; problems: string[] }> => {
  const dir = await resolveBindingsDirectory(directory, false);
  if (!dir.ok) return { bindings: [], problems: [dir.error] };
  if (!dir.path) return { bindings: [], problems: [] };
  let names: string[];
  try {
    names = await readdir(dir.path);
  } catch (error) {
    return {
      bindings: [],
      problems: [errorCodeOf(error) === 'ENOENT' ? 'The dbhub bindings directory does not exist' : 'Could not read the dbhub bindings directory'],
    };
  }
  const bindings: DbBindingRecord[] = [];
  const problems: string[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
    if (name === BINDING_FILE_NAME || name.startsWith('shared-')) continue;
    const stem = name.slice(0, -'.json'.length);
    if (!BINDING_ID_RE.test(stem)) {
      problems.push(`${name}: invalid binding file name`);
      continue;
    }
    let text: string;
    try {
      const info = await lstat(path.join(dir.path, name));
      if (info.isSymbolicLink()) {
        problems.push(`${name}: the binding file must not be a symbolic link`);
        continue;
      }
      if (!info.isFile()) {
        problems.push(`${name}: the binding file is not a regular file`);
        continue;
      }
      text = await readFile(path.join(dir.path, name), 'utf8');
    } catch {
      problems.push(`${name}: the binding file is unreadable`);
      continue;
    }
    const parsed = parseJson(text);
    if (!parsed.ok) {
      problems.push(`${name}: invalid JSON`);
      continue;
    }
    const record = bindingRecordSchema.safeParse(parsed.value);
    if (!record.success) {
      problems.push(`${name}: ${errorMessageOf(record.error)}`);
      continue;
    }
    const normalized = normalizeBindingRecord(record.data);
    if (normalized.id !== stem) {
      problems.push(`${name}: the binding id does not match its file name`);
      continue;
    }
    bindings.push(normalized);
  }
  bindings.sort((left, right) => left.alias.localeCompare(right.alias) || left.id.localeCompare(right.id));
  return { bindings, problems };
};

const aliasTaken = async (directory: string, alias: string, exceptId: string): Promise<boolean> => {
  const [local, enables] = await Promise.all([listBindings(directory), listSharedEnables(directory)]);
  if (local.bindings.some((binding) => binding.id !== exceptId && binding.alias === alias)) return true;
  if (enables.enables.some((enable) => enable.id !== exceptId && enable.sharedSlug === alias)) return true;
  return false;
};

export const writeBinding = async (
  directory: string,
  record: DbBindingRecord,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const parsed = bindingRecordSchema.safeParse(record);
  if (!parsed.success) return { ok: false, error: errorMessageOf(parsed.error) };
  const normalized = normalizeBindingRecord(parsed.data);
  return await withLock(`project:${path.resolve(directory)}`, async () => {
    const dir = await resolveBindingsDirectory(directory, true);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: false, error: 'The dbhub bindings directory is unavailable' };
    if (await aliasTaken(directory, normalized.alias, normalized.id)) {
      return { ok: false, error: 'Another database binding already uses this name' };
    }
    return await writeAtomicFile(dir.path, `${normalized.id}.json`, `${JSON.stringify(normalized, null, 2)}\n`);
  });
};

export const deleteBinding = async (
  directory: string,
  id: string,
): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  if (!isString(id) || !BINDING_ID_RE.test(id)) {
    return { ok: false, error: 'Invalid database binding identifier' };
  }
  return await withLock(`project:${path.resolve(directory)}`, async () => {
    const dir = await resolveBindingsDirectory(directory, false);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: true, removed: false };
    const target = await ensureRegularTarget(dir.path, `${id}.json`);
    if (!target.ok) return { ok: false, error: target.error };
    try {
      const info = await lstat(target.path);
      if (info.isSymbolicLink() || !info.isFile()) return { ok: false, error: 'The database file is not a regular file' };
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return { ok: true, removed: false };
      return { ok: false, error: 'The database file is unavailable' };
    }
    try {
      await rm(target.path);
      return { ok: true, removed: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the database binding' };
    }
  });
};

export const listSharedEnables = async (
  directory: string,
): Promise<{ enables: DbSharedEnableRecord[]; problems: string[] }> => {
  const dir = await resolveBindingsDirectory(directory, false);
  if (!dir.ok) return { enables: [], problems: [dir.error] };
  if (!dir.path) return { enables: [], problems: [] };
  let names: string[];
  try {
    names = await readdir(dir.path);
  } catch (error) {
    return {
      enables: [],
      problems: [errorCodeOf(error) === 'ENOENT' ? 'The dbhub bindings directory does not exist' : 'Could not read the dbhub bindings directory'],
    };
  }
  const enables: DbSharedEnableRecord[] = [];
  const problems: string[] = [];
  for (const name of names.filter((entry) => entry.startsWith('shared-') && entry.endsWith('.json')).sort()) {
    const stem = name.slice('shared-'.length, -'.json'.length);
    if (!BINDING_ID_RE.test(stem)) {
      problems.push(`${name}: invalid shared binding file name`);
      continue;
    }
    let text: string;
    try {
      const info = await lstat(path.join(dir.path, name));
      if (info.isSymbolicLink()) {
        problems.push(`${name}: the shared binding file must not be a symbolic link`);
        continue;
      }
      if (!info.isFile()) {
        problems.push(`${name}: the shared binding file is not a regular file`);
        continue;
      }
      text = await readFile(path.join(dir.path, name), 'utf8');
    } catch {
      problems.push(`${name}: the shared binding file is unreadable`);
      continue;
    }
    const parsed = parseJson(text);
    if (!parsed.ok) {
      problems.push(`${name}: invalid JSON`);
      continue;
    }
    const record = sharedEnableSchema.safeParse(parsed.value);
    if (!record.success) {
      problems.push(`${name}: ${errorMessageOf(record.error)}`);
      continue;
    }
    const normalized = normalizeSharedEnable(record.data);
    if (normalized.id !== stem) {
      problems.push(`${name}: the shared binding id does not match its file name`);
      continue;
    }
    enables.push(normalized);
  }
  enables.sort((left, right) => left.sharedSlug.localeCompare(right.sharedSlug) || left.id.localeCompare(right.id));
  return { enables, problems };
};

export const writeSharedEnable = async (
  directory: string,
  record: DbSharedEnableRecord,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const parsed = sharedEnableSchema.safeParse(record);
  if (!parsed.success) return { ok: false, error: errorMessageOf(parsed.error) };
  const normalized = normalizeSharedEnable(parsed.data);
  return await withLock(`project:${path.resolve(directory)}`, async () => {
    const dir = await resolveBindingsDirectory(directory, true);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: false, error: 'The dbhub bindings directory is unavailable' };
    if (await aliasTaken(directory, normalized.sharedSlug, normalized.id)) {
      return { ok: false, error: 'Another database binding already uses this name' };
    }
    return await writeAtomicFile(
      dir.path,
      `shared-${normalized.id}.json`,
      `${JSON.stringify(normalized, null, 2)}\n`,
    );
  });
};

export const deleteSharedEnable = async (
  directory: string,
  id: string,
): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  if (!isString(id) || !BINDING_ID_RE.test(id)) {
    return { ok: false, error: 'Invalid database binding identifier' };
  }
  return await withLock(`project:${path.resolve(directory)}`, async () => {
    const dir = await resolveBindingsDirectory(directory, false);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: true, removed: false };
    const target = await ensureRegularTarget(dir.path, `shared-${id}.json`);
    if (!target.ok) return { ok: false, error: target.error };
    try {
      const info = await lstat(target.path);
      if (info.isSymbolicLink() || !info.isFile()) return { ok: false, error: 'The database file is not a regular file' };
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return { ok: true, removed: false };
      return { ok: false, error: 'The database file is unavailable' };
    }
    try {
      await rm(target.path);
      return { ok: true, removed: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared binding' };
    }
  });
};

const readPrimaryFile = async (
  directoryPath: string,
): Promise<{ ok: true; bindingId: string | null } | { ok: false; error: string }> => {
  const target = path.join(directoryPath, BINDING_FILE_NAME);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) return { ok: false, error: 'The primary binding file must not be a symbolic link' };
    if (!info.isFile()) return { ok: false, error: 'The primary binding path is not a regular file' };
    const parsed = parseJson(await readFile(target, 'utf8'));
    if (!parsed.ok) return { ok: false, error: 'The primary binding file is invalid' };
    const schema = primaryFileSchema.safeParse(parsed.value);
    if (!schema.success) return { ok: false, error: 'The primary binding file is invalid' };
    return { ok: true, bindingId: schema.data.bindingId };
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return { ok: true, bindingId: null };
    return { ok: false, error: 'The primary binding file is unavailable' };
  }
};

const sharedEnableFileExists = async (directoryPath: string, id: string): Promise<boolean> => {
  const target = path.join(directoryPath, `shared-${id}.json`);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    const parsed = parseJson(await readFile(target, 'utf8'));
    if (!parsed.ok) return false;
    const schema = sharedEnableSchema.safeParse(parsed.value);
    return schema.success && schema.data.id === id;
  } catch {
    return false;
  }
};

export const readPrimaryId = async (directory: string): Promise<string | null> => {
  if (!isString(directory) || !path.isAbsolute(directory)) return null;
  const dir = await resolveBindingsDirectory(directory, false);
  if (!dir.ok || !dir.path) return null;
  const file = await readPrimaryFile(dir.path);
  if (!file.ok || !file.bindingId) return null;
  const bindingId = file.bindingId;
  if (await readBinding(directory, bindingId)) return bindingId;
  if (await sharedEnableFileExists(dir.path, bindingId)) return bindingId;
  return null;
};

export const writePrimaryId = async (
  directory: string,
  id: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  if (id !== null && (!isString(id) || !BINDING_ID_RE.test(id))) {
    return { ok: false, error: 'Invalid database binding identifier' };
  }
  return await withLock(`project:${path.resolve(directory)}`, async () => {
    const dir = await resolveBindingsDirectory(directory, id !== null);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: true };
    if (id === null) {
      const target = await ensureRegularTarget(dir.path, BINDING_FILE_NAME);
      if (!target.ok) return { ok: false, error: target.error };
      try {
        await rm(target.path, { force: true });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Could not clear the primary binding' };
      }
    }
    const exists = (await readBinding(directory, id)) !== null || (await sharedEnableFileExists(dir.path, id));
    if (!exists) return { ok: false, error: 'That binding does not exist' };
    return await writeAtomicFile(dir.path, BINDING_FILE_NAME, `${JSON.stringify({ bindingId: id }, null, 2)}\n`);
  });
};

export const listSharedRecords = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ definitions: DbSharedRecord[]; problems: string[] }> => {
  const dir = await resolveSharedDirectory(env, false);
  if (!dir.ok) return { definitions: [], problems: [dir.error] };
  if (!dir.path) return { definitions: [], problems: [] };
  let names: string[];
  try {
    names = await readdir(dir.path);
  } catch (error) {
    return {
      definitions: [],
      problems: [errorCodeOf(error) === 'ENOENT' ? 'The shared database directory does not exist' : 'Could not read the shared database directory'],
    };
  }
  const definitions: DbSharedRecord[] = [];
  const problems: string[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
    const slug = name.slice(0, -'.json'.length);
    if (!ALIAS_RE.test(slug)) {
      problems.push(`${name}: invalid shared database file name`);
      continue;
    }
    let text: string;
    try {
      const info = await lstat(path.join(dir.path, name));
      if (info.isSymbolicLink()) {
        problems.push(`${name}: the shared database file must not be a symbolic link`);
        continue;
      }
      if (!info.isFile()) {
        problems.push(`${name}: the shared database file is not a regular file`);
        continue;
      }
      text = await readFile(path.join(dir.path, name), 'utf8');
    } catch {
      problems.push(`${name}: the shared database file is unreadable`);
      continue;
    }
    const parsed = parseJson(text);
    if (!parsed.ok) {
      problems.push(`${name}: invalid JSON`);
      continue;
    }
    if (isPlainObject(parsed.value) && parsed.value.version === 1) {
      continue;
    }
    const record = sharedRecordSchema.safeParse(parsed.value);
    if (!record.success) {
      problems.push(`${name}: ${errorMessageOf(record.error)}`);
      continue;
    }
    const normalized = normalizeSharedRecord(record.data);
    if (normalized.alias !== slug) {
      problems.push(`${name}: the shared database name does not match its file name`);
      continue;
    }
    definitions.push(normalized);
  }
  definitions.sort((left, right) => left.alias.localeCompare(right.alias));
  return { definitions, problems };
};

export const readSharedRecord = async (
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DbSharedRecord | null> => {
  if (!isString(slug) || !ALIAS_RE.test(slug)) return null;
  const dir = await resolveSharedDirectory(env, false);
  if (!dir.ok || !dir.path) return null;
  const text = await readRegularText(dir.path, `${slug}.json`);
  if (text === null) return null;
  const parsed = parseJson(text);
  if (!parsed.ok) return null;
  const record = sharedRecordSchema.safeParse(parsed.value);
  if (!record.success) return null;
  const normalized = normalizeSharedRecord(record.data);
  return normalized.alias === slug ? normalized : null;
};

export const writeSharedRecord = async (
  record: DbSharedRecord,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const parsed = sharedRecordSchema.safeParse(record);
  if (!parsed.success) return { ok: false, error: errorMessageOf(parsed.error) };
  const normalized = normalizeSharedRecord(parsed.data);
  const dirKey = path.resolve(sharedDirectoryOf(env));
  return await withLock(`shared:${dirKey}:${normalized.alias}`, async () => {
    const dir = await resolveSharedDirectory(env, true);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: false, error: 'The shared database directory is unavailable' };
    return await writeAtomicFile(dir.path, `${normalized.alias}.json`, `${JSON.stringify(normalized, null, 2)}\n`);
  });
};

export const deleteSharedRecord = async (
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  if (!isString(slug) || !ALIAS_RE.test(slug)) {
    return { ok: false, error: 'Invalid shared database name' };
  }
  const dirKey = path.resolve(sharedDirectoryOf(env));
  return await withLock(`shared:${dirKey}:${slug}`, async () => {
    const dir = await resolveSharedDirectory(env, false);
    if (!dir.ok) return { ok: false, error: dir.error };
    if (!dir.path) return { ok: true, removed: false };
    const target = await ensureRegularTarget(dir.path, `${slug}.json`);
    if (!target.ok) return { ok: false, error: target.error };
    try {
      const info = await lstat(target.path);
      if (info.isSymbolicLink() || !info.isFile()) return { ok: false, error: 'The database file is not a regular file' };
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return { ok: true, removed: false };
      return { ok: false, error: 'The database file is unavailable' };
    }
    try {
      await rm(target.path);
      return { ok: true, removed: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' };
    }
  });
};
