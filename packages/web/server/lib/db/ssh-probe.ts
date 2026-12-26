import { access, constants, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { readBinding, readSharedRecord } from './bindings.js';
import { runDbhubSession } from './dbhub-session.js';
import { errorCodeOf } from './db-error.js';
import { buildDbhubToml, type BuiltDbhubToml } from './executor.js';
import { dbhubPackageSpecOf } from './runtime.js';
import { diagnosticTail, scrubText } from './scrub.js';
import { resolveSshAgentSocket } from './ssh-agent.js';
import { dbSecretStore } from './service.js';
import { isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import {
  DBHUB_DEFAULT_VERSION,
  DB_SSH_AUTH_KINDS,
  PROBE_TIMEOUT_SSH_MS,
  type DbEngine,
  type DbSshAuthKind,
  type DbSshConfig,
  type ResolvedDbBinding,
} from './types.js';

export const DEFAULT_SSH_KEY_PATH = '~/.ssh/id_ed25519';
const TCP_CHECK_TIMEOUT_MS = 5_000;
const MAX_ERROR_CHARS = 600;
const PROBE_TIMEOUT_MESSAGE = 'SQL execution timed out';
const PROBE_ABORT_MESSAGE = 'The database request was cancelled';

export type SshProbeLayer = 'ssh' | 'db' | 'unknown';
export type SshProbeKind = 'config' | 'connection' | 'startup' | 'timeout';

export interface SshProbeCheck {
  name: 'key' | 'agent' | 'tcp' | 'tunnel';
  ok: boolean;
  code?: string;
  detail?: string;
}

export interface SshProbeResult {
  ok: boolean;
  detail?: string;
  error?: string;
  kind?: SshProbeKind;
  layer?: SshProbeLayer;
  checks?: SshProbeCheck[];
}

export interface SshProbeInput {
  ssh: DbSshConfig | null | undefined;
  sshPassword?: string | null;
  passphrase?: string | null;
  engine?: DbEngine;
  dbhubVersion?: string;
  timeoutMs?: number;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface ResolvedSshProbeConfig {
  ssh: DbSshConfig;
  keyPath?: string;
  usedDefaultKeyPath: boolean;
  sshPassword?: string;
  passphrase?: string;
}

export type ResolvedSshProbeResult =
  | { ok: true; config: ResolvedSshProbeConfig }
  | { ok: false; kind: 'config'; error: string };

export interface SshKeyResolution {
  keyPath: string;
  usedDefault: boolean;
}

export interface SshProbeTomlInput {
  ssh: DbSshConfig;
  sshPassword?: string;
  passphrase?: string;
  engine?: DbEngine;
  dbhubVersion?: string;
  sshAgentSocket?: string;
}

type ProbeSshBinding = DbSshConfig & { password?: string; passphrase?: string };

const SSH_SIGNATURE = /ssh_|(?:^|[^a-z])ssh(?:[^a-z]|$)|private key|passphrase|proxyjump|proxy jump|host key|host key verification|handshake failed|handshake timeout|publickey|all configured authentication methods failed|authentication methods failed|cannot parse private key|encrypted private key|ssh2|openssh/i;
const DATABASE_SIGNATURE = /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|getaddrinfo|failed to connect|access denied for user|password authentication failed|authentication failed|unknown database|database .* does not exist|FATAL|SSL|certificate|can't connect to mysql|connect ECONNREFUSED|no pg_hba|login failed|too many connections/i;
const TARGET_SIGNATURE = /127\.0\.0\.1:1\b|\bport 1\b/i;

export const classifySshProbeFailure = (text: string): SshProbeLayer => {
  const value = text.trim();
  if (value === '') return 'unknown';
  if (SSH_SIGNATURE.test(value)) return 'ssh';
  if (DATABASE_SIGNATURE.test(value)) return 'db';
  if (TARGET_SIGNATURE.test(value)) return 'db';
  return 'unknown';
};

export const classifySshProbeKind = (text: string): SshProbeKind => {
  const value = text.trim();
  if (value === '') return 'startup';
  if (value === PROBE_TIMEOUT_MESSAGE.trim() || value === PROBE_ABORT_MESSAGE) return 'timeout';
  if (/timed out|did not answer in time|handshake timeout|ETIMEDOUT/i.test(value)) return 'timeout';
  if (/could not (?:start|locate) npx|\bnpm\s+(?:error|ERR!)\b|\bENOENT\b|\bEACCES\b|dbhub exited before answering|exited before answering|could not prepare/i.test(value)) {
    return 'startup';
  }
  return 'connection';
};

export const expandHomePath = (value: string, home: string = os.homedir()): string => {
  const trimmed = value.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(home, trimmed.slice(2));
  return trimmed;
};

export const sshKeyPathOf = (ssh: DbSshConfig, home: string = os.homedir()): SshKeyResolution => {
  const explicit = (ssh.keyPath ?? '').trim();
  if (explicit !== '') return { keyPath: expandHomePath(explicit, home), usedDefault: false };
  return { keyPath: expandHomePath(DEFAULT_SSH_KEY_PATH, home), usedDefault: true };
};

export const sshAgentAvailable = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean => resolveSshAgentSocket(env, platform) !== null;

export const resolveSshProbeConfig = (
  input: SshProbeInput,
): ResolvedSshProbeResult => {
  const ssh = input.ssh;
  if (!ssh) return { ok: false, kind: 'config', error: 'SSH is not enabled for this binding' };
  const host = ssh.host.trim();
  if (host === '') return { ok: false, kind: 'config', error: 'SSH host is required' };
  const user = ssh.user.trim();
  if (user === '') return { ok: false, kind: 'config', error: 'SSH user is required' };
  const port = ssh.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, kind: 'config', error: 'SSH port must be between 1 and 65535' };
  }
  if (!DB_SSH_AUTH_KINDS.some((kind) => kind === ssh.auth)) {
    return { ok: false, kind: 'config', error: 'Unsupported SSH authentication method' };
  }
  const auth: DbSshAuthKind = ssh.auth;
  const base: DbSshConfig = { host, port, user, auth };
  const proxyJump = (ssh.proxyJump ?? '').trim();
  if (proxyJump !== '') base.proxyJump = proxyJump;
  const fingerprint = (ssh.hostKeyFingerprint ?? '').trim();
  if (fingerprint !== '') base.hostKeyFingerprint = fingerprint;

  if (auth === 'key') {
    const resolved = sshKeyPathOf(ssh, input.homeDir ?? os.homedir());
    base.keyPath = resolved.keyPath;
    const config: ResolvedSshProbeConfig = {
      ssh: base,
      keyPath: resolved.keyPath,
      usedDefaultKeyPath: resolved.usedDefault,
    };
    if (input.passphrase) config.passphrase = input.passphrase;
    return { ok: true, config };
  }
  if (auth === 'password') {
    const sshPasswordValue = input.sshPassword ?? '';
    if (sshPasswordValue === '') {
      return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    }
    const explicitKey = (ssh.keyPath ?? '').trim();
    if (explicitKey !== '') base.keyPath = expandHomePath(explicitKey, input.homeDir ?? os.homedir());
    const config: ResolvedSshProbeConfig = {
      ssh: base,
      usedDefaultKeyPath: false,
      sshPassword: sshPasswordValue,
    };
    if (input.passphrase) config.passphrase = input.passphrase;
    return { ok: true, config };
  }
  const config: ResolvedSshProbeConfig = {
    ssh: base,
    usedDefaultKeyPath: false,
  };
  if (input.passphrase) config.passphrase = input.passphrase;
  return { ok: true, config };
};

const checkKeyReadable = async (keyPath: string): Promise<SshProbeCheck> => {
  try {
    await access(keyPath, constants.R_OK);
    return { name: 'key', ok: true };
  } catch (error) {
    return { name: 'key', ok: false, code: errorCodeOf(error) ?? 'EACCES' };
  }
};

export const checkTcpReachable = (input: {
  host: string;
  port: number;
  timeoutMs?: number;
}): Promise<SshProbeCheck> => new Promise((resolve) => {
  const timeoutMs = input.timeoutMs ?? TCP_CHECK_TIMEOUT_MS;
  let settled = false;
  const socket = net.connect({ host: input.host, port: input.port });
  const done = (check: SshProbeCheck) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.removeAllListeners();
    socket.destroy();
    resolve(check);
  };
  const timer = setTimeout(() => done({ name: 'tcp', ok: false, code: 'ETIMEDOUT' }), timeoutMs);
  socket.once('connect', () => done({ name: 'tcp', ok: true }));
  socket.once('error', (error) => done({ name: 'tcp', ok: false, code: errorCodeOf(error) ?? 'ECONNREFUSED' }));
});

