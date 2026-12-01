import { stat } from 'node:fs/promises';

import { bindingConfigPathOf } from './binding-config.js';
import { packageSpecFor, runDbhubSession } from './dbhub-session.js';

export const MAX_EXECUTE_SQL_BYTES = 64 * 1024;
export const EXECUTE_TIMEOUT_MS = 30_000;
export const EXECUTE_MAX_STDOUT_BYTES = 2 * 1024 * 1024;

const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;
const MAX_ERROR_CHARS = 500;

export interface DbExecuteStatement {
  sql?: string;
  rows: unknown[];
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

export const parseDbExecuteRequest = (
  body: unknown,
): { ok: true; value: DbExecuteRequest } | { ok: false; error: string } => {
  const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {};
  const alias = typeof record.alias === 'string' ? record.alias.trim().toLowerCase() : '';
  if (!ALIAS_SLUG.test(alias)) return { ok: false, error: 'A valid binding name is required' };
  const sql = typeof record.sql === 'string' ? record.sql : '';
  if (sql.trim() === '') return { ok: false, error: 'SQL is required' };
  if (Buffer.byteLength(sql, 'utf8') > MAX_EXECUTE_SQL_BYTES) return { ok: false, error: 'SQL is too large' };
  const dbhubVersion = typeof record.dbhubVersion === 'string' ? record.dbhubVersion.trim() : '';
  const spec = packageSpecFor(dbhubVersion);
  if (!spec.ok) return { ok: false, error: spec.error };
  return { ok: true, value: { alias, sql, dbhubVersion } };
};

const statementsOf = (data: Record<string, unknown>): DbExecuteStatement[] => {
  const statements = Array.isArray(data.statements) ? data.statements : [];
  return statements.map((entry) => {
    const record = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {};
    const rows = Array.isArray(record.rows) ? record.rows : [];
    const count = typeof record.count === 'number' && Number.isFinite(record.count) ? record.count : rows.length;
    const statement: DbExecuteStatement = { rows, count };
    if (typeof record.sql === 'string') statement.sql = record.sql;
    if (record.truncated === true) statement.truncated = true;
    return statement;
  });
};

export const parseDbhubToolEnvelope = (text: string, isError: boolean): DbExecuteResult => {
  const fallback = text.trim().slice(0, MAX_ERROR_CHARS);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const record = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {};
  if (isError || record.success === false) {
    const error = typeof record.error === 'string' && record.error.trim() !== ''
      ? record.error
      : (fallback || 'The SQL statement failed');
    return typeof record.code === 'string'
      ? { ok: false, kind: 'tool', error, code: record.code }
      : { ok: false, kind: 'tool', error };
  }
  if (record.success !== true && !('data' in record)) {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const data = typeof record.data === 'object' && record.data !== null ? record.data as Record<string, unknown> : {};
  const messages = Array.isArray(data.messages)
    ? data.messages.filter((message): message is string => typeof message === 'string')
    : [];
  return messages.length > 0
    ? { ok: true, statements: statementsOf(data), messages }
    : { ok: true, statements: statementsOf(data) };
};

export const executeDbSql = async (input: {
  directory: string;
  alias: string;
  sql: string;
  dbhubVersion: string;
}): Promise<DbExecuteResult> => {
  const configPath = bindingConfigPathOf(input.directory, input.alias);
  if (!configPath) {
    return { ok: false, kind: 'request', error: 'A valid project directory and binding name are required' };
  }
  try {
    await stat(configPath);
  } catch {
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
      const listed = Array.isArray(tools.result?.tools) ? tools.result.tools : [];
      const tool = listed.find((entry): entry is { name: string } => {
        if (typeof entry !== 'object' || entry === null) return false;
        const name = (entry as { name?: unknown }).name;
        return typeof name === 'string' && (name === 'execute_sql' || name.startsWith('execute_sql_'));
      });
      if (!tool) throw new Error('The binding does not expose execute_sql');
      const call = await rpc.request('tools/call', { name: tool.name, arguments: { sql: input.sql } });
      if (call.error) throw new Error(call.error.message ?? 'tools/call failed');
      const result = call.result ?? {};
      const content = Array.isArray(result.content) ? result.content : [];
      const first = typeof content[0] === 'object' && content[0] !== null
        ? content[0] as Record<string, unknown>
        : {};
      return {
        text: typeof first.text === 'string' ? first.text : JSON.stringify(result),
        isError: result.isError === true,
      };
    },
  );

  if (!session.ok) return { ok: false, kind: 'transport', error: session.error };
  return parseDbhubToolEnvelope(session.value.text, session.value.isError);
};
