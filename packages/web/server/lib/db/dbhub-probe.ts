import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { packageSpecFor, runDbhubSession, type DbhubRpc } from './dbhub-session.js';

export const dbProbeFieldsSchema = z.object({
  toml: z.string().optional(),
  dbhubVersion: z.string().optional(),
});

export type DbProbeFields = z.infer<typeof dbProbeFieldsSchema>;

export type DbProbeFailureKind = 'config' | 'connection' | 'startup' | 'timeout';

export interface DbProbeOk {
  ok: true;
  detail: string;
}

export interface DbProbeError {
  ok: false;
  kind: DbProbeFailureKind;
  error: string;
}

export type DbProbeResult = DbProbeOk | DbProbeError;

const PROBE_TIMEOUT_MS = 45_000;
const MAX_TOML_BYTES = 8 * 1024;
const MAX_STDOUT_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MESSAGE = 'Connection test timed out';

const CONNECTION_PATTERN = /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|getaddrinfo|Failed to connect|Access denied|authentication|Unknown database|does not exist|FATAL|SSL|certificate/i;
const STARTUP_PATTERN = /could not (?:start|locate) npx|\bnpm\s+(?:error|ERR!)\b|\bnpx\b.*(?:ENOENT|EACCES|not found)|\bENOENT\b|\bEACCES\b/i;
const TIMEOUT_PATTERN = /timed out|did not answer in time/i;

export const classifyDbhubFailure = (
  error: string,
  timeoutMessage: string = PROBE_TIMEOUT_MESSAGE,
): DbProbeFailureKind => {
  const text = error.trim();
  if (text !== '' && text === timeoutMessage.trim()) return 'timeout';
  if (STARTUP_PATTERN.test(text)) return 'startup';
  if (CONNECTION_PATTERN.test(text)) return 'connection';
  if (TIMEOUT_PATTERN.test(text)) return 'timeout';
  return 'startup';
};

const handshakeOf = async (rpc: DbhubRpc): Promise<string> => {
  const initialized = await rpc.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'openchamber-db-test', version: '0.0.0' },
  });
  if (initialized.error) throw new Error(initialized.error.message ?? 'initialize failed');
  rpc.notify('notifications/initialized');
  const tools = await rpc.request('tools/list', {});
  if (tools.error) throw new Error(tools.error.message ?? 'tools/list failed');
  const initResultSchema = z.object({
    serverInfo: z.object({ name: z.string().optional(), version: z.string().optional() }).optional(),
  });
  const parsedInfo = initResultSchema.safeParse(initialized.result);
  const server = parsedInfo.success ? parsedInfo.data.serverInfo ?? {} : {};
  return server.version ? `${server.name ?? 'dbhub'} ${server.version}` : (server.name ?? 'dbhub');
};

export interface DbProbeConfigInput {
  configPath: string;
  dbhubVersion: string;
  timeoutMs?: number;
}

export const probeDbhubConfigPath = async (input: DbProbeConfigInput): Promise<DbProbeResult> => {
  const version = packageSpecFor(input.dbhubVersion);
  if (!version.ok) return { ok: false, kind: 'config', error: version.error };

  const session = await runDbhubSession(
    {
      configPath: input.configPath,
      packageSpec: version.spec,
      timeoutMs: input.timeoutMs ?? PROBE_TIMEOUT_MS,
      maxStdoutBytes: MAX_STDOUT_BYTES,
      timeoutMessage: PROBE_TIMEOUT_MESSAGE,
      overflowMessage: 'dbhub produced too much output during the handshake',
    },
    handshakeOf,
  );

  if (session.ok) return { ok: true, detail: session.value };
  return { ok: false, kind: classifyDbhubFailure(session.error), error: session.error };
};

export const probeDbhubConnection = async (fields: DbProbeFields): Promise<DbProbeResult> => {
  const toml = fields.toml ?? '';
  if (!toml.trim()) return { ok: false, kind: 'config', error: 'A dbhub.toml payload is required' };
  if (Buffer.byteLength(toml, 'utf8') > MAX_TOML_BYTES) {
    return { ok: false, kind: 'config', error: 'dbhub.toml payload is too large' };
  }

  const requestedVersion = fields.dbhubVersion ?? '';
  const version = packageSpecFor(requestedVersion);
  if (!version.ok) return { ok: false, kind: 'config', error: version.error };

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openchamber-dbhub-'));
  const configPath = path.join(tempDir, 'dbhub.toml');
  try {
    await writeFile(configPath, toml, 'utf8');
    return await probeDbhubConfigPath({ configPath, dbhubVersion: requestedVersion });
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
};
