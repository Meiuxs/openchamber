import { z } from 'zod';
import type { JsonValue } from '@openchamber/sdk';

import {
  DB_ENGINES,
  DB_SSL_MODES,
  type DbBindingInputPayload,
  type DbBindingSpec,
  sshInputOf,
  type DbBindingStatus,
  type DbBindingView,
  type DbSharedView,
} from './dsn';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface SharedEnableUpdateBody {
  dbhubVersion: string;
  readonly?: boolean;
  disabled?: boolean;
}

export interface DbGatewayAvailability {
  available: boolean;
  reason?: string;
}

export interface DbDirectoryState {
  bindings: DbBindingView[];
  primaryId: string | null;
  sharedBySlug: Record<string, DbSharedView>;
  sharedProblems: string[];
  migrationProblems?: string[];
  gateway?: DbGatewayAvailability;
}

const toolsSchema = z.object({
  explainSql: z.boolean().optional(),
  healthCheck: z.boolean().optional(),
});

const sshSchema = z.object({
  host: z.string(),
  port: z.number(),
  user: z.string(),
  auth: z.enum(['key', 'password', 'agent']),
  keyPath: z.string().optional(),
  proxyJump: z.string().optional(),
  hostKeyFingerprint: z.string().optional(),
});

const engineSchema = z.enum(DB_ENGINES);
const sslModeSchema = z.enum(DB_SSL_MODES);
const statusSchema = z.enum([
  'ready',
  'missingSecret',
  'definitionMissing',
  'outOfScope',
  'disabled',
  'unsupportedRuntime',
]);

const bindingViewSchema = z.object({
  id: z.string(),
  alias: z.string(),
  engine: engineSchema,
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  sslMode: sslModeSchema,
  sslRootCert: z.string().optional(),
  sslCert: z.string().optional(),
  sslKey: z.string().optional(),
  readonly: z.boolean(),
  dbhubVersion: z.string(),
  maxRows: z.number().nullable(),
  queryTimeout: z.number(),
  ssh: sshSchema.nullable(),
  tools: toolsSchema.optional(),
  hasPassword: z.boolean(),
  hasSshPassword: z.boolean(),
  hasSshPassphrase: z.boolean(),
  sharedSlug: z.string().nullable(),
  disabled: z.boolean(),
  status: statusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const sharedViewSchema = z.object({
  slug: z.string().optional(),
  alias: z.string(),
  engine: engineSchema,
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  sslMode: sslModeSchema,
  sslRootCert: z.string().optional(),
  sslCert: z.string().optional(),
  sslKey: z.string().optional(),
  readonly: z.boolean().optional().default(true),
  maxRows: z.number().nullable().optional().default(null),
  queryTimeout: z.number().optional().default(60),
  ssh: sshSchema.nullable().optional().default(null),
  tools: toolsSchema.optional(),
  hasPassword: z.boolean().optional().default(false),
  hasSshPassword: z.boolean().optional().default(false),
  hasSshPassphrase: z.boolean().optional().default(false),
  projectIds: z.array(z.string()).optional(),
  status: z.enum(['ready', 'missingSecret']).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const problemsSchema = z.array(z.unknown()).transform((entries) => entries.map((entry) => {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    const record = entry as Record<string, unknown>;
    if (typeof record.error === 'string') return record.error;
    if (typeof record.message === 'string') return record.message;
    if (typeof record.alias === 'string') return record.alias;
  }
  return String(entry);
}));

const gatewaySchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
});

const statePayloadSchema = z.object({
  ok: z.literal(true),
  bindings: z.array(bindingViewSchema),
  primaryId: z.string().nullable().optional().default(null),
  sharedBySlug: z.record(z.string(), sharedViewSchema).optional().default({}),
  sharedProblems: problemsSchema.optional().default([]),
  migrationProblems: problemsSchema.optional().default([]),
  gateway: gatewaySchema.optional().default({ available: true }),
});

const sharedListPayloadSchema = z.object({
  ok: z.literal(true),
  definitions: z.array(sharedViewSchema),
  problems: problemsSchema.optional().default([]),
});

const mutationPayloadSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  binding: bindingViewSchema.optional(),
  definition: sharedViewSchema.optional(),
  removed: z.boolean().optional(),
  bindingId: z.string().nullable().optional(),
  created: z.boolean().optional(),
});

