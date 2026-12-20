import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { codegraphDirName } from './index-location.js';

export type CodeGraphDaemonLock = {
  pid: number;
  version: string;
  socketPath: string;
  startedAt: number;
};

export type CodeGraphDaemonStopOutcome = 'no-daemon' | 'not-running' | 'stopped';

export type StopCodeGraphDaemonDeps = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  tmpdir?: string;
  homedir?: string;
  isProcessAlive?: (pid: number) => boolean;
  probeIdentity?: (info: CodeGraphDaemonLock) => Promise<boolean>;
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  waitForDeath?: (pid: number, timeoutMs: number) => Promise<boolean>;
};

const daemonLockSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string(),
  socketPath: z.string(),
  startedAt: z.number(),
});

const daemonHelloSchema = z.object({
  protocol: z.literal(1),
  pid: z.number().int().positive(),
  codegraph: z.string().optional(),
});

const projectHash = (root: string) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16);

const decodeLegacyPid = (trimmed: string): CodeGraphDaemonLock | null => {
  if (!/^\d+$/.test(trimmed)) return null;
  const pid = Number(trimmed);
  return Number.isSafeInteger(pid) && pid > 0 ? { pid, version: 'unknown', socketPath: '', startedAt: 0 } : null;
};

export const decodeDaemonLock = (raw: string): CodeGraphDaemonLock | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = daemonLockSchema.safeParse(JSON.parse(trimmed));
    if (parsed.success) return parsed.data;
  } catch {
    return decodeLegacyPid(trimmed);
  }
  return decodeLegacyPid(trimmed);
};

export const daemonPidPath = (root: string, env: NodeJS.ProcessEnv = process.env) =>
  path.join(root, codegraphDirName(env), 'daemon.pid');

export const daemonSocketCandidates = ({
  root,
  env = process.env,
  platform = process.platform,
  tmpdir = os.tmpdir(),
}: {
  root: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  tmpdir?: string;
}) => {
  if (platform === 'win32') return [`\\\\.\\pipe\\codegraph-${projectHash(root)}`];
  const inProject = path.join(root, codegraphDirName(env), 'daemon.sock');
  const fallback = path.join(tmpdir, `codegraph-${projectHash(root)}.sock`);
  return inProject.length > 100 ? [fallback] : [inProject, fallback];
};

export const daemonRegistryPath = (root: string, homedir: string = os.homedir()) =>
  path.join(homedir, '.codegraph', 'daemons', `${projectHash(root)}.json`);

const defaultIsProcessAlive = (pid: number) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
};

const probeDaemonIdentity = (info: CodeGraphDaemonLock, timeoutMs = 1_000): Promise<boolean> => {
  if (!Number.isInteger(info.pid) || info.pid <= 0 || !info.socketPath) return Promise.resolve(false);
  return new Promise((resolveProbe) => {
    let buffer = '';
    let done = false;
    let socket: net.Socket | null = null;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket?.destroy();
      resolveProbe(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    try {
      socket = net.createConnection(info.socketPath);
    } catch {
      clearTimeout(timer);
      resolveProbe(false);
      return;
    }
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      if (buffer.length > 4096) return finish(false);
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const hello = daemonHelloSchema.safeParse(JSON.parse(buffer.slice(0, newline)));
        finish(
          hello.success
          && hello.data.pid === info.pid
          && (info.version === 'unknown' || hello.data.codegraph === info.version),
        );
      } catch {
        finish(false);
      }
    });
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
  });
};

const sleep = (ms: number) => new Promise<void>((resolveSleep) => { setTimeout(resolveSleep, ms); });

const defaultWaitForDeath = async (pid: number, timeoutMs: number, isAlive: (pid: number) => boolean) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(100);
  }
  return !isAlive(pid);
};

export const removeDaemonArtifacts = (root: string, {
  env = process.env,
  platform = process.platform,
  tmpdir = os.tmpdir(),
  homedir = os.homedir(),
}: Pick<StopCodeGraphDaemonDeps, 'env' | 'platform' | 'tmpdir' | 'homedir'> = {}) => {
  for (const target of [
    daemonPidPath(root, env),
    daemonRegistryPath(root, homedir),
    ...(platform === 'win32' ? [] : daemonSocketCandidates({ root, env, platform, tmpdir })),
  ]) {
    try {
      fs.unlinkSync(target);
    } catch {
      continue;
    }
  }
};

export const stopCodeGraphDaemon = async (
  root: string,
  deps: StopCodeGraphDaemonDeps = {},
): Promise<CodeGraphDaemonStopOutcome> => {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
  const probe = deps.probeIdentity ?? probeDaemonIdentity;
  const kill = deps.killProcess ?? ((pid, signal) => { process.kill(pid, signal); });
  const cleanup = () => removeDaemonArtifacts(root, {
    env,
    platform,
    tmpdir: deps.tmpdir ?? os.tmpdir(),
    homedir: deps.homedir ?? os.homedir(),
  });

  let raw: string;
  try {
    raw = fs.readFileSync(daemonPidPath(root, env), 'utf8');
  } catch {
    return 'no-daemon';
  }
  const info = decodeDaemonLock(raw);
  if (!info) return 'no-daemon';
  if (!isAlive(info.pid)) {
    cleanup();
    return 'not-running';
  }
  if (!await probe(info)) {
    cleanup();
    return 'not-running';
  }

  try {
    kill(info.pid, 'SIGTERM');
  } catch {
    cleanup();
    return 'not-running';
  }
  const waitForDeath = deps.waitForDeath ?? ((pid, timeoutMs) => defaultWaitForDeath(pid, timeoutMs, isAlive));
  if (!await waitForDeath(info.pid, 3_000)) {
    try {
      kill(info.pid, 'SIGKILL');
    } catch {
      await waitForDeath(info.pid, 100);
    }
    await waitForDeath(info.pid, 2_000);
  }
  cleanup();
  return 'stopped';
};
