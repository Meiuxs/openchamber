import { scrubText } from './scrub.js';
import { sslCertificateFieldsOf } from './ssl.js';
import path from 'node:path';

import { isString } from '../shared/guards.js';
import {
  deleteBinding,
  deleteSharedEnable,
  listBindings,
  listSharedEnables,
  newBindingId,
  readBinding,
  readSharedRecord,
  writeBinding,
  writeSharedEnable,
} from './bindings.js';
import { isVirtualProjectDirectory } from './gateway-availability.js';
import { resolveProjectRoot } from './project-directory.js';
import { copySecretRefs } from './shared-secret-copy.js';
import {
  dbSecretStore,
  listProjectState,
  localViewOf,
  rollbackSecrets,
  toolsViewOf,
  unreferencedSecrets,
} from './service.js';
import type {
  DbBindingRecord,
  DbBindingView,
  DbSharedEnableRecord,
} from './types.js';

const ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

type TransferDirectoryResult =
  | { ok: true; path: string }
  | { ok: false; code: 'invalid' | 'not_found'; error: string };

const transferDirectoryOf = async (directory: string): Promise<TransferDirectoryResult> => {
  if (!isString(directory) || !path.isAbsolute(directory)) {
    return { ok: false, code: 'invalid', error: 'An absolute project directory is required' };
  }
  if (isVirtualProjectDirectory(directory)) {
    return { ok: false, code: 'invalid', error: 'Node and isolated space projects are not supported' };
  }
  const resolved = await resolveProjectRoot(directory);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.error === 'The project directory does not exist' ? 'not_found' : 'invalid',
      error: resolved.error,
    };
  }
  if (isVirtualProjectDirectory(resolved.path)) {
    return { ok: false, code: 'invalid', error: 'Node and isolated space projects are not supported' };
  }
  return { ok: true, path: resolved.path };
};

type CopyBindingFailure = { ok: false; code: 'invalid' | 'not_found' | 'conflict'; error: string };