export const parseDbStatePayload = (payload: unknown): DbDirectoryState | null => {
  const parsed = statePayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const sharedBySlug: Record<string, DbSharedView> = {};
  for (const [slug, view] of Object.entries(parsed.data.sharedBySlug)) {
    sharedBySlug[slug] = { ...view, slug: view.slug ?? view.alias };
  }
  return {
    bindings: parsed.data.bindings,
    primaryId: parsed.data.primaryId,
    sharedBySlug,
    sharedProblems: parsed.data.sharedProblems,
    migrationProblems: parsed.data.migrationProblems,
    gateway: parsed.data.gateway,
  };
};

export const parseSharedListPayload = (payload: unknown): { definitions: DbSharedView[]; problems: string[] } | null => {
  const parsed = sharedListPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  return {
    definitions: parsed.data.definitions.map((view) => ({ ...view, slug: view.slug ?? view.alias })),
    problems: parsed.data.problems,
  };
};

export const errorTextOf = (response: Response, payload: unknown): string => {
  if (payload && typeof payload === 'object') {
    const error = (payload as Record<string, unknown>).error;
    if (typeof error === 'string' && error.trim() !== '') return error;
  }
  return `HTTP ${response.status}`;
};

const directoryHeaders = (directory: string | null, json = false): Headers => {
  const headers = new Headers();
  if (json) headers.set('Content-Type', 'application/json');
  if (directory) headers.set('x-opencode-directory', directory);
  return headers;
};

export const requestDbState = async (fetchImpl: FetchLike, directory: string): Promise<DbDirectoryState> => {
  const response = await fetchImpl('/api/db/v2/state', { headers: directoryHeaders(directory) });
  const payload = await response.json().catch(() => null);
  const state = parseDbStatePayload(payload);
  if (!response.ok || !state) throw new Error(errorTextOf(response, payload));
  return state;
};

export const requestSharedList = async (
  fetchImpl: FetchLike,
): Promise<{ definitions: DbSharedView[]; problems: string[] }> => {
  const response = await fetchImpl('/api/db/v2/shared');
  const payload = await response.json().catch(() => null);
  const list = parseSharedListPayload(payload);
  if (!response.ok || !list) throw new Error(errorTextOf(response, payload));
  return list;
};

