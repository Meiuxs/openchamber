import path from 'node:path';

import { z } from 'zod';

import { isPlainObject, isString } from '../shared/guards.js';
import {
  deleteBinding,
  deleteSharedEnable,
  listBindings,
  listSharedEnables,
  listSharedRecords,
  newBindingId,
  readPrimaryId,
  readSharedRecord,
  writeBinding,
  writePrimaryId,
  writeSharedEnable,
  writeSharedRecord,
} from './bindings.js';
import { isVirtualProjectDirectory } from './gateway-availability.js';
import { resolveProjectRoot } from './project-directory.js';
import { assessDbhubVersion, normalizeDbhubVersion } from './runtime.js';
import { connectionSslIssueOf, sslCertificateFieldsOf } from './ssl.js';
import { dbSecretStore } from './service.js';
import {
  DB_ENGINES,
  DB_SSH_AUTH_KINDS,
  DB_SSL_MODES,
  DBHUB_DEFAULT_VERSION,
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  MAX_QUERY_TIMEOUT_SECONDS,
  normalizeDbTools,
  type DbBindingRecord,
  type DbEngine,
  type DbSecretRefs,
  type DbSharedEnableRecord,
  type DbSharedRecord,
  type DbSshConfig,
  type DbSslMode,
  type DbToolsConfig,
} from './types.js';

export const DB_TRANSFER_VERSION = 1;
export type DbTransferScope = 'project' | 'shared';
export type DbTransferConflict = 'skip' | 'replace';

export interface DbTransferSsh {
  host: string;
  port: number;
  user: string;
  auth: DbSshConfig['auth'];
  keyPath?: string;
  proxyJump?: string;
  hostKeyFingerprint?: string;
}

export interface DbTransferConnection {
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
  dbhubVersion?: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh?: DbTransferSsh;
  tools?: DbToolsConfig;
  projectIds?: string[];
}

export interface DbTransferSharedPointer {
  alias: string;
  sharedSlug: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows?: number | null;
  queryTimeout?: number;
}

export interface DbTransferData {
  version: 1;
  exportedAt: string;
  scope: DbTransferScope;
  bindings: Array<DbTransferConnection | DbTransferSharedPointer>;
}

export type DbExportResult = { ok: true; data: DbTransferData } | { ok: false; error: string };

export interface DbImportSuccess {
  ok: true;
  imported: number;
  skipped: number;
  errors: string[];
}

export type DbImportResult = DbImportSuccess | { ok: false; error: string };

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_ENTRIES = 500;

