import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { packageSpecFor, runDbhubSession, type DbhubRpc } from './dbhub-session.js';

/** Body of POST /api/db/test: the exact TOML the binding would save. */
export interface DbProbeFields {
  toml?: unknown;
  dbhubVersion?: unknown;
}

/**
 * Why a probe failed. Callers show this verbatim-adjacent: a `config` failure
 * means there was nothing to run, `startup` that dbhub never came up, and
 * `connection`/`timeout` that the database itself did not answer.
 */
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
const STARTUP_PATTERN = /could not start npx|could not locate npx|npm (?:error|ERR!)|\bENOENT\b|\bEACCES\b/i;
const TIMEOUT_PATTERN = /timed out|did not answer in time/i;

/**
 * Sort a dbhub failure into the three things a user can act on: the database
 * refused us, dbhub never started, or the probe ran out of time.
 */
export const classifyDbhubFailure = (
  error: string,
  timeoutMessage: string = PROBE_TIMEOUT_MESSAGE,
): DbProbeFailureKind => {
  const text = error.trim();
  if (text !== '' && text === timeoutMessage.trim()) return 'timeout';
  if (CONNECTION_PATTERN.test(text)) return 'connection';
  if (TIMEOUT_PATTERN.test(text)) return 'timeout';
  if (STARTUP_PATTERN.test(text)) return 'startup';
  // An exit we cannot explain is more likely dbhub failing to come up than a
  // database that answered.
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
  /** Absolute path to the config the MCP entry itself will load. */
  configPath: string;
  dbhubVersion: string;
  timeoutMs?: number;
}

/**
 * Boot a one-shot dbhub stdio process against an existing config file and run
 * the MCP initialize + tools/list handshake. dbhub opens its database when it
 * starts, so a completed handshake proves the database answered too.
 */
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

/**
 * Probe a candidate TOML before it is saved. Nothing is persisted: the TOML
 * goes to a temp directory that is removed on every exit path.
 */
export const probeDbhubConnection = async (body: DbProbeFields): Promise<DbProbeResult> => {
  const toml = typeof body.toml === 'string' ? body.toml : '';
  if (!toml.trim()) return { ok: false, kind: 'config', error: 'A dbhub.toml payload is required' };
  if (Buffer.byteLength(toml, 'utf8') > MAX_TOML_BYTES) {
    return { ok: false, kind: 'config', error: 'dbhub.toml payload is too large' };
  }

  const requestedVersion = typeof body.dbhubVersion === 'string' ? body.dbhubVersion : '';
  const version = packageSpecFor(requestedVersion);
  if (!version.ok) return { ok: false, kind: 'config', error: version.error };

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openchamber-dbhub-'));
  const configPath = path.join(tempDir, 'dbhub.toml');
  try {
    await writeFile(configPath, toml, 'utf8');
    return await probeDbhubConfigPath({ configPath, dbhubVersion: requestedVersion });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
};