export const requestSessionSelection = async (
  fetchImpl: FetchLike,
  directory: string | null,
  sessionId: string,
): Promise<string | null> => {
  const query = encodeURIComponent(sessionId);
  const response = await fetchImpl(`/api/db/v2/session-selection?sessionId=${query}`, {
    headers: directoryHeaders(directory),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || typeof payload !== 'object' || (payload as { ok?: unknown }).ok !== true) {
    throw new Error(errorTextOf(response, payload));
  }
  const bindingId = (payload as { bindingId?: unknown }).bindingId;
  return typeof bindingId === 'string' && bindingId.trim() !== '' ? bindingId : null;
};

export const saveSessionSelection = async (
  fetchImpl: FetchLike,
  directory: string | null,
  sessionId: string,
  bindingId: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl('/api/db/v2/session-selection', {
      method: 'PUT',
      headers: directoryHeaders(directory, true),
      body: JSON.stringify({ sessionId, bindingId }),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const savePrimaryRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  bindingId: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl('/api/db/v2/primary', {
      method: 'PUT',
      headers: directoryHeaders(directory, true),
      body: JSON.stringify({ bindingId }),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const bindingInputPayloadOf = (spec: DbBindingSpec): DbBindingInputPayload => {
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
    dbhubVersion: spec.dbhubVersion.trim(),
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

export const saveBindingRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  input: { id: string | null; payload: DbBindingInputPayload },
): Promise<{ ok: true; binding: DbBindingView | null } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl(
      input.id ? `/api/db/v2/bindings/${encodeURIComponent(input.id)}` : '/api/db/v2/bindings',
      {
        method: input.id ? 'PUT' : 'POST',
        headers: directoryHeaders(directory, true),
        body: JSON.stringify(input.payload),
      },
    );
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, binding: parsed.data.binding ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const enableSharedBindingRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  input: { sharedSlug: string; readonly: boolean; dbhubVersion: string },
): Promise<{ ok: true; binding: DbBindingView | null } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl('/api/db/v2/bindings', {
      method: 'POST',
      headers: directoryHeaders(directory, true),
      body: JSON.stringify(input),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, binding: parsed.data.binding ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const updateSharedEnableRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  binding: Pick<DbBindingView, 'id' | 'dbhubVersion'>,
  input: { readonly?: boolean; disabled?: boolean },
): Promise<{ ok: true; binding: DbBindingView | null } | { ok: false; error: string }> => {
  try {
    const body: SharedEnableUpdateBody = { dbhubVersion: binding.dbhubVersion };
    if (input.readonly !== undefined) body.readonly = input.readonly;
    if (input.disabled !== undefined) body.disabled = input.disabled;
    const response = await fetchImpl(`/api/db/v2/bindings/${encodeURIComponent(binding.id)}`, {
      method: 'PUT',
      headers: directoryHeaders(directory, true),
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, binding: parsed.data.binding ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const shareBindingRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  bindingId: string,
  projectIds?: string[],
): Promise<{ ok: true; created: boolean; binding: DbBindingView | null } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl(`/api/db/v2/bindings/${encodeURIComponent(bindingId)}/save-as-shared`, {
      method: 'POST',
      headers: directoryHeaders(directory, true),
      body: JSON.stringify(projectIds && projectIds.length > 0 ? { projectIds } : {}),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, created: parsed.data.created === true, binding: parsed.data.binding ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const removeBindingRequest = async (
  fetchImpl: FetchLike,
  directory: string,
  bindingId: string,
): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl(`/api/db/v2/bindings/${encodeURIComponent(bindingId)}`, {
      method: 'DELETE',
      headers: directoryHeaders(directory),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, removed: parsed.data.removed !== false };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const deleteSharedRequest = async (
  fetchImpl: FetchLike,
  slug: string,
): Promise<{ ok: true } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl(`/api/db/v2/shared/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const saveSharedRequest = async (
  fetchImpl: FetchLike,
  input: { slug: string | null; payload: unknown },
): Promise<{ ok: true } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl(
      input.slug ? `/api/db/v2/shared/${encodeURIComponent(input.slug)}` : '/api/db/v2/shared',
      {
        method: input.slug ? 'PUT' : 'POST',
        headers: directoryHeaders(null, true),
        body: JSON.stringify(input.payload),
      },
    );
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export type { DbBindingStatus };

export interface DbOptions {
  defaultMaxRows: number;
  exportDir: string;
  announceAccessPolicy: boolean;
}

export type DbSecretStorage = 'system' | 'file';

const dbOptionsSchema = z.object({
  defaultMaxRows: z.number().int().min(0),
  exportDir: z.string(),
  announceAccessPolicy: z.boolean(),
});

const dbOptionsPayloadSchema = z.object({
  ok: z.literal(true),
  options: dbOptionsSchema,
  secretStorage: z.enum(['system', 'file']).optional().default('file'),
});

export const parseDbOptionsPayload = (
  payload: unknown,
): { options: DbOptions; secretStorage: DbSecretStorage } | null => {
  const parsed = dbOptionsPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  return { options: parsed.data.options, secretStorage: parsed.data.secretStorage };
};

export const requestDbOptions = async (
  fetchImpl: FetchLike,
): Promise<{ options: DbOptions; secretStorage: DbSecretStorage }> => {
  const response = await fetchImpl('/api/db/v2/options', { headers: directoryHeaders(null) });
  const payload = await response.json().catch(() => null);
  const parsed = parseDbOptionsPayload(payload);
  if (!response.ok || !parsed) throw new Error(errorTextOf(response, payload));
  return parsed;
};

export const saveDbOptionsRequest = async (
  fetchImpl: FetchLike,
  options: DbOptions,
): Promise<{ ok: true; options: DbOptions; secretStorage: DbSecretStorage } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl('/api/db/v2/options', {
      method: 'PUT',
      headers: directoryHeaders(null, true),
      body: JSON.stringify(options),
    });
    const payload = await response.json().catch(() => null);
    const parsed = parseDbOptionsPayload(payload);
    if (!response.ok || !parsed) return { ok: false, error: errorTextOf(response, payload) };
    return { ok: true, options: parsed.options, secretStorage: parsed.secretStorage };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export type DbRuntimePhase = 'idle' | 'installing' | 'success' | 'failed';

export interface DbRuntimeState {
  phase: DbRuntimePhase;
  version: string;
  source?: string;
  startedAt?: string | number;
  finishedAt?: string | number;
  error?: string;
}

const dbRuntimeTimestampSchema = z.union([z.string(), z.number()]);

const dbRuntimeStateSchema = z.object({
  phase: z.enum(['idle', 'installing', 'success', 'failed']),
  version: z.string(),
  source: z.string().optional(),
  startedAt: dbRuntimeTimestampSchema.optional(),
  finishedAt: dbRuntimeTimestampSchema.optional(),
  error: z.string().optional(),
});

const dbRuntimePayloadSchema = z.object({
  ok: z.literal(true),
  state: dbRuntimeStateSchema,
});

export const parseDbRuntimePayload = (payload: unknown): DbRuntimeState | null => {
  const parsed = dbRuntimePayloadSchema.safeParse(payload);
  return parsed.success ? parsed.data.state : null;
};

export const requestDbRuntime = async (fetchImpl: FetchLike): Promise<DbRuntimeState> => {
  const response = await fetchImpl('/api/db/v2/runtime', { headers: directoryHeaders(null) });
  const payload = await response.json().catch(() => null);
  const state = parseDbRuntimePayload(payload);
  if (!response.ok || !state) throw new Error(errorTextOf(response, payload));
  return state;
};

export const requestDbRuntimeInstall = async (
  fetchImpl: FetchLike,
  input: { registry?: 'npmmirror' } = {},
): Promise<{ ok: true; state: DbRuntimeState } | { ok: false; error: string }> => {
  try {
    const body = input.registry ? { registry: input.registry } : {};
    const response = await fetchImpl('/api/db/v2/runtime/install', {
      method: 'POST',
      headers: directoryHeaders(null, true),
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    const state = parseDbRuntimePayload(payload);
    if (!response.ok || !state) return { ok: false, error: errorTextOf(response, payload) };
    return { ok: true, state };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export interface DbTransferData {
  version: 1;
  exportedAt: string;
  scope: 'project' | 'shared';
  bindings: unknown[];
}

export interface DbImportOutcome {
  imported: number;
  skipped: number;
  errors: string[];
}

const exportPayloadSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    version: z.literal(1),
    exportedAt: z.string(),
    scope: z.enum(['project', 'shared']),
    bindings: z.array(z.unknown()),
  }).passthrough(),
});

export const parseDbExportPayload = (payload: JsonValue): DbTransferData | null => {
  const parsed = exportPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  return {
    version: parsed.data.data.version,
    exportedAt: parsed.data.data.exportedAt,
    scope: parsed.data.data.scope,
    bindings: parsed.data.data.bindings,
  };
};

export const requestDbExport = async (
  fetchImpl: FetchLike,
  scope: 'project' | 'shared',
  directory: string | null = null,
): Promise<DbTransferData> => {
  const response = await fetchImpl(`/api/db/v2/export?scope=${scope}`, {
    headers: directoryHeaders(scope === 'project' ? directory : null),
  });
  const payload = await response.json().catch(() => null);
  const data = parseDbExportPayload(payload);
  if (!response.ok || !data) throw new Error(errorTextOf(response, payload));
  return data;
};

interface DbImportRequestBody {
  scope: 'project' | 'shared';
  data: unknown;
  conflict?: 'skip' | 'replace';
}

export const importDbTransferRequest = async (
  fetchImpl: FetchLike,
  input: {
    scope: 'project' | 'shared';
    data: unknown;
    conflict?: 'skip' | 'replace';
    directory?: string | null;
  },
): Promise<({ ok: true } & DbImportOutcome) | { ok: false; error: string }> => {
  try {
    const body: DbImportRequestBody = { scope: input.scope, data: input.data };
    if (input.conflict) body.conflict = input.conflict;
    const response = await fetchImpl('/api/db/v2/import', {
      method: 'POST',
      headers: directoryHeaders(input.scope === 'project' ? (input.directory ?? null) : null, true),
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    const parsed = z.object({
      ok: z.literal(true),
      imported: z.number().int().min(0),
      skipped: z.number().int().min(0),
      errors: z.array(z.string()).optional().default([]),
    }).safeParse(payload);
    if (!response.ok || !parsed.success) return { ok: false, error: errorTextOf(response, payload) };
    return {
      ok: true,
      imported: parsed.data.imported,
      skipped: parsed.data.skipped,
      errors: parsed.data.errors,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

export const copyBindingRequest = async (
  fetchImpl: FetchLike,
  input: {
    fromDirectory: string;
    bindingId: string;
    toDirectory: string;
    newAlias?: string;
    overwrite?: boolean;
  },
): Promise<{ ok: true; binding: DbBindingView | null } | { ok: false; error: string }> => {
  try {
    const response = await fetchImpl('/api/db/v2/transfer/copy', {
      method: 'POST',
      headers: directoryHeaders(input.fromDirectory, true),
      body: JSON.stringify(input),
    });
    const payload = await response.json().catch(() => null);
    const parsed = mutationPayloadSchema.safeParse(payload);
    if (!response.ok || !parsed.success || parsed.data.ok !== true) {
      return { ok: false, error: errorTextOf(response, payload) };
    }
    return { ok: true, binding: parsed.data.binding ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};
