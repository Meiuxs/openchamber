import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { runDbhubSession, type DbhubSessionInput } from './dbhub-session.js';
import { csvOfRows, jsonExportOf, safeExportBase, type ExportStatement } from './export.js';
import type { EnvironmentVariables } from '../environment/variables.js';
import { isRecord, isString } from '../shared/guards.js';
import { isNumber } from '../shared/object-guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { assessDbhubVersion, dbhubPackageSpecOf, normalizeDbhubVersion } from './runtime.js';
import { scrubDbhubOutput, scrubSecrets, scrubText } from './scrub.js';
import { connectionSslIssueOf } from './ssl.js';
import { resolveSshAgentSocket } from './ssh-agent.js';
import {
  DEFAULT_MAX_ROWS,
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  MAX_EXECUTE_SQL_BYTES,
  MAX_LINE_BYTES,
  MAX_RESPONSE_BYTES,
  type DbExecuteResult,
  type DbStatementResult,
  type DbToolExecutionInput,
  type ResolvedDbBinding,
} from './types.js';

export const DBHUB_DSN_ENV = 'OPENCHAMBER_DB_DSN';
export const DBHUB_SSH_PASSWORD_ENV = 'OPENCHAMBER_DB_SSH_PASSWORD';
export const DBHUB_SSH_PASSPHRASE_ENV = 'OPENCHAMBER_DB_SSH_PASSPHRASE';

const MAX_ERROR_CHARS = 500;
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;
const MAX_SEARCH_TEXT_KEYS = ['pattern', 'schema', 'table', 'detail_level'] as const;
const PLACEHOLDER_PATTERN = /\$\{(OPENCHAMBER_DB_[A-Z0-9_]+)\}/g;

export interface BuildDbhubTomlInput {
  binding: ResolvedDbBinding;
  readonly: boolean;
  maxRows: number | null;
  sshAgentSocket?: string | undefined;
}

export interface BuiltDbhubToml {
  toml: string;
  env: EnvironmentVariables;
  secrets: string[];
}

export const defaultMaxRowsOf = (globalDefault?: number | null): number | null => {
  if (globalDefault === undefined) return DEFAULT_MAX_ROWS;
  if (globalDefault === null) return null;
  if (!Number.isInteger(globalDefault) || globalDefault < 0) return DEFAULT_MAX_ROWS;
  return globalDefault > 0 ? globalDefault : null;
};

export const executeMaxRowsOf = (bindingMaxRows: number | null, optionDefault: number | null | undefined): number | null => {
  if (bindingMaxRows !== null) return bindingMaxRows;
  return defaultMaxRowsOf(optionDefault);
};

const dataDirOf = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
};

