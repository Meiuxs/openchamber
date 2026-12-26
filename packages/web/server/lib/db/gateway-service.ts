import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { isString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { classifySql, sqlSummary } from './classifier.js';
import { runConfigure, type ConfigureDeps } from './configure.js';
import { executeDbTool } from './executor.js';
import { scrubText } from './scrub.js';
import { readDbhubOptions } from './options.js';
import { effectiveBindingIdOf } from './binding-selection.js';
import { listProjectState, resolveBindingForSession } from './service.js';
import { dbhubDataDirOf, readSessionSelection } from './session-selection.js';
import {
  DEFAULT_MAX_ROWS,
  type DbGatewayApproval,
  type DbStatementResult,
  type ResolvedDbBinding,
} from './types.js';

const executeArgsSchema = z.object({
  source: z.string().optional(),
  sql: z.string(),
  maxRows: z.number().int().min(0).optional(),
  export: z.enum(['csv', 'json']).optional(),
});

type ExecuteArgs = z.infer<typeof executeArgsSchema>;

const searchArgsSchema = z.object({
  source: z.string().optional(),
  object_type: z.string().min(1),
  pattern: z.string().optional(),
  schema: z.string().optional(),
  table: z.string().optional(),
  detail_level: z.string().optional(),
  limit: z.number().int().min(1).max(1000).optional(),
});

const approvalInputSchema = z.object({
  token: z.string().min(1),
  approved: z.boolean().optional(),
  reason: z.string().optional(),
});

const gatewaySettingsSchema = z.object({
  defaultMaxRows: z.json().optional(),
  exportDir: z.json().optional(),
  announceAccessPolicy: z.json().optional(),
}).passthrough();

const maxRowsSettingSchema = z.union([
  z.number().int().min(0),
  z.string().regex(/^\d+$/).transform((value) => Number.parseInt(value.trim(), 10)),
]);

type PendingApproval =
  | {
    kind: 'execute_sql';
    token: string;
    tool: 'dbhub_execute_sql';
    args: ExecuteArgs;
    sessionId: string;
    directory: string;
    bindingId: string;
    bindingRevision: string | null;
    source: string | null;
    expiresAt: number;
  }
  | {
    kind: 'configure_scan';
    token: string;
    sessionId: string;
    directory: string;
    args: JsonObject;
    expiresAt: number;
  }
  | {
    kind: 'configure_overwrite';
    token: string;
    sessionId: string;
    directory: string;
    args: JsonObject;
    bindingId: string;
    bindingRevision: string | null;
    expiresAt: number;
  };

export interface GatewayToolRequest {
  tool: string;
  args: JsonObject;
  sessionID: string;
  messageID?: string;
  callID?: string;
}

export interface GatewayToolOutcome {
  status?: 'approval_required';
  ok?: boolean;
  data?: JsonValue;
  code?: string;
  message?: string;
  token?: string;
  approval?: DbGatewayApproval;
}

export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;

export interface DbhubGatewayServiceDeps {
  resolveSessionDirectory: (sessionID: string) => Promise<string | null>;
  readSettings: () => Promise<GatewaySettings | null> | GatewaySettings | null;
  env?: NodeJS.ProcessEnv | undefined;
  configureDeps?: ConfigureDeps | undefined;
}

const APPROVAL_TTL_MS = 2 * 60 * 1000;
const MAX_SQL_SUMMARY = 48;
const MAX_SQL_BYTES = 64 * 1024;

const errorOutcome = (code: string, message: string): GatewayToolOutcome => ({ ok: false, code, message });

const numberSetting = (value: JsonValue | undefined, fallback: number): number => {
  const parsed = maxRowsSettingSchema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
};

const effectiveMaxRowsOf = (
  args: ExecuteArgs,
  binding: ResolvedDbBinding,
  settings: GatewaySettings | null,
): number | null | undefined => {
  if (args.maxRows !== undefined) return args.maxRows;
  if (args.export) return undefined;
  if (binding.maxRows !== null && binding.maxRows !== undefined) return binding.maxRows;
  return numberSetting(settings?.defaultMaxRows, DEFAULT_MAX_ROWS);
};

const endpointOf = (binding: ResolvedDbBinding): string => {
  if (binding.engine === 'sqlite') return 'sqlite file';
  return `${binding.host}:${binding.port}/${binding.database}`;
};

const secretsOf = (binding: ResolvedDbBinding | null): string[] => {
  if (!binding) return [];
  const values = [binding.username, binding.password, binding.ssh?.password, binding.ssh?.passphrase];
  return values.filter((value): value is string => isString(value) && value.length > 0);
};

const scrubbed = (binding: ResolvedDbBinding | null, text: string): string => scrubText(text, secretsOf(binding));

const statementJsonOf = (statement: DbStatementResult): JsonObject => {
  const item: JsonObject = { rows: statement.rows, count: statement.count };
  if (statement.sql !== undefined) item.sql = statement.sql;
  if (statement.truncated === true) item.truncated = true;
  if (statement.shown !== undefined) item.shown = statement.shown;
  return item;
};

const resolveInputOf = (directory: string, sessionId: string, source: string | null, env: NodeJS.ProcessEnv | undefined): Parameters<typeof resolveBindingForSession>[0] => {
  const input: Parameters<typeof resolveBindingForSession>[0] = { directory, sessionId, source };
  if (env) input.env = env;
  return input;
};

export const createDbhubGatewayService = (deps: DbhubGatewayServiceDeps) => {
  const pendingApprovals = new Map<string, PendingApproval>();
  const env = deps.env;
  const configureDeps = deps.configureDeps;
  const dataDir = dbhubDataDirOf(env);

  const readSettingsNow = async (): Promise<GatewaySettings | null> => {
    try {
      const parsed = gatewaySettingsSchema.safeParse(await Promise.resolve(deps.readSettings()));
      const options = await readDbhubOptions(env);
      return {
        defaultMaxRows: parsed.success && parsed.data.defaultMaxRows !== undefined ? parsed.data.defaultMaxRows : options.defaultMaxRows,
        exportDir: parsed.success && parsed.data.exportDir !== undefined ? parsed.data.exportDir : options.exportDir,
        announceAccessPolicy: parsed.success && parsed.data.announceAccessPolicy !== undefined ? parsed.data.announceAccessPolicy : options.announceAccessPolicy,
      };
    } catch {
      return null;
    }
  };

  const sweepApprovals = () => {
    const now = Date.now();
    for (const [token, pending] of pendingApprovals) {
      if (pending.expiresAt <= now) pendingApprovals.delete(token);
    }
  };

  const directoryOfSession = async (sessionId: string): Promise<string | null> => {
    try {
      const directory = await deps.resolveSessionDirectory(sessionId);
      return isString(directory) && directory.trim() !== '' ? directory : null;
    } catch {
      return null;
    }
  };

  const handleListSources = async (request: GatewayToolRequest, directory: string): Promise<GatewayToolOutcome> => {
    const state = await listProjectState(directory, env);
    const selected = await readSessionSelection(dataDir, request.sessionID);
    const activeId = effectiveBindingIdOf(state.bindings, state.primaryId, selected);
    const sources = state.bindings.map((binding) => {
      const source: JsonObject = {
        source: binding.id,
        alias: binding.alias,
        engine: binding.engine,
        endpoint: binding.engine === 'sqlite' ? 'sqlite file' : `${binding.host}:${binding.port}/${binding.database}`,
        readonly: binding.readonly,
        ssh: Boolean(binding.ssh),
        shared: Boolean(binding.sharedSlug),
        status: binding.status,
      };
      if (binding.id === activeId) source.active = true;
      return source;
    });
    return { ok: true, data: { currentSessionSource: activeId, sources } };
  };

  const executeOnBinding = async (input: {
    binding: ResolvedDbBinding;
    readonly: boolean;
    tool: 'execute_sql' | 'search_objects';
    args: JsonObject;
    maxRows?: number | null | undefined;
    exportKind?: 'csv' | 'json' | null | undefined;
    timeoutMs?: number;
  }): Promise<GatewayToolOutcome> => {
    const settings = await readSettingsNow();
    const exportDirSetting = settings?.exportDir;
    const exportDir = isString(exportDirSetting) && exportDirSetting.trim() ? exportDirSetting.trim() : null;
    const timeoutMs = input.timeoutMs ?? Math.min(300_000, Math.max(1_000, input.binding.queryTimeout * 1000 + 30_000));
    const result = await executeDbTool({
      binding: input.binding,
      readonlyOverride: input.readonly,
      tool: input.tool,
      arguments: input.args,
      maxRows: input.maxRows ?? null,
      export: input.exportKind ?? null,
      exportDir,
      timeoutMs,
    });
    if (!result.ok) {
      let message = scrubbed(input.binding, result.error);
      if (result.code === 'READONLY_VIOLATION' || /read-only/i.test(message)) {
        message += '\nThis database binding is read-only. Ask the user to turn read-only off in OpenChamber database settings; do not retry through other tools, scripts or command-line clients.';
      }
      return errorOutcome(result.code ?? result.kind, message);
    }
    if (result.exported) {
      return { ok: true, data: { exported: result.exported, statements: [] } };
    }
    const data: JsonObject = { statements: result.statements.map(statementJsonOf) };
    if (result.messages && result.messages.length > 0) data.messages = result.messages;
    return { ok: true, data };
  };

  const handleExecuteSql = async (request: GatewayToolRequest, directory: string): Promise<GatewayToolOutcome> => {
    const parsedArgs = executeArgsSchema.safeParse(request.args);
    if (!parsedArgs.success) return errorOutcome('request', parsedArgs.error.issues[0]?.message ?? 'Invalid database arguments');
    const args = parsedArgs.data;
    if (args.sql.trim() === '') return errorOutcome('request', 'SQL is required');
    if (Buffer.byteLength(args.sql, 'utf8') > MAX_SQL_BYTES) return errorOutcome('request', 'SQL is too large');
    const source = args.source?.trim() ? args.source.trim() : null;
    const resolved = await resolveBindingForSession(resolveInputOf(directory, request.sessionID, source, env));
    if (!resolved.ok) return errorOutcome(resolved.code, resolved.message);
    const binding = resolved.binding;
    const kind = classifySql(args.sql);
    const settings = await readSettingsNow();
    const effectiveMaxRows = effectiveMaxRowsOf(args, binding, settings);
    if (binding.readonly || kind === 'read') {
      return await executeOnBinding({
        binding,
        readonly: true,
        tool: 'execute_sql',
        args: { sql: args.sql },
        maxRows: effectiveMaxRows,
        exportKind: args.export ?? null,
      });
    }
    sweepApprovals();
    const token = randomBytes(24).toString('base64url');
    const pendingArgs: ExecuteArgs = { ...args };
    if (source) pendingArgs.source = source;
    const pending: PendingApproval = {
      kind: 'execute_sql',
      token,
      tool: 'dbhub_execute_sql',
      args: pendingArgs,
      sessionId: request.sessionID,
      directory,
      bindingId: binding.bindingId,
      bindingRevision: binding.revision ?? null,
      source,
      expiresAt: Date.now() + APPROVAL_TTL_MS,
    };
    pendingApprovals.set(token, pending);
    const summary = sqlSummary(args.sql, MAX_SQL_SUMMARY);
    const resources = [scrubbed(binding, `write ${binding.alias} (${binding.engine}) ${endpointOf(binding)}: ${summary}`)];
    return {
      status: 'approval_required',
      token,
      approval: { action: 'dbhub_execute_sql', resources },
    };
  };

  const handleSearchObjects = async (request: GatewayToolRequest, directory: string): Promise<GatewayToolOutcome> => {
    const parsedArgs = searchArgsSchema.safeParse(request.args);
    if (!parsedArgs.success) return errorOutcome('request', parsedArgs.error.issues[0]?.message ?? 'Invalid object search arguments');
    const args = parsedArgs.data;
    const source = args.source?.trim() ? args.source.trim() : null;
    const resolved = await resolveBindingForSession(resolveInputOf(directory, request.sessionID, source, env));
    if (!resolved.ok) return errorOutcome(resolved.code, resolved.message);
    const forwarded: JsonObject = { object_type: args.object_type };
    if (args.pattern !== undefined) forwarded.pattern = args.pattern;
    if (args.schema !== undefined) forwarded.schema = args.schema;
    if (args.table !== undefined) forwarded.table = args.table;
    if (args.detail_level !== undefined) forwarded.detail_level = args.detail_level;
    if (args.limit !== undefined) forwarded.limit = args.limit;
    return await executeOnBinding({
      binding: resolved.binding,
      readonly: true,
      tool: 'search_objects',
      args: forwarded,
      maxRows: undefined,
      exportKind: null,
    });
  };

  const handleConfigure = async (args: JsonObject, request: GatewayToolRequest, directory: string): Promise<GatewayToolOutcome> => {
    const result = await runConfigure(args, { directory, env, deps: configureDeps });
    if (result.status === 'done') return result.outcome;
    sweepApprovals();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + APPROVAL_TTL_MS;
    if (result.kind === 'scan') {
      pendingApprovals.set(token, {
        kind: 'configure_scan',
        token,
        sessionId: request.sessionID,
        directory,
        args: result.args,
        expiresAt,
      });
    } else {
      if (result.bindingId === undefined) return errorOutcome('request', 'Could not identify the database binding to overwrite');
      pendingApprovals.set(token, {
        kind: 'configure_overwrite',
        token,
        sessionId: request.sessionID,
        directory,
        args: result.args,
        bindingId: result.bindingId,
        bindingRevision: result.bindingRevision ?? null,
        expiresAt,
      });
    }
    return { status: 'approval_required', token, approval: { action: 'dbhub_configure', resources: result.resources } };
  };

  const handleToolCall = async (request: GatewayToolRequest): Promise<GatewayToolOutcome> => {
    if (!isString(request.tool) || request.tool.trim() === '') return errorOutcome('request', 'A database tool name is required');
    if (!isString(request.sessionID) || request.sessionID.trim() === '') {
      return errorOutcome('request', 'A session is required to use database tools');
    }
    const directory = await directoryOfSession(request.sessionID);
    if (!directory) return errorOutcome('session_not_found', 'Could not determine the current project for this session');
    if (request.tool === 'dbhub_list_sources') return await handleListSources(request, directory);
    if (request.tool === 'dbhub_execute_sql') return await handleExecuteSql(request, directory);
    if (request.tool === 'dbhub_search_objects') return await handleSearchObjects(request, directory);
    if (request.tool === 'dbhub_configure') return await handleConfigure(request.args, request, directory);
    return errorOutcome('unknown_tool', `Unsupported database tool: ${request.tool}`);
  };

  const handleApproval = async (input: { token?: string | undefined; approved?: boolean | undefined; reason?: string | undefined }): Promise<GatewayToolOutcome> => {
    const parsed = approvalInputSchema.safeParse(input);
    if (!parsed.success) return errorOutcome('request', 'An approval token is required');
    const { token, approved, reason: rawReason } = parsed.data;
    sweepApprovals();
    const pending = pendingApprovals.get(token);
    pendingApprovals.delete(token);
    if (!pending) return errorOutcome('approval_expired', 'The approval expired; ask the model to try again');
    if (approved !== true) {
      const unavailable = rawReason === 'unavailable';
      if (pending.kind === 'execute_sql') {
        return errorOutcome(
          unavailable ? 'write_approval_unavailable' : 'write_denied',
          unavailable
            ? 'This session cannot show an approval prompt, so the database write was not sent. Do not retry through another route; tell the user why it was not approved.'
            : 'The database write was not approved. Do not retry through another route; ask the user how to proceed.',
        );
      }
      return errorOutcome(
        unavailable ? 'configure_approval_unavailable' : 'configure_denied',
        unavailable
          ? 'This session cannot show an approval prompt, so the database configuration action was not run. Do not retry through another route; tell the user why it was not approved.'
          : 'The database configuration action was not approved. Do not retry through another route; ask the user how to proceed.',
      );
    }
    const directory = await directoryOfSession(pending.sessionId);
    if (!directory || directory !== pending.directory) return errorOutcome('session_changed', 'The session project changed before approval completed');
    if (pending.kind === 'configure_scan') {
      const resumed = await runConfigure(pending.args, {
        directory,
        env,
        deps: configureDeps,
        approvalGranted: 'scan',
      });
      return resumed.status === 'done' ? resumed.outcome : errorOutcome('configure_failed', 'The configuration scan could not be completed');
    }
    if (pending.kind === 'configure_overwrite') {
      const resumeInput: Parameters<typeof runConfigure>[1] = {
        directory,
        env,
        deps: configureDeps,
        approvalGranted: 'overwrite',
        expectedBindingId: pending.bindingId,
      };
      if (pending.bindingRevision !== null) resumeInput.expectedBindingRevision = pending.bindingRevision;
      const resumed = await runConfigure(pending.args, resumeInput);
      return resumed.status === 'done' ? resumed.outcome : errorOutcome('configure_failed', 'The database configuration update could not be completed');
    }
    const resolved = await resolveBindingForSession(resolveInputOf(directory, pending.sessionId, pending.source, env));
    if (!resolved.ok) return errorOutcome(resolved.code, resolved.message);
    if (resolved.binding.bindingId !== pending.bindingId) return errorOutcome('binding_changed', 'The database binding changed before approval completed');
    if ((resolved.binding.revision ?? null) !== pending.bindingRevision) return errorOutcome('binding_changed', 'The database binding changed before approval completed');
    if (resolved.binding.readonly) return errorOutcome('binding_changed', 'The database binding is now read-only; the write was not sent');
    if (classifySql(pending.args.sql) !== 'write') return errorOutcome('binding_changed', 'The approved statement is no longer a write statement; try again');
    const settings = await readSettingsNow();
    return await executeOnBinding({
      binding: resolved.binding,
      readonly: false,
      tool: 'execute_sql',
      args: { sql: pending.args.sql },
      maxRows: effectiveMaxRowsOf(pending.args, resolved.binding, settings),
      exportKind: pending.args.export ?? null,
    });
  };

  return {
    handleToolCall,
    handleApproval,
    clearApprovals: () => pendingApprovals.clear(),
  };
};

export type DbhubGatewayService = ReturnType<typeof createDbhubGatewayService>;
