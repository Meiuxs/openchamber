import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import type { JsonValue } from '../event-stream/contracts.js';
import { getMcpConfig } from '../opencode/mcp.js';
import { bindingConfigPathOf } from './binding-config.js';
import { sharedDirectoryOf } from './shared-bindings.js';
import { packageSpecFor, runDbhubSession } from './dbhub-session.js';

export const MAX_EXECUTE_SQL_BYTES = 64 * 1024;
export const EXECUTE_TIMEOUT_MS = 30_000;
export const EXECUTE_MAX_STDOUT_BYTES = 2 * 1024 * 1024;

const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;
const MAX_ERROR_CHARS = 500;

export interface DbExecuteStatement {
  sql?: string;
  rows: JsonValue[];
  count: number;
  truncated?: boolean;
}

export type DbExecuteResult =
  | { ok: true; statements: DbExecuteStatement[]; messages?: string[] }
  | { ok: false; kind: 'request' | 'tool' | 'transport'; error: string; code?: string };

export interface DbExecuteRequest {
  alias: string;
  sql: string;
  dbhubVersion: string;
}

const executeRequestSchema = z.object({
  alias: z.string(),
  sql: z.string(),
  dbhubVersion: z.string().optional(),
});

const statementSchema = z.object({
  sql: z.string().optional(),
  rows: z.array(z.json()).optional(),
  count: z.number().optional(),
  truncated: z.boolean().optional(),
});

const dataSchema = z.object({
  statements: z.array(statementSchema).optional(),
  messages: z.array(z.string()).optional(),
});

const toolEnvelopeSchema = z.object({
  success: z.boolean().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  data: dataSchema.nullish(),
});

const toolsListSchema = z.object({
  tools: z.array(z.object({ name: z.string() })).optional(),
});

const toolCallSchema = z.object({
  content: z.array(z.object({ text: z.string().optional() })).optional(),
  isError: z.boolean().optional(),
});

export const parseDbExecuteRequest = (
  body: JsonValue,
): { ok: true; value: DbExecuteRequest } | { ok: false; error: string } => {
  const parsed = executeRequestSchema.safeParse(body);
  if (!parsed.success) return { ok: false, error: 'A valid binding name and SQL are required' };
  const alias = parsed.data.alias.trim().toLowerCase();
  if (!ALIAS_SLUG.test(alias)) return { ok: false, error: 'A valid binding name is required' };
  const sql = parsed.data.sql;
  if (sql.trim() === '') return { ok: false, error: 'SQL is required' };
  if (Buffer.byteLength(sql, 'utf8') > MAX_EXECUTE_SQL_BYTES) return { ok: false, error: 'SQL is too large' };
  const dbhubVersion = (parsed.data.dbhubVersion ?? '').trim();
  const spec = packageSpecFor(dbhubVersion);
  if (!spec.ok) return { ok: false, error: spec.error };
  return { ok: true, value: { alias, sql, dbhubVersion } };
};

const statementsOf = (entries: z.infer<typeof statementSchema>[]): DbExecuteStatement[] =>
  entries.map((entry) => {
    const rows = entry.rows ?? [];
    const count = entry.count !== undefined && Number.isFinite(entry.count) ? entry.count : rows.length;
    const statement: DbExecuteStatement = { rows, count };
    if (entry.sql !== undefined) statement.sql = entry.sql;
    if (entry.truncated === true) statement.truncated = true;
    return statement;
  });

export const parseDbhubToolEnvelope = (text: string, isError: boolean): DbExecuteResult => {
  const fallback = text.trim().slice(0, MAX_ERROR_CHARS);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const parsed = toolEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const envelope = parsed.data;
  if (isError || envelope.success === false) {
    const error = envelope.error?.trim()
      ? envelope.error.trim().slice(0, MAX_ERROR_CHARS)
      : (fallback || 'The SQL statement failed');
    return envelope.code
      ? { ok: false, kind: 'tool', error, code: envelope.code }
      : { ok: false, kind: 'tool', error };
  }
  if (envelope.success !== true && envelope.data == null) {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const data = envelope.data ?? {};
  const statements = statementsOf(data.statements ?? []);
  const messages = data.messages ?? [];
  return messages.length > 0
    ? { ok: true, statements, messages }
    : { ok: true, statements };
};

const isWithin = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const regularFile = async (candidate: string): Promise<string | null> => {
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return await realpath(candidate);
  } catch {
    return null;
  }
};