const sshTransferOf = (ssh: DbSshConfig | null): DbTransferSsh | undefined => {
  if (!ssh) return undefined;
  const result: DbTransferSsh = {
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

const connectionTransferOf = (record: DbBindingRecord | DbSharedRecord): DbTransferConnection => {
  const result: DbTransferConnection = {
    alias: record.alias,
    engine: record.engine,
    host: record.host,
    port: record.port,
    database: record.database,
    username: record.username,
    sslMode: record.sslMode,
    ...sslCertificateFieldsOf(record),
    readonly: record.readonly,
    maxRows: record.maxRows,
    queryTimeout: record.queryTimeout,
  };
  if ('dbhubVersion' in record) result.dbhubVersion = record.dbhubVersion;
  const ssh = sshTransferOf(record.ssh);
  if (ssh) result.ssh = ssh;
  const tools = normalizeDbTools(record.tools);
  if (tools) result.tools = tools;
  if ('projectIds' in record && record.projectIds && record.projectIds.length > 0) {
    result.projectIds = [...record.projectIds];
  }
  return result;
};

const pointerTransferOf = (enable: DbSharedEnableRecord): DbTransferSharedPointer => {
  const result: DbTransferSharedPointer = {
    alias: enable.sharedSlug,
    sharedSlug: enable.sharedSlug,
    readonly: enable.readonly,
    dbhubVersion: enable.dbhubVersion,
  };
  if (enable.maxRows !== undefined) result.maxRows = enable.maxRows;
  if (enable.queryTimeout !== undefined) result.queryTimeout = enable.queryTimeout;
  return result;
};

export const exportDbTransfer = async (input: {
  scope: DbTransferScope;
  directory?: string | null;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<DbExportResult> => {
  const env = input.env ?? process.env;
  const exportedAt = new Date().toISOString();
  if (input.scope === 'shared') {
    const listed = await listSharedRecords(env);
    if (listed.problems.length > 0 && listed.definitions.length === 0) {
      return { ok: false, error: 'The shared database library could not be read' };
    }
    return {
      ok: true,
      data: {
        version: DB_TRANSFER_VERSION,
        exportedAt,
        scope: 'shared',
        bindings: listed.definitions.map(connectionTransferOf),
      },
    };
  }
  if (!isString(input.directory) || input.directory.trim() === '') {
    return { ok: false, error: 'A project directory is required' };
  }
  if (!path.isAbsolute(input.directory) || isVirtualProjectDirectory(input.directory)) {
    return { ok: false, error: 'Node and isolated space projects are not supported' };
  }
  const resolved = await resolveProjectRoot(input.directory);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  if (isVirtualProjectDirectory(resolved.path)) {
    return { ok: false, error: 'Node and isolated space projects are not supported' };
  }
  const [local, enables] = await Promise.all([
    listBindings(resolved.path),
    listSharedEnables(resolved.path),
  ]);
  const bindings: Array<DbTransferConnection | DbTransferSharedPointer> = [
    ...local.bindings.map(connectionTransferOf),
    ...enables.enables.map(pointerTransferOf),
  ];
  bindings.sort((left, right) => left.alias.localeCompare(right.alias));
  return {
    ok: true,
    data: {
      version: DB_TRANSFER_VERSION,
      exportedAt,
      scope: 'project',
      bindings,
    },
  };
};

const sshImportSchema = z.object({
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string().trim().min(1).max(255),
  auth: z.enum(DB_SSH_AUTH_KINDS),
  keyPath: z.string().trim().min(1).max(4096).optional(),
  proxyJump: z.string().trim().min(1).max(1024).optional(),
  hostKeyFingerprint: z.string().trim().min(1).max(512).optional(),
});

const toolsImportSchema = z.object({
  explainSql: z.boolean().optional(),
  healthCheck: z.boolean().optional(),
});

const connectionImportSchema = z.object({
  alias: z.string().trim().min(1).max(64),
  engine: z.enum(DB_ENGINES),
  host: z.string().max(255).optional().default(''),
  port: z.string().max(5).optional().default(''),
  database: z.string().trim().min(1).max(255),
  username: z.string().max(255).optional().default(''),
  sslMode: z.enum(DB_SSL_MODES).optional().default(''),
  sslRootCert: z.string().max(4096).optional(),
  sslCert: z.string().max(4096).optional(),
  sslKey: z.string().max(4096).optional(),
  readonly: z.boolean().optional().default(true),
  dbhubVersion: z.string().max(64).optional().default(DBHUB_DEFAULT_VERSION),
  maxRows: z.number().int().min(0).nullable().optional().default(null),
  queryTimeout: z
    .number()
    .int()
    .min(1)
    .max(MAX_QUERY_TIMEOUT_SECONDS)
    .optional()
    .default(DEFAULT_QUERY_TIMEOUT_SECONDS),
  ssh: sshImportSchema.nullable().optional().default(null),
  tools: toolsImportSchema.optional(),
  projectIds: z.array(z.string().min(1).max(512)).max(200).optional(),
});

const pointerImportSchema = z.object({
  alias: z.string().trim().max(64).optional(),
  sharedSlug: z.string().trim().min(1).max(40),
  readonly: z.boolean().optional().default(true),
  dbhubVersion: z.string().max(64).optional().default(DBHUB_DEFAULT_VERSION),
  maxRows: z.number().int().min(0).nullable().optional(),
  queryTimeout: z.number().int().min(1).max(MAX_QUERY_TIMEOUT_SECONDS).optional(),
});

type ConnectionImport = z.infer<typeof connectionImportSchema>;

const sshRecordOf = (ssh: z.infer<typeof sshImportSchema> | null): DbSshConfig | null => {
  if (!ssh) return null;
  const result: DbSshConfig = {
    host: ssh.host,
    port: ssh.port ?? 22,
    user: ssh.user,
    auth: ssh.auth,
  };
  if (ssh.keyPath !== undefined) result.keyPath = ssh.keyPath;
  if (ssh.proxyJump !== undefined) result.proxyJump = ssh.proxyJump;
  if (ssh.hostKeyFingerprint !== undefined) result.hostKeyFingerprint = ssh.hostKeyFingerprint;
  return result;
};

interface SanitizedConnection {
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
  projectIds?: string[];
}

const sanitizeConnection = (
  entry: ConnectionImport,
  readonlyOverride?: boolean,
): { ok: true; value: SanitizedConnection } | { ok: false; error: string } => {
  const alias = entry.alias.trim().toLowerCase();
  if (!ALIAS_RE.test(alias)) return { ok: false, error: 'A database binding needs a valid name' };
  const version = normalizeDbhubVersion(entry.dbhubVersion);
  const readonly = readonlyOverride ?? entry.readonly;
  const ssh = entry.engine === 'sqlite' ? null : sshRecordOf(entry.ssh);
  const assessment = assessDbhubVersion(version, { readonly, ssh: ssh !== null });
  if (!assessment.ok) return { ok: false, error: assessment.error ?? 'Unsupported dbhub version' };
  const sslRootCert = entry.sslRootCert?.trim() ?? '';
  const sslCert = entry.sslCert?.trim() ?? '';
  const sslKey = entry.sslKey?.trim() ?? '';
  if (entry.engine === 'sqlite' && (entry.sslMode !== '' || sslRootCert !== '' || sslCert !== '' || sslKey !== '')) {
    return { ok: false, error: 'SQLite does not use SSL' };
  }
  if (entry.engine !== 'postgresql' && (sslRootCert !== '' || sslCert !== '' || sslKey !== '')) {
    return { ok: false, error: 'sslrootcert, sslcert and sslkey are only supported for PostgreSQL' };
  }
  const sslIssue = connectionSslIssueOf({
    engine: entry.engine,
    sslMode: entry.engine === 'sqlite' ? '' : entry.sslMode,
    sslRootCert,
    sslCert,
    sslKey,
  });
  if (sslIssue !== null) return { ok: false, error: sslIssue };
  const tools = normalizeDbTools(entry.tools);
  const value: SanitizedConnection = {
    alias,
    engine: entry.engine,
    host: entry.engine === 'sqlite' ? '' : entry.host.trim(),
    port: entry.engine === 'sqlite' ? '' : entry.port.trim(),
    database: entry.database.trim(),
    username: entry.engine === 'sqlite' ? '' : entry.username.trim(),
    sslMode: entry.engine === 'sqlite' ? '' : entry.sslMode,
    ...sslCertificateFieldsOf({ sslRootCert, sslCert, sslKey }),
    readonly,
    dbhubVersion: version,
    maxRows: entry.maxRows,
    queryTimeout: entry.queryTimeout,
    ssh,
  };
  if (tools) value.tools = tools;
  if (entry.projectIds && entry.projectIds.length > 0) value.projectIds = Array.from(new Set(entry.projectIds));
  return { ok: true, value };
};

const transferDataSchema = z.union([
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);

type TransferPayload = z.infer<typeof transferDataSchema>;

const entriesOf = (data: TransferPayload): { ok: true; entries: unknown[] } | { ok: false; error: string } => {
  if (Array.isArray(data)) return { ok: true, entries: data };
  if (!isPlainObject(data)) return { ok: false, error: 'The import data must be an object or array' };
  const version = data.version;
  if (version !== undefined && version !== DB_TRANSFER_VERSION) {
    return { ok: false, error: 'Unsupported database export version' };
  }
  const bindings = data.bindings ?? data.definitions;
  if (!Array.isArray(bindings)) return { ok: false, error: 'The import data needs a bindings list' };
  return { ok: true, entries: bindings };
};

const scopeMismatch = (data: TransferPayload, scope: DbTransferScope): string | null => {
  if (Array.isArray(data)) return null;
  const declared = data.scope;
  if (isString(declared) && declared !== scope) {
    return `The export was created for ${declared} databases`;
  }
  return null;
};

const releaseSecrets = async (store: ReturnType<typeof dbSecretStore>, secrets: DbSecretRefs): Promise<void> => {
  for (const ref of [secrets.dsn, secrets.sshPassword, secrets.sshPassphrase]) {
    if (ref) await store.delete(ref).catch(() => undefined);
  }
};

const importProjectEntry = async (input: {
  entry: unknown;
  index: number;
  directory: string;
  conflict: DbTransferConflict;
  env: NodeJS.ProcessEnv;
  store: ReturnType<typeof dbSecretStore>;
}): Promise<{ status: 'imported' | 'skipped' } | { status: 'error'; error: string }> => {
  const { entry, index, directory, conflict, env, store } = input;
  if (!isPlainObject(entry)) return { status: 'error', error: `binding ${index + 1}: invalid entry` };
  const sharedSlugRaw = entry.sharedSlug;
  if (isString(sharedSlugRaw) && sharedSlugRaw.trim() !== '') {
    const parsed = pointerImportSchema.safeParse(entry);
    if (!parsed.success) return { status: 'error', error: `binding ${index + 1}: invalid shared binding` };
    const data = parsed.data;
    const slug = data.sharedSlug.trim().toLowerCase();
    if (!ALIAS_RE.test(slug)) return { status: 'error', error: `binding ${index + 1}: invalid shared database name` };
    if (data.alias !== undefined && data.alias.trim() !== '' && data.alias.trim().toLowerCase() !== slug) {
      return { status: 'error', error: `binding ${index + 1}: shared database alias must match its name` };
    }
    const definition = await readSharedRecord(slug, env);
    if (!definition) return { status: 'skipped' };
    const version = normalizeDbhubVersion(data.dbhubVersion);
    const assessment = assessDbhubVersion(version, { readonly: data.readonly, ssh: definition.ssh !== null });
    if (!assessment.ok) return { status: 'error', error: `binding ${index + 1}: ${assessment.error ?? 'Unsupported dbhub version'}` };
    const existingLocal = (await listBindings(directory)).bindings.find((binding) => binding.alias === slug) ?? null;
    const existingEnable = (await listSharedEnables(directory)).enables.find((entryItem) => entryItem.sharedSlug === slug) ?? null;
    if ((existingLocal || existingEnable) && conflict === 'skip') return { status: 'skipped' };
    const previousPrimary = await readPrimaryId(directory);
    if (existingLocal && conflict === 'replace') {
      const removed = await deleteBinding(directory, existingLocal.id);
      if (!removed.ok) return { status: 'error', error: `binding ${index + 1}: ${removed.error}` };
    }
    const now = new Date().toISOString();
    const record: DbSharedEnableRecord = {
      version: 2,
      id: existingEnable?.id ?? newBindingId(),
      sharedSlug: slug,
      readonly: data.readonly,
      dbhubVersion: version,
      disabled: false,
      createdAt: existingEnable?.createdAt ?? now,
      updatedAt: now,
    };
    if (data.maxRows !== undefined) record.maxRows = data.maxRows;
    if (data.queryTimeout !== undefined) record.queryTimeout = data.queryTimeout;
    const written = await writeSharedEnable(directory, record);
    if (!written.ok) {
      if (existingLocal && conflict === 'replace') {
        await writeBinding(directory, existingLocal).catch(() => undefined);
        await writePrimaryId(directory, previousPrimary).catch(() => undefined);
      }
      return { status: 'error', error: `binding ${index + 1}: ${written.error}` };
    }
    if (previousPrimary === existingLocal?.id || previousPrimary === existingEnable?.id) {
      await writePrimaryId(directory, record.id).catch(() => undefined);
    }
    if (existingLocal && conflict === 'replace') await releaseSecrets(store, existingLocal.secrets);
    return { status: 'imported' };
  }
  const parsed = connectionImportSchema.safeParse(entry);
  if (!parsed.success) return { status: 'error', error: `binding ${index + 1}: invalid database metadata` };
  const sanitized = sanitizeConnection(parsed.data);
  if (!sanitized.ok) return { status: 'error', error: `binding ${index + 1}: ${sanitized.error}` };
  const value = sanitized.value;
  const existingLocal = (await listBindings(directory)).bindings.find((binding) => binding.alias === value.alias) ?? null;
  const existingEnable = (await listSharedEnables(directory)).enables.find((entryItem) => entryItem.sharedSlug === value.alias) ?? null;
  if ((existingLocal || existingEnable) && conflict === 'skip') return { status: 'skipped' };
  const previousPrimary = await readPrimaryId(directory);
  if (existingEnable) {
    if (conflict !== 'replace') return { status: 'skipped' };
    const removed = await deleteSharedEnable(directory, existingEnable.id);
    if (!removed.ok) return { status: 'error', error: `binding ${index + 1}: ${removed.error}` };
  }
  const now = new Date().toISOString();
  const recordId = existingLocal && conflict === 'replace' ? existingLocal.id : newBindingId();
  const record: DbBindingRecord = {
    version: 2,
    id: recordId,
    alias: value.alias,
    engine: value.engine,
    host: value.host,
    port: value.port,
    database: value.database,
    username: value.username,
    sslMode: value.sslMode,
    ...sslCertificateFieldsOf(value),
    readonly: value.readonly,
    dbhubVersion: value.dbhubVersion,
    maxRows: value.maxRows,
    queryTimeout: value.queryTimeout,
    ssh: value.ssh,
    secrets: {},
    createdAt: existingLocal && conflict === 'replace' ? existingLocal.createdAt : now,
    updatedAt: now,
  };
  if (value.tools) record.tools = value.tools;
  const written = await writeBinding(directory, record);
  if (!written.ok) {
    if (existingEnable) {
      await writeSharedEnable(directory, existingEnable).catch(() => undefined);
      await writePrimaryId(directory, previousPrimary).catch(() => undefined);
    }
    return { status: 'error', error: `binding ${index + 1}: ${written.error}` };
  }
  if (previousPrimary === existingEnable?.id) await writePrimaryId(directory, record.id).catch(() => undefined);
  if (existingLocal && conflict === 'replace') await releaseSecrets(store, existingLocal.secrets);
  return { status: 'imported' };
};

const importSharedEntry = async (input: {
  entry: unknown;
  index: number;
  conflict: DbTransferConflict;
  env: NodeJS.ProcessEnv;
  store: ReturnType<typeof dbSecretStore>;
}): Promise<{ status: 'imported' | 'skipped' } | { status: 'error'; error: string }> => {
  const { entry, index, conflict, env, store } = input;
  if (!isPlainObject(entry)) return { status: 'error', error: `binding ${index + 1}: invalid entry` };
  if (isString(entry.sharedSlug) && entry.sharedSlug.trim() !== '') {
    return { status: 'error', error: `binding ${index + 1}: shared imports cannot contain shared database pointers` };
  }
  const parsed = connectionImportSchema.safeParse(entry);
  if (!parsed.success) return { status: 'error', error: `binding ${index + 1}: invalid database metadata` };
  const sanitized = sanitizeConnection(parsed.data, true);
  if (!sanitized.ok) return { status: 'error', error: `binding ${index + 1}: ${sanitized.error}` };
  const value = sanitized.value;
  const existing = await readSharedRecord(value.alias, env);
  if (existing && conflict === 'skip') return { status: 'skipped' };
  const now = new Date().toISOString();
  const record: DbSharedRecord = {
    version: 2,
    alias: value.alias,
    engine: value.engine,
    host: value.host,
    port: value.port,
    database: value.database,
    username: value.username,
    sslMode: value.sslMode,
    ...sslCertificateFieldsOf(value),
    readonly: true,
    maxRows: value.maxRows,
    queryTimeout: value.queryTimeout,
    ssh: value.ssh,
    secrets: {},
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (value.tools) record.tools = value.tools;
  if (value.projectIds && value.projectIds.length > 0) record.projectIds = value.projectIds;
  const written = await writeSharedRecord(record, env);
  if (!written.ok) return { status: 'error', error: `binding ${index + 1}: ${written.error}` };
  if (existing) await releaseSecrets(store, existing.secrets);
  return { status: 'imported' };
};

export const importDbTransfer = async (input: {
  scope: DbTransferScope;
  data: unknown;
  directory?: string | null;
  conflict?: DbTransferConflict | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<DbImportResult> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const conflict = input.conflict ?? 'skip';
  const payload = transferDataSchema.safeParse(input.data);
  if (!payload.success) return { ok: false, error: 'The import data must be an object or array' };
  const mismatch = scopeMismatch(payload.data, input.scope);
  if (mismatch) return { ok: false, error: mismatch };
  const extracted = entriesOf(payload.data);
  if (!extracted.ok) return extracted;
  if (extracted.entries.length > MAX_ENTRIES) return { ok: false, error: 'The import contains too many bindings' };
  let directory = '';
  if (input.scope === 'project') {
    if (!isString(input.directory) || input.directory.trim() === '') {
      return { ok: false, error: 'A project directory is required' };
    }
    if (!path.isAbsolute(input.directory) || isVirtualProjectDirectory(input.directory)) {
      return { ok: false, error: 'Node and isolated space projects are not supported' };
    }
    const resolved = await resolveProjectRoot(input.directory);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    if (isVirtualProjectDirectory(resolved.path)) {
      return { ok: false, error: 'Node and isolated space projects are not supported' };
    }
    directory = resolved.path;
  }
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (let index = 0; index < extracted.entries.length; index += 1) {
    const entry = extracted.entries[index];
    const outcome = input.scope === 'shared'
      ? await importSharedEntry({ entry, index, conflict, env, store })
      : await importProjectEntry({ entry, index, directory, conflict, env, store });
    if (outcome.status === 'imported') imported += 1;
    else if (outcome.status === 'skipped') skipped += 1;
    else if ('error' in outcome) errors.push(outcome.error);
  }
  return { ok: true, imported, skipped, errors };
};