const encodeUserinfo = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export const buildDbhubDsn = (binding: ResolvedDbBinding): string => {
  if (binding.engine === 'sqlite') {
    const rawPath = (binding.database ?? '').replace(/\\/g, '/');
    const encoded = encodeURI(rawPath)
      .replace(/\?/g, '%3F')
      .replace(/#/g, '%23');
    return `sqlite:///${encoded}`;
  }
  const hasCredentials = binding.username !== '' || binding.password !== '';
  const credentials = hasCredentials
    ? `${encodeUserinfo(binding.username)}:${encodeUserinfo(binding.password)}@`
    : '';
  const host = binding.host.includes(':') && !binding.host.startsWith('[')
    ? `[${binding.host}]`
    : binding.host;
  const port = binding.port ? `:${binding.port}` : '';
  const database = encodeURIComponent(binding.database);
  const query = (binding.engine === 'sqlserver' || binding.engine === 'clickhouse') && binding.sslMode
    ? `?${new URLSearchParams({ sslmode: binding.sslMode }).toString()}`
    : '';
  return `${binding.engine}://${credentials}${host}${port}/${database}${query}`;
};

const tomlString = (value: string): string => JSON.stringify(value);

export const buildDbhubToml = (input: BuildDbhubTomlInput): BuiltDbhubToml => {
  const { binding } = input;
  const dsn = buildDbhubDsn(binding);
  const env: EnvironmentVariables = { [DBHUB_DSN_ENV]: dsn };
  const secrets: string[] = [];
  const pushSecret = (value: string | undefined): void => {
    if (value !== undefined && value.length > 0 && !secrets.includes(value)) secrets.push(value);
  };
  pushSecret(binding.username);
  pushSecret(binding.password);
  if (binding.engine !== 'sqlite' && binding.password !== '') pushSecret(dsn);

  const lines: string[] = [
    '[[sources]]',
    'id = "default"',
    `dsn = "\${${DBHUB_DSN_ENV}}"`,
  ];

  if (binding.engine !== 'sqlite' && binding.sslMode) {
    lines.push(`sslmode = ${tomlString(binding.sslMode)}`);
  }
  if (binding.engine === 'postgresql') {
    if (binding.sslRootCert) lines.push(`sslrootcert = ${tomlString(binding.sslRootCert)}`);
    if (binding.sslCert) lines.push(`sslcert = ${tomlString(binding.sslCert)}`);
    if (binding.sslKey) lines.push(`sslkey = ${tomlString(binding.sslKey)}`);
  }

  const queryTimeout = Number.isInteger(binding.queryTimeout) && binding.queryTimeout > 0
    ? binding.queryTimeout
    : DEFAULT_QUERY_TIMEOUT_SECONDS;
  lines.push(`query_timeout = ${queryTimeout}`);
  lines.push(`connection_timeout = ${Math.min(15, queryTimeout)}`);

  if (binding.ssh) {
    const ssh = binding.ssh;
    lines.push(`ssh_host = ${tomlString(ssh.host)}`);
    lines.push(`ssh_port = ${ssh.port}`);
    lines.push(`ssh_user = ${tomlString(ssh.user)}`);
    if (ssh.auth === 'key') {
      if (ssh.keyPath) lines.push(`ssh_key = ${tomlString(ssh.keyPath)}`);
    } else if (ssh.auth === 'password') {
      lines.push(`ssh_password = "\${${DBHUB_SSH_PASSWORD_ENV}}"`);
      if (ssh.password) env[DBHUB_SSH_PASSWORD_ENV] = ssh.password;
      pushSecret(ssh.password);
    } else if (ssh.auth === 'agent') {
      if (input.sshAgentSocket) lines.push(`ssh_agent = ${tomlString(input.sshAgentSocket)}`);
    }
    if (ssh.passphrase) {
      lines.push(`ssh_passphrase = "\${${DBHUB_SSH_PASSPHRASE_ENV}}"`);
      env[DBHUB_SSH_PASSPHRASE_ENV] = ssh.passphrase;
      pushSecret(ssh.passphrase);
    }
    if (ssh.proxyJump) lines.push(`ssh_proxy_jump = ${tomlString(ssh.proxyJump)}`);
    if (ssh.hostKeyFingerprint) {
      lines.push(`ssh_host_key_fingerprint = ${tomlString(ssh.hostKeyFingerprint)}`);
    }
  }

  lines.push('', '[[tools]]', 'name = "execute_sql"', 'source = "default"');
  lines.push(`readonly = ${input.readonly ? 'true' : 'false'}`);
  if (input.maxRows !== null && Number.isFinite(input.maxRows) && input.maxRows > 0) {
    lines.push(`max_rows = ${Math.floor(input.maxRows)}`);
  }
  lines.push('', '[[tools]]', 'name = "search_objects"', 'source = "default"');
  if (binding.tools?.explainSql === true) {
    lines.push('', '[[tools]]', 'name = "explain_sql"', 'source = "default"');
  }
  if (binding.tools?.healthCheck === true) {
    lines.push('', '[[tools]]', 'name = "health_check"', 'source = "default"');
  }

  return { toml: `${lines.join('\n')}\n`, env, secrets };
};

const missingPlaceholders = (toml: string, env: EnvironmentVariables): string[] => {
  const missing: string[] = [];
  for (const match of toml.matchAll(PLACEHOLDER_PATTERN)) {
    const name = match[1] ?? '';
    if (name !== '' && !(name in env) && !missing.includes(name)) missing.push(name);
  }
  return missing;
};

const sweepStaleTemps = async (dir: string): Promise<void> => {
  try {
    const entries = await readdir(dir);
    const now = Date.now();
    await Promise.all(entries.map(async (name) => {
      if (!name.endsWith('.toml')) return;
      const file = path.join(dir, name);
      try {
        const info = await stat(file);
        if (info.isFile() && now - info.mtimeMs > STALE_TEMP_MS) await rm(file, { force: true });
      } catch {
        return;
      }
    }));
  } catch {
    return;
  }
};

const writeTempToml = async (dir: string, content: string): Promise<string> => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const configPath = path.join(dir, `dbhub-${randomBytes(12).toString('hex')}.toml`);
  await writeFile(configPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return configPath;
};

const removeTempToml = async (file: string): Promise<void> => {
  try {
    await rm(file, { force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    return;
  }
};

export const resolveExportDir = (configured: string | null | undefined): string => {
  const dataDir = dataDirOf();
  const value = configured?.trim() ?? '';
  if (value === '') return path.join(dataDir, 'dbhub-exports');
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return path.isAbsolute(value) ? value : path.resolve(dataDir, value);
};

const timestampOf = (now = new Date()): string =>
  now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

const writeUniqueFile = async (
  dir: string,
  base: string,
  extension: string,
  content: string,
): Promise<string> => {
  await mkdir(dir, { recursive: true });
  for (let index = 1; index < 1000; index += 1) {
    const suffix = index === 1 ? '' : `-${index}`;
    const candidate = path.join(dir, `${base}${suffix}${extension}`);
    try {
      await writeFile(candidate, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      return candidate;
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Could not find an unused export file name');
};

const writeExport = async (input: {
  binding: ResolvedDbBinding;
  statements: DbStatementResult[];
  kind: 'csv' | 'json';
  exportDir: string | null | undefined;
}): Promise<{ ok: true; exported: { rows: number; paths: string[] } } | { ok: false; error: string }> => {
  try {
    const dir = resolveExportDir(input.exportDir);
    const base = `${safeExportBase(input.binding.bindingId)}-${timestampOf()}`;
    const paths: string[] = [];
    let rows = 0;
    for (const statement of input.statements) rows += statement.rows.length;
    if (input.kind === 'json') {
      const exportStatements: ExportStatement[] = input.statements.map((statement) => {
        const entry: ExportStatement = { rows: statement.rows, count: statement.count };
        if (statement.sql !== undefined) entry.sql = statement.sql;
        return entry;
      });
      const content = jsonExportOf({
        source: input.binding.bindingId,
        statements: exportStatements,
        exportedAt: new Date().toISOString(),
      });
      paths.push(await writeUniqueFile(dir, base, '.json', content));
    } else {
      let sequence = 1;
      for (const statement of input.statements) {
        const content = csvOfRows(statement.rows);
        paths.push(await writeUniqueFile(dir, `${base}-${sequence}`, '.csv', content));
        sequence += 1;
      }
    }
    return { ok: true, exported: { rows, paths } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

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

const toolCallSchema = z.object({
  content: z.array(z.object({ type: z.string().optional(), text: z.string().optional() })).optional(),
  isError: z.boolean().optional(),
});

const jsonObjectSchema = z.record(z.string(), z.json());

const initializeResultSchema = z.object({
  serverInfo: z.object({ version: z.string().min(1).optional() }).passthrough().optional(),
  _meta: z.object({ 'io.modelcontextprotocol/serverInfo': z.object({ version: z.string().min(1).optional() }).passthrough().optional() }).passthrough().optional(),
}).passthrough();

export const dbhubVersionFromInitializeResult = (result: JsonValue | undefined): string | undefined => {
  const parsed = initializeResultSchema.safeParse(result);
  if (!parsed.success) return undefined;
  return parsed.data.serverInfo?.version ?? parsed.data._meta?.['io.modelcontextprotocol/serverInfo']?.version;
};

const normalizeRow = (row: JsonValue): JsonObject => {
  const parsed = jsonObjectSchema.safeParse(row);
  return parsed.success ? parsed.data : { value: row };
};

const scrubRowValue = (value: JsonValue, secrets: readonly string[]): JsonValue => {
  if (isString(value)) return scrubSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((entry) => scrubRowValue(entry, secrets));
  const parsed = jsonObjectSchema.safeParse(value);
  if (!parsed.success) return value;
  return scrubRowObject(parsed.data, secrets);
};

const scrubRowObject = (row: JsonObject, secrets: readonly string[]): JsonObject => {
  const result: JsonObject = {};
  for (const [key, entry] of Object.entries(row)) {
    if (entry === undefined) continue;
    result[key] = scrubRowValue(entry, secrets);
  }
  return result;
};

const errorLimit = (text: string): string => text.slice(0, MAX_ERROR_CHARS);

export const parseGatewayToolEnvelope = (
  text: string,
  isError: boolean,
  secrets: readonly string[] = [],
): DbExecuteResult => {
  const fallback = errorLimit(scrubText(text.trim(), secrets));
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
    const rawError = envelope.error?.trim() ?? '';
    const error = rawError !== ''
      ? errorLimit(scrubText(rawError, secrets))
      : (fallback || 'The SQL statement failed');
    const code = envelope.code ? errorLimit(scrubText(envelope.code, secrets)) : '';
    return code !== ''
      ? { ok: false, kind: 'tool', error, code }
      : { ok: false, kind: 'tool', error };
  }
  if (envelope.success !== true && envelope.data == null) {
    return { ok: false, kind: 'tool', error: fallback || 'dbhub returned no result' };
  }
  const data = envelope.data ?? {};
  const statements: DbStatementResult[] = (data.statements ?? []).map((entry) => {
    const rows = (entry.rows ?? []).map((row) => scrubRowObject(normalizeRow(row), secrets));
    const count = entry.count !== undefined && Number.isFinite(entry.count) ? entry.count : rows.length;
    const statement: DbStatementResult = { rows, count, shown: rows.length };
    if (entry.sql !== undefined) statement.sql = scrubSecrets(entry.sql, secrets);
    if (entry.truncated === true) statement.truncated = true;
    return statement;
  });
  const messages = (data.messages ?? [])
    .map((message) => scrubText(message, secrets))
    .filter((message) => message.length > 0);
  return messages.length > 0 ? { ok: true, statements, messages } : { ok: true, statements };
};

const normalizeMaxRows = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
};

const toolArgumentsOf = (
  input: DbToolExecutionInput,
): { ok: true; args: JsonObject } | { ok: false; error: string } => {
  const args = input.arguments ?? {};
  if (input.tool === 'execute_sql') {
    const sql = isString(args.sql) ? args.sql : '';
    if (sql.trim() === '') return { ok: false, error: 'SQL is required' };
    if (Buffer.byteLength(sql, 'utf8') > MAX_EXECUTE_SQL_BYTES) return { ok: false, error: 'SQL is too large' };
    return { ok: true, args: { sql } };
  }
  if (input.tool === 'search_objects') {
    const objectType = isString(args.object_type) ? args.object_type.trim() : '';
    if (objectType === '') return { ok: false, error: 'object_type is required for object search' };
    const forwarded: JsonObject = { object_type: objectType };
    for (const key of MAX_SEARCH_TEXT_KEYS) {
      const value = args[key];
      if (isString(value) && value.trim() !== '') forwarded[key] = value;
    }
    const limit = args.limit;
    if (isNumber(limit) && Number.isInteger(limit) && limit >= 0) forwarded.limit = limit;
    return { ok: true, args: forwarded };
  }
  return { ok: false, error: 'Unsupported database tool' };
};

export const executeDbTool = async (input: DbToolExecutionInput): Promise<DbExecuteResult> => {
  const { binding } = input;
  const readonly = binding.readonly || input.readonlyOverride === true;

  const version = normalizeDbhubVersion(binding.dbhubVersion);
  const assessment = assessDbhubVersion(version, { readonly, ssh: Boolean(binding.ssh) });
  if (!assessment.ok) {
    return { ok: false, kind: 'request', error: assessment.error ?? 'Unsupported dbhub version' };
  }
  const spec = dbhubPackageSpecOf(version);
  if (!spec.ok) return { ok: false, kind: 'request', error: spec.error };

  const sslIssue = connectionSslIssueOf({
    engine: binding.engine,
    sslMode: binding.sslMode,
    sslRootCert: binding.sslRootCert,
    sslCert: binding.sslCert,
    sslKey: binding.sslKey,
  });
  if (sslIssue !== null) return { ok: false, kind: 'request', error: sslIssue };

  if (binding.ssh && binding.ssh.auth === 'key' && !binding.ssh.keyPath) {
    return {
      ok: false,
      kind: 'request',
      error: 'The SSH key path is missing; configure SSH in the database binding',
    };
  }

  let sshAgentSocket: string | undefined;
  if (binding.ssh && binding.ssh.auth === 'agent') {
    const socket = resolveSshAgentSocket();
    if (socket === null) {
      return { ok: false, kind: 'request', error: 'SSH agent is not available on this host; use a private key or an SSH password instead' };
    }
    sshAgentSocket = socket;
  }

  const validatedArgs = toolArgumentsOf(input);
  if (!validatedArgs.ok) return { ok: false, kind: 'request', error: validatedArgs.error };

  const exportKind = input.tool === 'execute_sql' && (input.export === 'csv' || input.export === 'json')
    ? input.export
    : null;
  const explicitMaxRows = input.maxRows !== undefined && input.maxRows !== null;
  const maxRows = exportKind !== null && !explicitMaxRows
    ? null
    : normalizeMaxRows(input.maxRows !== undefined ? input.maxRows : (binding.maxRows ?? null));

  const tomlInput: BuildDbhubTomlInput = { binding, readonly, maxRows };
  if (sshAgentSocket) tomlInput.sshAgentSocket = sshAgentSocket;
  const built = buildDbhubToml(tomlInput);
  const missing = missingPlaceholders(built.toml, built.env);
  if (missing.length > 0) {
    return {
      ok: false,
      kind: 'request',
      error: `The database binding is missing a stored secret (${missing.join(', ')}); enter it again in database settings`,
    };
  }

  const queryTimeout = Number.isInteger(binding.queryTimeout) && binding.queryTimeout > 0
    ? binding.queryTimeout
    : DEFAULT_QUERY_TIMEOUT_SECONDS;
  const timeoutMs = input.timeoutMs ?? (queryTimeout * 1000 + 30_000);
  const tempDir = path.join(dataDirOf(), 'dbhub', 'tmp');
  void sweepStaleTemps(tempDir);

  let configPath: string;
  try {
    configPath = await writeTempToml(tempDir, built.toml);
  } catch (error) {
    return {
      ok: false,
      kind: 'transport',
      error: `Could not prepare the dbhub configuration: ${scrubText(error instanceof Error ? error.message : String(error), built.secrets)}`,
    };
  }

  const sessionInput: DbhubSessionInput = {
    configPath,
    packageSpec: spec.spec,
    timeoutMs,
    maxStdoutBytes: MAX_LINE_BYTES,
    maxTotalBytes: MAX_RESPONSE_BYTES,
    env: built.env,
    timeoutMessage: 'SQL execution timed out',
    overflowMessage: 'dbhub produced too much output',
  };
  if (input.signal) sessionInput.signal = input.signal;

  let reportedDbhubVersion: string | undefined;
  let session: Awaited<ReturnType<typeof runDbhubSession<{ text: string; isError: boolean }>>>;
  try {
    session = await runDbhubSession(
      sessionInput,
      async (rpc) => {
        const initialized = await rpc.request('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'openchamber-dbhub-gateway', version: '0.0.0' },
        });
        if (initialized.error) throw new Error(initialized.error.message ?? 'initialize failed');
        const reportedVersion = dbhubVersionFromInitializeResult(initialized.result);
        if (reportedVersion) reportedDbhubVersion = reportedVersion;
        rpc.notify('notifications/initialized');
        const call = await rpc.request('tools/call', {
          name: input.tool,
          arguments: validatedArgs.args,
        });
        if (call.error) throw new Error(call.error.message ?? 'tools/call failed');
        const parsed = toolCallSchema.safeParse(call.result);
        if (!parsed.success) return { text: '', isError: false };
        const first = parsed.data.content?.[0];
        return {
          text: first?.text ?? JSON.stringify(parsed.data),
          isError: parsed.data.isError === true,
        };
      },
    );
  } finally {
    await removeTempToml(configPath);
  }

  if (!session.ok) {
    if (input.signal?.aborted || session.error === 'aborted') {
      return { ok: false, kind: 'transport', error: 'The database request was cancelled' };
    }
    const error = scrubDbhubOutput(session.error, built.secrets) || 'dbhub failed to start';
    return { ok: false, kind: 'transport', error };
  }

  const parsedResult = parseGatewayToolEnvelope(session.value.text, session.value.isError, built.secrets);
  if (parsedResult.ok && reportedDbhubVersion) parsedResult.dbhubVersion = reportedDbhubVersion;
  if (!parsedResult.ok || exportKind === null) return parsedResult;

  const exported = await writeExport({
    binding,
    statements: parsedResult.statements,
    kind: exportKind,
    exportDir: input.exportDir,
  });
  if (!exported.ok) {
    const failure = errorLimit(`Export failed: ${scrubText(exported.error, built.secrets)}`);
    const messages = parsedResult.messages ? [...parsedResult.messages, failure] : [failure];
    const exportedResult: Extract<DbExecuteResult, { ok: true }> = { ok: true, statements: parsedResult.statements, messages };
    if (reportedDbhubVersion) exportedResult.dbhubVersion = reportedDbhubVersion;
    return exportedResult;
  }
  const result: Extract<DbExecuteResult, { ok: true }> = {
    ok: true,
    statements: [],
    exported: exported.exported,
  };
  if (parsedResult.messages && parsedResult.messages.length > 0) result.messages = parsedResult.messages;
  if (reportedDbhubVersion) result.dbhubVersion = reportedDbhubVersion;
  return result;
};