export const buildSshProbeToml = (input: SshProbeTomlInput): BuiltDbhubToml => {
  const agentSocket = input.ssh.auth === 'agent' ? input.sshAgentSocket : undefined;
  const engine = input.engine && input.engine !== 'sqlite' ? input.engine : 'postgresql';
  const ssh: ProbeSshBinding = { ...input.ssh };
  if (ssh.auth === 'password' && input.sshPassword) ssh.password = input.sshPassword;
  if (input.passphrase) ssh.passphrase = input.passphrase;
  const binding: ResolvedDbBinding = {
    bindingId: 'ssh-probe',
    alias: 'ssh-probe',
    engine,
    host: '127.0.0.1',
    port: '1',
    database: 'ssh_probe',
    username: 'probe',
    password: 'probe-secret',
    sslMode: '',
    readonly: true,
    dbhubVersion: input.dbhubVersion ?? DBHUB_DEFAULT_VERSION,
    maxRows: null,
    queryTimeout: 5,
    ssh,
    shared: false,
    sharedSlug: null,
    directory: '',
  };
  const tomlInput: Parameters<typeof buildDbhubToml>[0] = { binding, readonly: true, maxRows: null };
  if (agentSocket !== undefined) tomlInput.sshAgentSocket = agentSocket;
  return buildDbhubToml(tomlInput);
};

const probeToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ text: z.string() })).optional(),
});

const probeFailureEnvelopeSchema = z.object({
  success: z.boolean().optional(),
  error: z.json().optional(),
  code: z.json().optional(),
});

type TunnelAttemptOutcome = { failed: string } | { succeeded: true };

const failureTextOf = (value: JsonValue | undefined): string => {
  if (value === undefined || value === null) return '';
  if (isString(value)) return value;
  return JSON.stringify(value) ?? '';
};

const runTunnelAttempt = async (input: {
  built: BuiltDbhubToml;
  secretValues: readonly string[];
  spec: string;
  timeoutMs: number;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openchamber-ssh-probe-'));
  const configPath = path.join(tempDir, 'dbhub.toml');
  try {
    await writeFile(configPath, input.built.toml, { encoding: 'utf8', mode: 0o600 });
    const call = await runDbhubSession<TunnelAttemptOutcome>(
      {
        configPath,
        packageSpec: input.spec,
        timeoutMs: input.timeoutMs,
        maxStdoutBytes: 1024 * 1024,
        maxTotalBytes: 2 * 1024 * 1024,
        env: input.built.env,
        timeoutMessage: PROBE_TIMEOUT_MESSAGE,
        overflowMessage: 'dbhub produced too much output during the SSH probe',
      },
      async (rpc) => {
        const initialized = await rpc.request('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'openchamber-ssh-probe', version: '0.0.0' },
        });
        if (initialized.error) throw new Error(initialized.error.message ?? 'initialize failed');
        rpc.notify('notifications/initialized');
        const response = await rpc.request('tools/call', {
          name: 'execute_sql',
          arguments: { sql: 'SELECT 1' },
        });
        if (response.error) return { failed: response.error.message ?? 'tools/call failed' };
        const rawResult = probeToolResultSchema.safeParse(response.result);
        const isError = rawResult.success && rawResult.data.isError === true;
        const firstText = rawResult.success ? rawResult.data.content?.[0]?.text : undefined;
        let envelope: z.infer<typeof probeFailureEnvelopeSchema> | null = null;
        if (firstText !== undefined) {
          try {
            const parsedEnvelope = probeFailureEnvelopeSchema.safeParse(JSON.parse(firstText));
            if (parsedEnvelope.success) envelope = parsedEnvelope.data;
          } catch {
            envelope = null;
          }
        }
        if (envelope !== null) {
          if (isError || envelope.success === false) {
            return { failed: failureTextOf(envelope.error ?? envelope.code ?? firstText) };
          }
          if (envelope.success === true) return { succeeded: true };
        }
        if (isError) return { failed: firstText ?? 'tools/call failed' };
        return { succeeded: true };
      },
    );
    if (!call.ok) {
      return { ok: false, error: scrubText(call.error, input.secretValues) };
    }
    if ('failed' in call.value) {
      return { ok: false, error: scrubText(call.value.failed, input.secretValues) };
    }
    return { ok: true, text: call.value.succeeded ? 'SELECT 1 succeeded' : '' };
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
};

export const probeSshTunnel = async (input: SshProbeInput): Promise<SshProbeResult> => {
  const resolved = resolveSshProbeConfig(input);
  if (!resolved.ok) return resolved;
  const config = resolved.config;
  const checks: SshProbeCheck[] = [];
  let agentSocketValue: string | undefined;
  const notes: string[] = [];

  if (config.keyPath) {
    const keyCheck = await checkKeyReadable(config.keyPath);
    const recordedKey: SshProbeCheck = { name: 'key', ok: keyCheck.ok };
    if (keyCheck.code) recordedKey.code = keyCheck.code;
    if (keyCheck.ok && config.usedDefaultKeyPath) recordedKey.detail = `default key ${DEFAULT_SSH_KEY_PATH}`;
    checks.push(recordedKey);
    if (!keyCheck.ok) {
      return {
        ok: false,
        kind: 'config',
        error: `SSH key file is not readable (${keyCheck.code ?? 'EACCES'})`,
        checks,
      };
    }
    if (config.usedDefaultKeyPath) notes.push(`used default key ${DEFAULT_SSH_KEY_PATH}`);
  } else if (config.ssh.auth === 'agent') {
    const env = input.env ?? process.env;
    const platform = input.platform ?? process.platform;
    const agentSocket = resolveSshAgentSocket(env, platform);
    const agentOk = agentSocket !== null;
    const recordedAgent: SshProbeCheck = { name: 'agent', ok: agentOk };
    if (!agentOk) recordedAgent.code = 'ENOAGENT';
    checks.push(recordedAgent);
    if (!agentOk) {
      return {
        ok: false,
        kind: 'config',
        error: 'SSH agent is not available on this host; use a private key or an SSH password instead',
        checks,
      };
    }
    agentSocketValue = agentSocket;
  }

  const tcp = await checkTcpReachable({ host: config.ssh.host, port: config.ssh.port });
  checks.push(tcp);
  if (!tcp.ok) {
    return {
      ok: false,
      kind: tcp.code === 'ETIMEDOUT' ? 'timeout' : 'connection',
      error: `SSH host ${config.ssh.host}:${config.ssh.port} is unreachable (${tcp.code ?? 'ECONNREFUSED'})`,
      layer: 'ssh',
      checks,
    };
  }

  const version = input.dbhubVersion ?? DBHUB_DEFAULT_VERSION;
  const spec = dbhubPackageSpecOf(version);
  if (!spec.ok) return { ok: false, kind: 'config', error: spec.error, checks };

  const tomlInput: SshProbeTomlInput = { ssh: config.ssh, dbhubVersion: version };
  if (config.sshPassword) tomlInput.sshPassword = config.sshPassword;
  if (config.passphrase) tomlInput.passphrase = config.passphrase;
  if (input.engine) tomlInput.engine = input.engine;
  if (agentSocketValue) tomlInput.sshAgentSocket = agentSocketValue;
  const built = buildSshProbeToml(tomlInput);
  const secretValues = [...built.secrets];
  if (config.sshPassword) secretValues.push(config.sshPassword);
  if (config.passphrase) secretValues.push(config.passphrase);

  let attempt: Awaited<ReturnType<typeof runTunnelAttempt>>;
  try {
    attempt = await runTunnelAttempt({
      built,
      secretValues,
      spec: spec.spec,
      timeoutMs: input.timeoutMs ?? PROBE_TIMEOUT_SSH_MS,
    });
  } catch (error) {
    const message = scrubText(error instanceof Error ? error.message : String(error), secretValues);
    return { ok: false, kind: 'startup', error: diagnosticTail(message, MAX_ERROR_CHARS) || 'SSH tunnel test failed', checks };
  }

  if (attempt.ok) {
    checks.push({ name: 'tunnel', ok: true });
    return {
      ok: true,
      detail: ['The SSH tunnel reached its target.', ...notes].join(' '),
      layer: 'db',
      checks,
    };
  }

  const tail = diagnosticTail(scrubText(attempt.error, secretValues), MAX_ERROR_CHARS) || 'SSH tunnel test failed';
  const layer = classifySshProbeFailure(tail);
  if (layer === 'db') {
    checks.push({ name: 'tunnel', ok: true, detail: 'SSH tunnel established; test target 127.0.0.1:1 was unreachable as expected' });
    return {
      ok: true,
      detail: [
        'SSH tunnel established; the planted target 127.0.0.1:1 was unreachable as expected.',
        ...notes,
      ].join(' '),
      layer,
      checks,
    };
  }
  checks.push({ name: 'tunnel', ok: false, detail: layer });
  return {
    ok: false,
    kind: classifySshProbeKind(tail),
    error: tail,
    layer,
    checks,
  };
};

const missingBinding = (): SshProbeResult => ({ ok: false, kind: 'config', error: 'That database binding does not exist' });

export const probeProjectBindingSsh = async (input: {
  directory: string;
  id: string;
  env?: NodeJS.ProcessEnv;
}): Promise<SshProbeResult> => {
  const env = input.env ?? process.env;
  const record = await readBinding(input.directory, input.id);
  if (!record) return missingBinding();
  if (!record.ssh) return { ok: false, kind: 'config', error: 'SSH is not enabled for this binding' };
  const store = dbSecretStore(env);
  let sshPassword: string | null = null;
  let passphrase: string | null = null;
  if (record.ssh.auth === 'password') {
    if (!record.secrets.sshPassword) {
      return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    }
    sshPassword = await store.get(record.secrets.sshPassword).catch(() => null);
    if (sshPassword === null) {
      return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    }
  }
  if (record.secrets.sshPassphrase) {
    passphrase = await store.get(record.secrets.sshPassphrase).catch(() => null);
    if (passphrase === null) {
      return { ok: false, kind: 'config', error: 'The stored SSH key passphrase is missing; enter it again' };
    }
  }
  return await probeSshTunnel({
    ssh: record.ssh,
    sshPassword,
    passphrase,
    engine: record.engine,
    dbhubVersion: record.dbhubVersion,
    env,
  });
};

export const probeSharedDefinitionSsh = async (input: {
  slug: string;
  env?: NodeJS.ProcessEnv;
}): Promise<SshProbeResult> => {
  const env = input.env ?? process.env;
  const shared = await readSharedRecord(input.slug, env);
  if (!shared) return { ok: false, kind: 'config', error: 'That shared database does not exist' };
  if (!shared.ssh) return { ok: false, kind: 'config', error: 'SSH is not enabled for this binding' };
  const store = dbSecretStore(env);
  let sshPassword: string | null = null;
  let passphrase: string | null = null;
  if (shared.ssh.auth === 'password') {
    if (!shared.secrets.sshPassword) {
      return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    }
    sshPassword = await store.get(shared.secrets.sshPassword).catch(() => null);
    if (sshPassword === null) {
      return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    }
  }
  if (shared.secrets.sshPassphrase) {
    passphrase = await store.get(shared.secrets.sshPassphrase).catch(() => null);
    if (passphrase === null) {
      return { ok: false, kind: 'config', error: 'The stored SSH key passphrase is missing; enter it again' };
    }
  }
  return await probeSshTunnel({
    ssh: shared.ssh,
    sshPassword,
    passphrase,
    engine: shared.engine,
    dbhubVersion: DBHUB_DEFAULT_VERSION,
    env,
  });
};
