import path from 'node:path';

import { isString } from '../shared/guards.js';

import { createProjectIdFromPath } from '../projects/project-id.js';
import {
  deleteBinding,
  deleteSharedEnable,
  deleteSharedRecord,
  listBindings,
  listSharedEnables,
  listSharedRecords,
  newBindingId,
  readBinding,
  readPrimaryId,
  readSharedRecord,
  writeBinding,
  writePrimaryId,
  writeSharedEnable,
  writeSharedRecord,
} from './bindings.js';
import { createDbSecretStore, newSecretRef, type DbSecretStore } from './secrets.js';
import { dbhubDataDirOf, readSessionSelection } from './session-selection.js';
import { probeBinding } from './probe.js';
import { normalizeDbhubVersion, assessDbhubVersion } from './runtime.js';
import {
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  MAX_QUERY_TIMEOUT_SECONDS,
  type DbBindingInput,
  type DbBindingRecord,
  type DbBindingStatus,
  type DbBindingView,
  type DbEngine,
  type DbProbeResult,
  type DbSharedEnableRecord,
  type DbSharedInput,
  type DbSharedRecord,
  type DbSharedView,
  type ResolvedDbBinding,
} from './types.js';
import type { DbSshAuthKind } from './types.js';

export interface ResolvedEngineValue {
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: DbBindingRecord['sslMode'];
  ssh: ResolvedDbBinding['ssh'];
}

const secretStores = new Map<string, DbSecretStore>();
const migrationRuns = new Map<string, Promise<void>>();

export const ensureProjectMigrated = async (directory: string, env: NodeJS.ProcessEnv = process.env): Promise<void> => {
  if (!path.isAbsolute(directory)) return;
  const key = `${path.resolve(directory)}|${dbhubDataDirOf(env)}`;
  let run = migrationRuns.get(key);
  if (!run) {
    const migrationInput: Parameters<typeof import('./migration.js').migrateProject>[0] = {
      directory,
      secretStore: dbSecretStore(env),
    };
    if (env) migrationInput.env = env;
    run = import('./migration.js')
      .then((module) => module.migrateProject(migrationInput))
      .then(() => undefined)
      .catch(() => undefined);
    migrationRuns.set(key, run);
  }
  await run;
};

export const dbSecretStore = (env: NodeJS.ProcessEnv = process.env): DbSecretStore => {
  const dir = dbhubDataDirOf(env);
  let store = secretStores.get(dir);
  if (!store) {
    store = createDbSecretStore({ dataDir: dir, env });
    secretStores.set(dir, store);
  }
  return store;
};

const projectIdOf = (directory: string): string => createProjectIdFromPath(directory);

const inScope = (definition: DbSharedRecord, directory: string): boolean => {
  if (!definition.projectIds || definition.projectIds.length === 0) return true;
  return definition.projectIds.includes(projectIdOf(directory));
};

const sshViewOf = (ssh: DbBindingRecord['ssh']): DbBindingView['ssh'] => {
  if (!ssh) return null;
  const view: NonNullable<DbBindingView['ssh']> = {
    host: ssh.host,
    port: ssh.port,
    user: ssh.user,
    auth: ssh.auth,
  };
  if (ssh.keyPath) view.keyPath = ssh.keyPath;
  if (ssh.proxyJump) view.proxyJump = ssh.proxyJump;
  if (ssh.hostKeyFingerprint) view.hostKeyFingerprint = ssh.hostKeyFingerprint;
  return view;
};

const sshWithSecrets = (ssh: DbBindingRecord['ssh'], password?: string, passphrase?: string): ResolvedDbBinding['ssh'] => {
  if (!ssh) return null;
  const result: NonNullable<ResolvedDbBinding['ssh']> = { ...ssh };
  if (password !== undefined) result.password = password;
  if (passphrase !== undefined) result.passphrase = passphrase;
  return result;
};

const unreferencedSecrets = (refs: ReadonlyArray<string | undefined>, kept: DbBindingRecord['secrets']): string[] => {
  const used = new Set<string>();
  for (const value of Object.values(kept)) if (isString(value)) used.add(value);
  return refs.filter((ref): ref is string => isString(ref) && ref !== '' && !used.has(ref));
};

const secretAvailable = async (store: DbSecretStore, ref: string | undefined): Promise<boolean> => {
  if (!ref) return true;
  try {
    return (await store.get(ref)) !== null;
  } catch {
    return false;
  }
};