const legacyConfigPathOf = async (directory: string, alias: string): Promise<string | null> => {
  const configPath = bindingConfigPathOf(directory, alias);
  if (!configPath) return null;
  const resolved = await regularFile(configPath);
  if (!resolved) return null;
  try {
    const projectRoot = await realpath(directory);
    return isWithin(path.join(projectRoot, '.opencode', 'dbhub'), resolved) ? resolved : null;
  } catch {
    return null;
  }
};

export const dbConfigPathOf = async (directory: string, alias: string): Promise<string | null> => {
  if (!path.isAbsolute(directory)) return null;
  let entry: ReturnType<typeof getMcpConfig>;
  try {
    entry = getMcpConfig(`dbhub-${alias}`, directory);
  } catch {
    return null;
  }
  if (!entry) return legacyConfigPathOf(directory, alias);
  const command = entry.type === 'local' ? entry.command : undefined;
  if (!command || !command.some((part) => part.includes('@bytebase/dbhub'))) return null;
  const at = command.indexOf('--config');
  const candidate = at >= 0 ? command[at + 1] : undefined;
  if (!candidate || !path.isAbsolute(candidate)) return null;
  const resolved = await regularFile(candidate);
  if (!resolved) return null;
  let projectRoot: string;
  try {
    projectRoot = await realpath(directory);
  } catch {
    return null;
  }
  const localRoot = path.join(projectRoot, '.opencode', 'dbhub');
  if (isWithin(localRoot, resolved)) {
    return path.basename(resolved) === `dbhub-${alias}.toml` ? resolved : null;
  }
  const sharedRoot = await realpath(sharedDirectoryOf()).catch(() => path.resolve(sharedDirectoryOf()));
  if (isWithin(sharedRoot, resolved)) {
    const base = path.basename(resolved);
    return base === `${alias}.readonly.toml` || base === `${alias}.readwrite.toml` ? resolved : null;
  }
  return null;
};

export const executeDbSql = async (input: {
  directory: string;
  alias: string;
  sql: string;
  dbhubVersion: string;
}): Promise<DbExecuteResult> => {
  if (!path.isAbsolute(input.directory)) {
    return { ok: false, kind: 'request', error: 'A valid project directory and binding name are required' };
  }
  const configPath = await dbConfigPathOf(input.directory, input.alias);
  if (!configPath) {
    return { ok: false, kind: 'request', error: 'That database binding does not exist' };
  }
  const spec = packageSpecFor(input.dbhubVersion);
  if (!spec.ok) return { ok: false, kind: 'request', error: spec.error };

  const session = await runDbhubSession(
    {
      configPath,
      packageSpec: spec.spec,
      timeoutMs: EXECUTE_TIMEOUT_MS,
      maxStdoutBytes: EXECUTE_MAX_STDOUT_BYTES,
      timeoutMessage: 'SQL execution timed out',
      overflowMessage: 'dbhub produced too much output',
    },
    async (rpc) => {
      const initialized = await rpc.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'openchamber-db-execute', version: '0.0.0' },
      });
      if (initialized.error) throw new Error(initialized.error.message ?? 'initialize failed');
      rpc.notify('notifications/initialized');
      const tools = await rpc.request('tools/list', {});
      if (tools.error) throw new Error(tools.error.message ?? 'tools/list failed');
      const listed = toolsListSchema.safeParse(tools.result);
      const tool = listed.success
        ? listed.data.tools?.find((entry) => entry.name === 'execute_sql' || entry.name.startsWith('execute_sql_'))
        : undefined;
      if (!tool) throw new Error('The binding does not expose execute_sql');
      const call = await rpc.request('tools/call', { name: tool.name, arguments: { sql: input.sql } });
      if (call.error) throw new Error(call.error.message ?? 'tools/call failed');
      const result = toolCallSchema.safeParse(call.result);
      if (!result.success) return { text: '', isError: false };
      const first = result.data.content?.[0];
      return {
        text: first?.text ?? JSON.stringify(result.data),
        isError: result.data.isError === true,
      };
    },
  );

  if (!session.ok) return { ok: false, kind: 'transport', error: session.error };
  return parseDbhubToolEnvelope(session.value.text, session.value.isError);
};
