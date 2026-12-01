import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { packageSpecFor, runDbhubSession } from './dbhub-session.js';

/** Body of POST /api/db/test: the exact TOML the binding would save. */
export interface DbProbeFields {
  toml?: unknown;
  dbhubVersion?: unknown;
}

export interface DbProbeOk {
  ok: true;
  detail: string;
}

export interface DbProbeError {
  ok: false;
  error: string;
}

export type DbProbeResult = DbProbeOk | DbProbeError;

const PROBE_TIMEOUT_MS = 45_000;
const MAX_TOML_BYTES = 8 * 1024;
const MAX_STDOUT_BYTES = 256 * 1024;

/**
 * Boot a one-shot dbhub stdio process against the candidate TOML and run the
 * MCP initialize + tools/list handshake. Nothing is persisted: the TOML goes to
 * a temp directory that is removed on every exit path, and the process is
 * killed as soon as the handshake answers or the timeout fires.
 *
 * The probe deliberately loads the same `--config` file the saved entry will
 * use, so a config shape dbhub no longer accepts fails here instead of only
 * failing after the binding is saved.
 */
export const probeDbhubConnection = async (body: DbProbeFields): Promise<DbProbeResult> => {
  const toml = typeof body.toml === 'string' ? body.toml : '';
  if (!toml.trim()) return { ok: false, error: 'A dbhub.toml payload is required' };
  if (Buffer.byteLength(toml, 'utf8') > MAX_TOML_BYTES) return { ok: false, error: 'dbhub.toml payload is too large' };

  const requestedVersion = typeof body.dbhubVersion === 'string' ? body.dbhubVersion : '';
  const version = packageSpecFor(requestedVersion);
  if (!version.ok) return { ok: false, error: version.error };

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openchamber-dbhub-'));
  const configPath = path.join(tempDir, 'dbhub.toml');
  await writeFile(configPath, toml, 'utf8');

  const session = await runDbhubSession(
    {
      configPath,
      packageSpec: version.spec,
      timeoutMs: PROBE_TIMEOUT_MS,
      maxStdoutBytes: MAX_STDOUT_BYTES,
      timeoutMessage: 'Connection test timed out',
      overflowMessage: 'dbhub produced too much output during the handshake',
    },
    async (rpc) => {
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
    },
  );

  await rm(tempDir, { recursive: true, force: true });
  return session.ok ? { ok: true, detail: session.value } : { ok: false, error: session.error };
};