export const copyBindingToProject = async (input: {
  fromDirectory: string;
  bindingId: string;
  toDirectory: string;
  newAlias?: string | undefined;
  overwrite?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<{ ok: true; binding: DbBindingView } | CopyBindingFailure> => {
  const env = input.env ?? process.env;
  const store = dbSecretStore(env);
  const from = await transferDirectoryOf(input.fromDirectory);
  if (!from.ok) return from;
  const to = await transferDirectoryOf(input.toDirectory);
  if (!to.ok) return to;
  const rawAlias = input.newAlias?.trim().toLowerCase() ?? '';
  if (rawAlias !== '' && !ALIAS_RE.test(rawAlias)) {
    return { ok: false, code: 'invalid', error: 'A database binding needs a valid name' };
  }
  const local = await readBinding(from.path, input.bindingId);
  const enable = local ? null : (await listSharedEnables(from.path)).enables.find((entry) => entry.id === input.bindingId) ?? null;
  if (!local && !enable) return { ok: false, code: 'not_found', error: 'That database binding does not exist' };

  if (enable) {
    if (rawAlias !== '' && rawAlias !== enable.sharedSlug) {
      return { ok: false, code: 'invalid', error: 'Shared database copies keep their shared name' };
    }
    const definition = await readSharedRecord(enable.sharedSlug, env);
    if (!definition) return { ok: false, code: 'not_found', error: 'That shared database does not exist' };
    const targetAlias = enable.sharedSlug;
    const targetLocalList = await listBindings(to.path);
    const targetEnableList = await listSharedEnables(to.path);
    const targetLocal = targetLocalList.bindings.find((binding) => binding.alias === targetAlias) ?? null;
    const targetEnable = targetEnableList.enables.find((entry) => entry.sharedSlug === targetAlias) ?? null;
    const sameSource = to.path === from.path && targetEnable?.id === enable.id;
    if (sameSource) {
      return {
        ok: false,
        code: input.overwrite === true ? 'invalid' : 'conflict',
        error: input.overwrite === true
          ? 'The source shared binding cannot be overwritten'
          : 'Another database binding already uses this name',
      };
    }
    if ((targetLocal || targetEnable) && input.overwrite !== true) {
      return { ok: false, code: 'conflict', error: 'Another database binding already uses this name' };
    }
    const now = new Date().toISOString();
    const record: DbSharedEnableRecord = {
      version: 2,
      id: newBindingId(),
      sharedSlug: targetAlias,
      readonly: enable.readonly,
      dbhubVersion: enable.dbhubVersion,
      createdAt: now,
      updatedAt: now,
    };
    if (enable.disabled !== undefined) record.disabled = enable.disabled;
    if (enable.maxRows !== undefined) record.maxRows = enable.maxRows;
    if (enable.queryTimeout !== undefined) record.queryTimeout = enable.queryTimeout;
    const removedLocal = targetLocal ? await deleteBinding(to.path, targetLocal.id) : null;
    if (removedLocal && !removedLocal.ok) return { ok: false, code: 'invalid', error: removedLocal.error };
    const removedEnable = targetEnable ? await deleteSharedEnable(to.path, targetEnable.id) : null;
    if (removedEnable && !removedEnable.ok) {
      if (targetLocal) await writeBinding(to.path, targetLocal).catch(() => undefined);
      return { ok: false, code: 'invalid', error: removedEnable.error };
    }
    const written = await writeSharedEnable(to.path, record);
    if (!written.ok) {
      if (targetLocal) await writeBinding(to.path, targetLocal).catch(() => undefined);
      if (targetEnable) await writeSharedEnable(to.path, targetEnable).catch(() => undefined);
      return { ok: false, code: 'invalid', error: written.error };
    }
    if (targetLocal) {
      await rollbackSecrets(store, [targetLocal.secrets.dsn, targetLocal.secrets.sshPassword, targetLocal.secrets.sshPassphrase]
        .filter((ref): ref is string => Boolean(ref)));
    }
    const state = await listProjectState(to.path, env);
    const view = state.bindings.find((binding) => binding.id === record.id);
    if (!view) return { ok: false, code: 'invalid', error: 'Could not read back the shared database binding' };
    return { ok: true, binding: view };
  }

  if (!local) return { ok: false, code: 'not_found', error: 'That database binding does not exist' };
  const targetAlias = rawAlias !== '' ? rawAlias : local.alias;
  const sameSource = to.path === from.path && targetAlias === local.alias;
  if (sameSource) {
    return {
      ok: false,
      code: input.overwrite === true ? 'invalid' : 'conflict',
      error: input.overwrite === true
        ? 'The source database binding cannot be overwritten'
        : 'Another database binding already uses this name',
    };
  }
  const targetLocal = (await listBindings(to.path)).bindings.find((binding) => binding.alias === targetAlias) ?? null;
  const targetEnable = (await listSharedEnables(to.path)).enables.find((entry) => entry.sharedSlug === targetAlias) ?? null;
  if ((targetLocal || targetEnable) && input.overwrite !== true) {
    return { ok: false, code: 'conflict', error: 'Another database binding already uses this name' };
  }
  const createdRefs: string[] = [];
  try {
    const copiedSecrets = await copySecretRefs(store, local.secrets, createdRefs);
    const now = new Date().toISOString();
    const record: DbBindingRecord = {
      version: 2,
      id: newBindingId(),
      alias: targetAlias,
      engine: local.engine,
      host: local.host,
      port: local.port,
      database: local.database,
      username: local.username,
      sslMode: local.sslMode,
      ...sslCertificateFieldsOf(local),
      readonly: local.readonly,
      dbhubVersion: local.dbhubVersion,
      maxRows: local.maxRows,
      queryTimeout: local.queryTimeout,
      ssh: local.ssh,
      ...toolsViewOf(local.tools),
      secrets: copiedSecrets,
      createdAt: now,
      updatedAt: now,
    };
    const removedLocal = targetLocal ? await deleteBinding(to.path, targetLocal.id) : null;
    if (removedLocal && !removedLocal.ok) {
      await rollbackSecrets(store, createdRefs);
      return { ok: false, code: 'invalid', error: removedLocal.error };
    }
    const removedEnable = targetEnable ? await deleteSharedEnable(to.path, targetEnable.id) : null;
    if (removedEnable && !removedEnable.ok) {
      if (targetLocal) await writeBinding(to.path, targetLocal).catch(() => undefined);
      await rollbackSecrets(store, createdRefs);
      return { ok: false, code: 'invalid', error: removedEnable.error };
    }
    const written = await writeBinding(to.path, record);
    if (!written.ok) {
      if (targetLocal) await writeBinding(to.path, targetLocal).catch(() => undefined);
      if (targetEnable) await writeSharedEnable(to.path, targetEnable).catch(() => undefined);
      await rollbackSecrets(store, createdRefs);
      return { ok: false, code: 'invalid', error: written.error };
    }
    if (targetLocal) {
      await rollbackSecrets(store, unreferencedSecrets(
        [targetLocal.secrets.dsn, targetLocal.secrets.sshPassword, targetLocal.secrets.sshPassphrase],
        record.secrets,
      ));
    }
    return { ok: true, binding: await localViewOf(record, store) };
  } catch (error) {
    await rollbackSecrets(store, createdRefs);
    return { ok: false, code: 'invalid', error: scrubText(error instanceof Error ? error.message : String(error)) };
  }
};