const statusOfRecord = async (record: DbBindingRecord, store: DbSecretStore): Promise<DbBindingStatus> => {
  if (record.secrets.dsn && !(await secretAvailable(store, record.secrets.dsn))) return 'missingSecret';
  if (record.secrets.sshPassword && !(await secretAvailable(store, record.secrets.sshPassword))) return 'missingSecret';
  if (record.secrets.sshPassphrase && !(await secretAvailable(store, record.secrets.sshPassphrase))) return 'missingSecret';
  return 'ready';
};

export const localViewOf = async (record: DbBindingRecord, store: DbSecretStore): Promise<DbBindingView> => ({
  id: record.id,
  alias: record.alias,
  engine: record.engine,
  host: record.host,
  port: record.port,
  database: record.database,
  username: record.username,
  sslMode: record.sslMode,
  readonly: record.readonly,
  dbhubVersion: record.dbhubVersion,
  maxRows: record.maxRows,
  queryTimeout: record.queryTimeout,
  ssh: sshViewOf(record.ssh),
  hasPassword: Boolean(record.secrets.dsn),
  hasSshPassword: Boolean(record.secrets.sshPassword),
  hasSshPassphrase: Boolean(record.secrets.sshPassphrase),
  sharedSlug: null,
  disabled: false,
  status: await statusOfRecord(record, store),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

export const sharedViewOf = async (record: DbSharedRecord, _store: DbSecretStore): Promise<DbSharedView> => {
  const view: DbSharedView = {
    slug: record.alias,
    alias: record.alias,
    engine: record.engine,
    host: record.host,
    port: record.port,
    database: record.database,
    username: record.username,
    sslMode: record.sslMode,
    readonly: true,
    maxRows: record.maxRows,
    queryTimeout: record.queryTimeout,
    ssh: sshViewOf(record.ssh),
    hasPassword: Boolean(record.secrets.dsn),
    hasSshPassword: Boolean(record.secrets.sshPassword),
    hasSshPassphrase: Boolean(record.secrets.sshPassphrase),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  if (record.projectIds) view.projectIds = record.projectIds;
  return view;
};

export const listProjectState = async (directory: string, env: NodeJS.ProcessEnv = process.env): Promise<{
  bindings: DbBindingView[];
  primaryId: string | null;
  sharedBySlug: Record<string, DbSharedView>;
  sharedProblems: string[];
}> => {
  const store = dbSecretStore(env);
  const [localResult, enablesResult, sharedResult, primaryId] = await Promise.all([
    listBindings(directory),
    listSharedEnables(directory),
    listSharedRecords(env),
    readPrimaryId(directory),
  ]);
  const sharedBySlug: Record<string, DbSharedView> = {};
  const sharedMap = new Map<string, DbSharedRecord>();
  for (const definition of sharedResult.definitions) {
    sharedMap.set(definition.alias, definition);
    sharedBySlug[definition.alias] = await sharedViewOf(definition, store);
  }
  const bindings: DbBindingView[] = [];
  for (const record of localResult.bindings) bindings.push(await localViewOf(record, store));
  for (const enable of enablesResult.enables) {
    const definition = sharedMap.get(enable.sharedSlug);
    if (!definition) {
      bindings.push({
        id: enable.id,
        alias: enable.sharedSlug,
        engine: 'mysql',
        host: '',
        port: '',
        database: '',
        username: '',
        sslMode: '',
        readonly: enable.readonly,
        dbhubVersion: enable.dbhubVersion,
        maxRows: enable.maxRows ?? null,
        queryTimeout: enable.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_SECONDS,
        ssh: null,
        hasPassword: false,
        hasSshPassword: false,
        hasSshPassphrase: false,
        sharedSlug: enable.sharedSlug,
        disabled: enable.disabled === true,
        status: 'definitionMissing',
        createdAt: enable.createdAt,
        updatedAt: enable.updatedAt,
      });
      continue;
    }
    const passwordOk = await secretAvailable(store, definition.secrets.dsn);
    const scopeOk = inScope(definition, directory);
    const status: DbBindingStatus = enable.disabled === true
      ? 'disabled'
      : !scopeOk
        ? 'outOfScope'
        : !passwordOk
          ? 'missingSecret'
          : 'ready';
    bindings.push({
      id: enable.id,
      alias: definition.alias,
      engine: definition.engine,
      host: definition.host,
      port: definition.port,
      database: definition.database,
      username: definition.username,
      sslMode: definition.sslMode,
      readonly: enable.readonly,
      dbhubVersion: enable.dbhubVersion,
      maxRows: enable.maxRows ?? definition.maxRows,
      queryTimeout: enable.queryTimeout ?? definition.queryTimeout,
      ssh: sshViewOf(definition.ssh),
      hasPassword: Boolean(definition.secrets.dsn),
      hasSshPassword: Boolean(definition.secrets.sshPassword),
      hasSshPassphrase: Boolean(definition.secrets.sshPassphrase),
      sharedSlug: enable.sharedSlug,
      disabled: enable.disabled === true,
      status,
      createdAt: enable.createdAt,
      updatedAt: enable.updatedAt,
    });
  }
  bindings.sort((left, right) => left.alias.localeCompare(right.alias) || left.id.localeCompare(right.id));
  const validPrimary = primaryId && bindings.some((binding) => binding.id === primaryId) ? primaryId : null;
  return {
    bindings,
    primaryId: validPrimary,
    sharedBySlug,
    sharedProblems: [...localResult.problems, ...enablesResult.problems, ...sharedResult.problems],
  };
};

const normalizedInput = (input: DbBindingInput, current?: DbBindingRecord | null) => {
  const version = normalizeDbhubVersion(input.dbhubVersion);
  const assessment = assessDbhubVersion(version, { readonly: input.readonly, ssh: Boolean(input.ssh) });
  if (!assessment.ok) throw new Error(assessment.error ?? 'Unsupported dbhub version');
  return {
    alias: input.alias.trim().toLowerCase(),
    engine: input.engine,
    host: input.host.trim(),
    port: input.port.trim(),
    database: input.database.trim(),
    username: input.username.trim(),
    sslMode: input.sslMode,
    readonly: input.readonly,
    dbhubVersion: version,
    maxRows: input.maxRows === undefined ? (current?.maxRows ?? null) : input.maxRows,
    queryTimeout: input.queryTimeout === undefined
      ? (current?.queryTimeout ?? DEFAULT_QUERY_TIMEOUT_SECONDS)
      : input.queryTimeout,
  };
};

const validateNumbers = (maxRows: number | null | undefined, queryTimeout: number | undefined): string | null => {
  if (maxRows !== undefined && maxRows !== null && (!Number.isInteger(maxRows) || maxRows < 0)) return 'maxRows must be a non-negative integer';
  if (queryTimeout !== undefined && (!Number.isInteger(queryTimeout) || queryTimeout < 1 || queryTimeout > MAX_QUERY_TIMEOUT_SECONDS)) {
    return `queryTimeout must be between 1 and ${MAX_QUERY_TIMEOUT_SECONDS}`;
  }
  return null;
};

const sshRecordOf = async (
  input: DbBindingInput,
  store: DbSecretStore,
  existingRefs: DbBindingRecord['secrets'],
  createdRefs: string[],
): Promise<{ ssh: DbBindingRecord['ssh']; refs: DbBindingRecord['secrets'] }> => {
  const refs = { ...existingRefs };
  if (input.ssh === null) {
    delete refs.sshPassword;
    delete refs.sshPassphrase;
    return { ssh: null, refs };
  }
  if (!input.ssh) return { ssh: null, refs };
  const sshInput = input.ssh;
  const auth: DbSshAuthKind = sshInput.auth;
  if (auth === 'password') {
    if (sshInput.password) {
      const ref = newSecretRef();
      await store.set(ref, sshInput.password);
      createdRefs.push(ref);
      refs.sshPassword = ref;
    }
  } else {
    delete refs.sshPassword;
  }
  if (sshInput.passphrase) {
    const ref = newSecretRef();
    await store.set(ref, sshInput.passphrase);
    createdRefs.push(ref);
    refs.sshPassphrase = ref;
  }
  const ssh: NonNullable<DbBindingRecord['ssh']> = {
    host: sshInput.host.trim(),
    port: sshInput.port ?? 22,
    user: sshInput.user.trim(),
    auth,
  };
  if (sshInput.keyPath) ssh.keyPath = sshInput.keyPath.trim();
  if (sshInput.proxyJump) ssh.proxyJump = sshInput.proxyJump.trim();
  if (sshInput.hostKeyFingerprint) ssh.hostKeyFingerprint = sshInput.hostKeyFingerprint.trim();
  return { ssh, refs };
};

const rollbackSecrets = async (store: DbSecretStore, refs: readonly string[]): Promise<void> => {
  for (const ref of refs) await store.delete(ref).catch(() => undefined);
};

export const saveProjectBinding = async (input: {
  directory: string;
  id?: string | null;
  input: DbBindingInput;
  env?: NodeJS.ProcessEnv | undefined;
  dropPassword?: boolean | undefined;
}): Promise<{ ok: true; binding: DbBindingView } | { ok: false; error: string }> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const numberProblem = validateNumbers(input.input.maxRows, input.input.queryTimeout);
  if (numberProblem) return { ok: false, error: numberProblem };
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(input.input.alias.trim().toLowerCase())) {
    return { ok: false, error: 'A database binding needs a valid name' };
  }
  const current = input.id ? await readBinding(input.directory, input.id) : null;
  if (input.id && !current) return { ok: false, error: 'That database binding does not exist' };
  const normalized = normalizedInput(input.input, current);
  if (normalized.engine === 'sqlite') {
    if (normalized.username) return { ok: false, error: 'SQLite does not use a username' };
    if (normalized.sslMode) return { ok: false, error: 'SQLite does not use SSL' };
  }
  const createdRefs: string[] = [];
  try {
    const refs: DbBindingRecord['secrets'] = { ...(current?.secrets ?? {}) };
    if (input.dropPassword === true) delete refs.dsn;
    if (input.input.password) {
      const ref = newSecretRef();
      await store.set(ref, input.input.password);
      createdRefs.push(ref);
      refs.dsn = ref;
    }
    const sshResult = await sshRecordOf(input.input, store, refs, createdRefs);
    const now = new Date().toISOString();
    const record: DbBindingRecord = {
      version: 2,
      id: current?.id ?? newBindingId(),
      alias: normalized.alias,
      engine: normalized.engine,
      host: normalized.host,
      port: normalized.port,
      database: normalized.database,
      username: normalized.username,
      sslMode: normalized.sslMode,
      readonly: normalized.readonly,
      dbhubVersion: normalized.dbhubVersion,
      maxRows: normalized.maxRows,
      queryTimeout: normalized.queryTimeout,
      ssh: sshResult.ssh,
      secrets: sshResult.refs,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    const existing = await listBindings(input.directory);
    if (existing.bindings.some((binding) => binding.alias === record.alias && binding.id !== record.id)) {
      await rollbackSecrets(store, createdRefs);
      return { ok: false, error: 'Another database binding already uses this name' };
    }
    const written = await writeBinding(input.directory, record);
    if (!written.ok) {
      await rollbackSecrets(store, createdRefs);
      return { ok: false, error: written.error };
    }
    const released = unreferencedSecrets([current?.secrets.dsn, current?.secrets.sshPassword, current?.secrets.sshPassphrase], record.secrets);
    await rollbackSecrets(store, released);
    return { ok: true, binding: await localViewOf(record, store) };
  } catch (error) {
    await rollbackSecrets(store, createdRefs);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const removeProjectBinding = async (input: { directory: string; id: string; env?: NodeJS.ProcessEnv | undefined }): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const local = await readBinding(input.directory, input.id);
  if (local) {
    const removed = await deleteBinding(input.directory, input.id);
    if (!removed.ok) return removed;
    if (removed.removed) {
      await rollbackSecrets(store, [local.secrets.dsn, local.secrets.sshPassword, local.secrets.sshPassphrase].filter((ref): ref is string => Boolean(ref)));
      const primary = await readPrimaryId(input.directory);
      if (primary === input.id) await writePrimaryId(input.directory, null);
    }
    return { ok: true, removed: removed.removed };
  }
  const enable = (await listSharedEnables(input.directory)).enables.find((entry) => entry.id === input.id);
  if (!enable) return { ok: true, removed: false };
  const removed = await deleteSharedEnable(input.directory, input.id);
  if (!removed.ok) return removed;
  if (removed.removed) {
    const primary = await readPrimaryId(input.directory);
    if (primary === input.id) await writePrimaryId(input.directory, null);
  }
  return { ok: true, removed: removed.removed };
};

export const enableSharedInProject = async (input: {
  directory: string;
  sharedSlug: string;
  readonly: boolean;
  dbhubVersion?: string;
  id?: string | null;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<{ ok: true; binding: DbBindingView } | { ok: false; error: string }> => {
  const env = input.env ?? process.env;
  const shared = await readSharedRecord(input.sharedSlug, env);
  if (!shared) return { ok: false, error: 'That shared database does not exist' };
  const existing = (await listSharedEnables(input.directory)).enables.find((entry) => entry.id === input.id);
  const version = normalizeDbhubVersion(input.dbhubVersion);
  const assessment = assessDbhubVersion(version, { readonly: input.readonly, ssh: Boolean(shared.ssh) });
  if (!assessment.ok) return { ok: false, error: assessment.error ?? 'Unsupported dbhub version' };
  const now = new Date().toISOString();
  const record: DbSharedEnableRecord = {
    version: 2,
    id: existing?.id ?? input.id ?? newBindingId(),
    sharedSlug: input.sharedSlug,
    readonly: input.readonly,
    dbhubVersion: version,
    disabled: false,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const written = await writeSharedEnable(input.directory, record);
  if (!written.ok) return { ok: false, error: written.error };
  const state = await listProjectState(input.directory, env);
  const view = state.bindings.find((binding) => binding.id === record.id);
  if (!view) return { ok: false, error: 'Could not read back the shared database pointer' };
  return { ok: true, binding: view };
};

export const saveSharedDefinition = async (input: {
  slug?: string | null;
  input: DbSharedInput;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<{ ok: true; definition: DbSharedView } | { ok: false; error: string }> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const numberProblem = validateNumbers(input.input.maxRows, input.input.queryTimeout);
  if (numberProblem) return { ok: false, error: numberProblem };
  const alias = (input.slug ?? input.input.alias).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(alias)) return { ok: false, error: 'A shared database needs a valid name' };
  const current = await readSharedRecord(alias, env);
  if (input.slug && !current) return { ok: false, error: 'That shared database does not exist' };
  const normalized = normalizedInput(input.input, null);
  if (normalized.engine === 'sqlite') {
    if (normalized.username) return { ok: false, error: 'SQLite does not use a username' };
    if (normalized.sslMode) return { ok: false, error: 'SQLite does not use SSL' };
  }
  const createdRefs: string[] = [];
  try {
    const refs: DbSharedRecord['secrets'] = { ...(current?.secrets ?? {}) };
    if (input.input.password) {
      const ref = newSecretRef();
      await store.set(ref, input.input.password);
      createdRefs.push(ref);
      refs.dsn = ref;
    }
    const sshResult = await sshRecordOf(input.input, store, refs, createdRefs);
    const now = new Date().toISOString();
    const record: DbSharedRecord = {
      version: 2,
      alias,
      engine: normalized.engine,
      host: normalized.host,
      port: normalized.port,
      database: normalized.database,
      username: normalized.username,
      sslMode: normalized.sslMode,
      readonly: true,
      maxRows: normalized.maxRows,
      queryTimeout: normalized.queryTimeout,
      ssh: sshResult.ssh,
      secrets: sshResult.refs,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    if (input.input.projectIds && input.input.projectIds.length > 0) {
      record.projectIds = Array.from(new Set(input.input.projectIds));
    }
    const written = await writeSharedRecord(record, env);
    if (!written.ok) {
      await rollbackSecrets(store, createdRefs);
      return { ok: false, error: written.error };
    }
    const released = unreferencedSecrets([current?.secrets.dsn, current?.secrets.sshPassword, current?.secrets.sshPassphrase], record.secrets);
    await rollbackSecrets(store, released);
    return { ok: true, definition: await sharedViewOf(record, store) };
  } catch (error) {
    await rollbackSecrets(store, createdRefs);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const removeSharedDefinition = async (slug: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  const store = dbSecretStore(env);
  const current = await readSharedRecord(slug, env);
  const removed = await deleteSharedRecord(slug, env);
  if (!removed.ok) return removed;
  if (current && removed.removed) {
    await rollbackSecrets(store, [current.secrets.dsn, current.secrets.sshPassword, current.secrets.sshPassphrase].filter((ref): ref is string => Boolean(ref)));
  }
  return removed;
};

const sameConnection = (left: DbBindingRecord, right: DbSharedRecord): boolean => (
  left.engine === right.engine
  && left.host === right.host
  && left.port === right.port
  && left.database === right.database
  && left.username === right.username
  && left.sslMode === right.sslMode
  && JSON.stringify(left.ssh ?? null) === JSON.stringify(right.ssh ?? null)
);

const secretValueOf = async (store: DbSecretStore, ref: string | undefined): Promise<string | null> => (
  ref ? await store.get(ref).catch(() => null) : null
);

const copySecretRefs = async (store: DbSecretStore, source: DbBindingRecord['secrets'], created: string[]): Promise<DbSharedRecord['secrets']> => {
  const refs: DbSharedRecord['secrets'] = {};
  const dsn = await secretValueOf(store, source.dsn);
  if (source.dsn && dsn !== null) {
    const ref = newSecretRef();
    await store.set(ref, dsn);
    created.push(ref);
    refs.dsn = ref;
  }
  const sshPassword = await secretValueOf(store, source.sshPassword);
  if (source.sshPassword && sshPassword !== null) {
    const ref = newSecretRef();
    await store.set(ref, sshPassword);
    created.push(ref);
    refs.sshPassword = ref;
  }
  const sshPassphrase = await secretValueOf(store, source.sshPassphrase);
  if (source.sshPassphrase && sshPassphrase !== null) {
    const ref = newSecretRef();
    await store.set(ref, sshPassphrase);
    created.push(ref);
    refs.sshPassphrase = ref;
  }
  return refs;
};

export const saveBindingAsShared = async (input: {
  directory: string;
  id: string;
  projectIds?: string[];
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<{ ok: true; definition: DbSharedView; binding: DbBindingView; created: boolean } | { ok: false; error: string }> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const local = await readBinding(input.directory, input.id);
  if (!local) return { ok: false, error: 'That database binding does not exist' };
  let existing = await readSharedRecord(local.alias, env);
  let created = false;
  const createdRefs: string[] = [];
  try {
    if (existing) {
      if (!sameConnection(local, existing)) return { ok: false, error: 'A shared database with this name uses a different connection. Rename the binding first.' };
      const localPassword = await secretValueOf(store, local.secrets.dsn);
      const sharedPassword = await secretValueOf(store, existing.secrets.dsn);
      if (localPassword !== sharedPassword) return { ok: false, error: 'A shared database with this name uses a different connection. Rename the binding first.' };
      const projectId = projectIdOf(input.directory);
      if (existing.projectIds && existing.projectIds.length > 0 && !existing.projectIds.includes(projectId)) {
        return { ok: false, error: 'A shared database with this name exists, but it is not available in this project.' };
      }
    } else {
      const refs = await copySecretRefs(store, local.secrets, createdRefs);
      const now = new Date().toISOString();
      const record: DbSharedRecord = {
        version: 2,
        alias: local.alias,
        engine: local.engine,
        host: local.host,
        port: local.port,
        database: local.database,
        username: local.username,
        sslMode: local.sslMode,
        readonly: true,
        maxRows: local.maxRows,
        queryTimeout: local.queryTimeout,
        ssh: local.ssh,
        secrets: refs,
        createdAt: now,
        updatedAt: now,
      };
      if (input.projectIds && input.projectIds.length > 0) record.projectIds = Array.from(new Set(input.projectIds));
      const written = await writeSharedRecord(record, env);
      if (!written.ok) {
        await rollbackSecrets(store, createdRefs);
        return { ok: false, error: written.error };
      }
      existing = record;
      created = true;
    }
    const now = new Date().toISOString();
    const enable: DbSharedEnableRecord = {
      version: 2,
      id: newBindingId(),
      sharedSlug: existing.alias,
      readonly: local.readonly,
      dbhubVersion: local.dbhubVersion,
      createdAt: now,
      updatedAt: now,
    };
    const previousPrimary = await readPrimaryId(input.directory);
    const removed = await deleteBinding(input.directory, local.id);
    if (!removed.ok) {
      if (created) await deleteSharedRecord(existing.alias, env);
      await rollbackSecrets(store, createdRefs);
      return { ok: false, error: removed.error };
    }
    const writtenEnable = await writeSharedEnable(input.directory, enable);
    if (!writtenEnable.ok) {
      await writeBinding(input.directory, local).catch(() => undefined);
      if (created) await deleteSharedRecord(existing.alias, env);
      await rollbackSecrets(store, createdRefs);
      return { ok: false, error: writtenEnable.error };
    }
    await rollbackSecrets(store, unreferencedSecrets([local.secrets.dsn, local.secrets.sshPassword, local.secrets.sshPassphrase], {}));
    if (previousPrimary === local.id) await writePrimaryId(input.directory, enable.id);
    const state = await listProjectState(input.directory, env);
    const bindingView = state.bindings.find((binding) => binding.id === enable.id);
    if (!bindingView) return { ok: false, error: 'Could not read back the shared database binding' };
    return { ok: true, definition: await sharedViewOf(existing, store), binding: bindingView, created };
  } catch (error) {
    await rollbackSecrets(store, createdRefs);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const probeProjectBinding = async (input: { directory: string; id: string; env?: NodeJS.ProcessEnv | undefined }): Promise<DbProbeResult> => {
  const request: Parameters<typeof resolveBindingForSession>[0] = { directory: input.directory, source: input.id };
  if (input.env) request.env = input.env;
  const resolved = await resolveBindingForSession(request);
  if (!resolved.ok) return { ok: false, kind: 'config', error: resolved.message };
  return await probeBinding({ binding: resolved.binding });
};

export const probeSharedDefinition = async (slug: string, env: NodeJS.ProcessEnv = process.env): Promise<DbProbeResult> => {
  const shared = await readSharedRecord(slug, env);
  if (!shared) return { ok: false, kind: 'config', error: 'That shared database does not exist' };
  const store = dbSecretStore(env);
  const password = shared.secrets.dsn ? await store.get(shared.secrets.dsn).catch(() => null) : '';
  if (shared.secrets.dsn && password === null) return { ok: false, kind: 'config', error: 'The stored password is missing; enter it again' };
  let sshPassword: string | undefined;
  let passphrase: string | undefined;
  if (shared.ssh?.auth === 'password' && shared.secrets.sshPassword) {
    const value = await store.get(shared.secrets.sshPassword).catch(() => null);
    if (!value) return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    sshPassword = value;
  }
  if (shared.secrets.sshPassphrase) {
    const value = await store.get(shared.secrets.sshPassphrase).catch(() => null);
    if (!value) return { ok: false, kind: 'config', error: 'The stored SSH key passphrase is missing; enter it again' };
    passphrase = value;
  }
  const ssh = sshWithSecrets(shared.ssh, sshPassword, passphrase);
  const binding: ResolvedDbBinding = {
    bindingId: `shared:${shared.alias}`,
    alias: shared.alias,
    engine: shared.engine,
    host: shared.host,
    port: shared.port,
    database: shared.database,
    username: shared.username,
    password: password ?? '',
    sslMode: shared.sslMode,
    readonly: true,
    dbhubVersion: '2.2.0',
    maxRows: shared.maxRows,
    queryTimeout: shared.queryTimeout,
    ssh,
    shared: true,
    sharedSlug: shared.alias,
    directory: '',
  };
  return await probeBinding({ binding });
};

export type ResolveBindingResult =
  | { ok: true; binding: ResolvedDbBinding; record?: DbBindingRecord; enable?: DbSharedEnableRecord; shared?: DbSharedRecord }
  | { ok: false; code: string; message: string };

export const resolveBindingForSession = async (input: {
  directory: string;
  sessionId?: string | null;
  source?: string | null;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<ResolveBindingResult> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const state = await listProjectState(input.directory, env);
  let selected = state.bindings.find((binding) => binding.id === input.source || binding.alias === input.source) ?? null;
  if (input.source && !selected) {
    const candidates = state.bindings.map((binding) => binding.alias).join(', ') || '(none)';
    return { ok: false, code: 'source_not_found', message: `No database source matches "${input.source}". Available sources: ${candidates}` };
  }
  if (!selected && !input.source) {
    const sessionSelection = input.sessionId ? await readSessionSelection(dbhubDataDirOf(env), input.sessionId) : null;
    selected = sessionSelection
      ? state.bindings.find((binding) => binding.id === sessionSelection) ?? null
      : null;
    if (!selected && state.primaryId) selected = state.bindings.find((binding) => binding.id === state.primaryId) ?? null;
    if (!selected) selected = state.bindings.find((binding) => binding.status === 'ready') ?? state.bindings[0] ?? null;
  }
  if (!selected) return { ok: false, code: 'source_not_found', message: 'No database binding is configured for this project' };
  if (selected.disabled) return { ok: false, code: 'disabled', message: `Database binding "${selected.alias}" is disabled` };
  if (selected.status === 'definitionMissing') return { ok: false, code: 'definition_missing', message: `The shared definition for "${selected.alias}" is missing` };
  if (selected.status === 'outOfScope') return { ok: false, code: 'out_of_scope', message: `The shared database "${selected.alias}" is outside this project's scope` };
  if (selected.status === 'missingSecret') return { ok: false, code: 'secret_missing', message: `The stored credential for "${selected.alias}" is missing; enter it again` };

  if (selected.sharedSlug) {
    const shared = await readSharedRecord(selected.sharedSlug, env);
    const enable = (await listSharedEnables(input.directory)).enables.find((entry) => entry.id === selected.id);
    if (!shared || !enable) return { ok: false, code: 'definition_missing', message: `The shared definition for "${selected.alias}" is missing` };
    const password = shared.secrets.dsn ? await store.get(shared.secrets.dsn).catch(() => null) : '';
    if (shared.secrets.dsn && password === null) return { ok: false, code: 'secret_missing', message: `The stored credential for "${selected.alias}" is missing; enter it again` };
    let sshValue: ResolvedDbBinding['ssh'] = null;
    if (shared.ssh) {
      let sshPassword: string | undefined;
      let passphrase: string | undefined;
      if (shared.ssh.auth === 'password') {
        if (!shared.secrets.sshPassword) return { ok: false, code: 'secret_missing', message: `The stored SSH password for "${selected.alias}" is missing; enter it again` };
        sshPassword = (await store.get(shared.secrets.sshPassword).catch(() => null)) ?? undefined;
        if (!sshPassword) return { ok: false, code: 'secret_missing', message: `The stored SSH password for "${selected.alias}" is missing; enter it again` };
      }
      if (shared.secrets.sshPassphrase) {
        passphrase = (await store.get(shared.secrets.sshPassphrase).catch(() => null)) ?? undefined;
        if (!passphrase) return { ok: false, code: 'secret_missing', message: `The stored SSH key passphrase for "${selected.alias}" is missing; enter it again` };
      }
      sshValue = sshWithSecrets(shared.ssh, sshPassword, passphrase);
    }
    return {
      ok: true,
      binding: {
        bindingId: enable.id,
        alias: shared.alias,
        engine: shared.engine,
        host: shared.host,
        port: shared.port,
        database: shared.database,
        username: shared.username,
        password: password ?? '',
        sslMode: shared.sslMode,
        readonly: enable.readonly,
        dbhubVersion: enable.dbhubVersion,
        maxRows: enable.maxRows ?? shared.maxRows,
        queryTimeout: enable.queryTimeout ?? shared.queryTimeout,
        ssh: sshValue,
        shared: true,
        sharedSlug: shared.alias,
        directory: input.directory,
      },
      enable,
      shared,
    };
  }

  const record = await readBinding(input.directory, selected.id);
  if (!record) return { ok: false, code: 'source_not_found', message: `Database binding "${selected.alias}" was not found` };
  const password = record.secrets.dsn ? await store.get(record.secrets.dsn).catch(() => null) : '';
  if (record.secrets.dsn && password === null) return { ok: false, code: 'secret_missing', message: `The stored credential for "${record.alias}" is missing; enter it again` };
  let sshValue: ResolvedDbBinding['ssh'] = null;
  if (record.ssh) {
    let sshPassword: string | undefined;
    let passphrase: string | undefined;
    if (record.ssh.auth === 'password') {
      if (!record.secrets.sshPassword) return { ok: false, code: 'secret_missing', message: `The stored SSH password for "${record.alias}" is missing; enter it again` };
      sshPassword = (await store.get(record.secrets.sshPassword).catch(() => null)) ?? undefined;
      if (!sshPassword) return { ok: false, code: 'secret_missing', message: `The stored SSH password for "${record.alias}" is missing; enter it again` };
    }
    if (record.secrets.sshPassphrase) {
      passphrase = (await store.get(record.secrets.sshPassphrase).catch(() => null)) ?? undefined;
      if (!passphrase) return { ok: false, code: 'secret_missing', message: `The stored SSH key passphrase for "${record.alias}" is missing; enter it again` };
    }
    sshValue = sshWithSecrets(record.ssh, sshPassword, passphrase);
  }
  return {
    ok: true,
    binding: {
      bindingId: record.id,
      alias: record.alias,
      engine: record.engine,
      host: record.host,
      port: record.port,
      database: record.database,
      username: record.username,
      password: password ?? '',
      sslMode: record.sslMode,
      readonly: record.readonly,
      dbhubVersion: record.dbhubVersion,
      maxRows: record.maxRows,
      queryTimeout: record.queryTimeout,
      ssh: sshValue,
      shared: false,
      sharedSlug: null,
      directory: input.directory,
    },
    record,
  };
};
