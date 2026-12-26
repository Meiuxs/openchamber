import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';

import { findWindowsCommandInterpreter, findWindowsPackageManagerShim } from '../package-manager-probe.js';
import {
  dbhubDataDirOf,
  dbhubManagedExecutable,
  dbhubManagedInstallRoot,
  resolveDbhubRuntime,
  type DbhubRuntimeKind,
} from './runtime.js';
import { diagnosticTail, scrubText } from './scrub.js';
import { DBHUB_DEFAULT_VERSION } from './types.js';

export type DbhubInstallRegistry = 'npmmirror';
export type DbhubRuntimePhase = 'idle' | 'installing' | 'success' | 'failed';

export interface DbhubRuntimeStatus {
  phase: DbhubRuntimePhase;
  version: string;
  source?: DbhubRuntimeKind;
  executable?: string;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
}

export interface DbhubRuntimeInstallRequest {
  registry?: DbhubInstallRegistry;
}

export interface DbhubInstallFileSystem {
  mkdir(target: string): Promise<void>;
  remove(target: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  exists(target: string): Promise<boolean>;
}

export interface NpmInvocation {
  command: string;
  prefixArgs: readonly string[];
  shim: string | null;
}

export interface DbhubInstallOutput {
  onData(listener: (chunk: string) => void): void;
}

export interface DbhubInstallChildProcess {
  pid: number | undefined;
  stdout: DbhubInstallOutput | null;
  stderr: DbhubInstallOutput | null;
  onError(listener: (error: Error) => void): void;
  onClose(listener: (code: number | null) => void): void;
  kill(signal?: NodeJS.Signals): void;
}

export interface DbhubInstallSpawnInput {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  windowsVerbatimArguments: boolean;
  detached: boolean;
}

export interface DbhubRuntimeInstallDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => number;
  timeoutMs?: number;
  exists?: (candidate: string) => boolean;
  fs?: DbhubInstallFileSystem;
  spawn?: (input: DbhubInstallSpawnInput) => DbhubInstallChildProcess;
  resolveNpm?: (input: {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    exists: (candidate: string) => boolean;
  }) => NpmInvocation | null;
  terminate?: (child: DbhubInstallChildProcess) => void;
}

export interface DbhubRuntimeInstaller {
  getStatus(env?: NodeJS.ProcessEnv): DbhubRuntimeStatus;
  startInstall(request?: DbhubRuntimeInstallRequest): DbhubRuntimeStatus;
  whenSettled(): Promise<DbhubRuntimeStatus>;
}

export const DBHUB_INSTALL_TIMEOUT_MS = 180_000;

const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/';
const DBHUB_INSTALL_PACKAGES = [
  `@bytebase/dbhub@${DBHUB_DEFAULT_VERSION}`,
  'mysql2',
  'pg',
  'mssql',
  'mariadb',
  '@clickhouse/client',
  'oracledb',
] as const;
const OUTPUT_TAIL_LIMIT = 8_000;
const ERROR_DETAIL_LIMIT = 300;
const WINDOWS_KILL_ESCALATE_MS = 2_000;

const SECRET_VALUE_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  { pattern: /((?:_authToken|_auth|token)\s*[=:]\s*)\S+/gi, replacement: '$1***' },
];

export const sanitizeDbhubInstallError = (raw: string): string => {
  const withoutCredentials = scrubText(raw);
  const redacted = SECRET_VALUE_PATTERNS.reduce(
    (text, entry) => text.replace(entry.pattern, entry.replacement),
    withoutCredentials,
  );
  return diagnosticTail(redacted, ERROR_DETAIL_LIMIT);
};

const defaultExecutableExists = (candidate: string): boolean => {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const defaultFs: DbhubInstallFileSystem = {
  mkdir: async (target) => {
    await mkdir(target, { recursive: true });
  },
  remove: async (target) => {
    await rm(target, { recursive: true, force: true });
  },
  rename: async (from, to) => {
    await rename(from, to);
  },
  exists: async (target) => {
    try {
      return (await stat(target)).isFile();
    } catch {
      return false;
    }
  },
};

export const resolveNpmInvocation = (input: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
}): NpmInvocation | null => {
  if (input.platform === 'win32') {
    const exists = input.exists ?? defaultExecutableExists;
    const shim = findWindowsPackageManagerShim('npm', input.env, exists);
    if (shim === null) return null;
    const interpreter = findWindowsCommandInterpreter(input.env);
    if (interpreter === null) return null;
    return { command: interpreter, prefixArgs: ['/d', '/s', '/c'], shim };
  }
  return { command: 'npm', prefixArgs: [], shim: null };
};

export interface DbhubInstallArgsInput {
  prefix: string;
  registry?: DbhubInstallRegistry;
}

export const buildDbhubInstallArgs = (input: DbhubInstallArgsInput): string[] => {
  const args = [
    'install',
    '--prefix',
    input.prefix,
    ...DBHUB_INSTALL_PACKAGES,
    '--no-audit',
    '--no-fund',
  ];
  if (input.registry === 'npmmirror') args.push('--registry', NPMMIRROR_REGISTRY);
  return args;
};

const quoteWindowsArg = (value: string): string => `"${value.replace(/"/g, '""')}"`;

const spawnArgsOf = (invocation: NpmInvocation, args: string[]): string[] => {
  if (invocation.shim === null) return args;
  const line = [invocation.shim, ...args].map(quoteWindowsArg).join(' ');
  return [...invocation.prefixArgs, `"${line}"`];
};

const outputOf = (stream: NodeJS.ReadableStream | null): DbhubInstallOutput | null => {
  if (stream === null) return null;
  stream.setEncoding('utf8');
  return {
    onData: (listener) => {
      stream.on('data', listener);
    },
  };
};

const defaultSpawn = (input: DbhubInstallSpawnInput): DbhubInstallChildProcess => {
  const child = spawn(input.command, input.args, {
    cwd: input.cwd,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'] as const,
    windowsHide: true,
    windowsVerbatimArguments: input.windowsVerbatimArguments,
    detached: input.detached,
  });
  return {
    pid: child.pid,
    stdout: outputOf(child.stdout),
    stderr: outputOf(child.stderr),
    onError: (listener) => {
      child.on('error', listener);
    },
    onClose: (listener) => {
      child.on('close', (code) => {
        listener(code);
      });
    },
    kill: (signal) => {
      child.kill(signal);
    },
  };
};

const terminateChildTree = (child: DbhubInstallChildProcess): void => {
  const pid = child.pid;
  if (pid === undefined) {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
    return;
  }
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        .on('error', () => {});
    } catch {
      try {
        child.kill();
      } catch {
        return;
      }
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
  }
  const escalate = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        return;
      }
    }
  }, WINDOWS_KILL_ESCALATE_MS);
  escalate.unref?.();
};

type ProcessOutcome =
  | { kind: 'close'; code: number | null }
  | { kind: 'error'; error: Error }
  | { kind: 'timeout' };

export const createDbhubRuntimeInstaller = (deps: DbhubRuntimeInstallDeps = {}): DbhubRuntimeInstaller => {
  const configuredEnv = deps.env;
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? DBHUB_INSTALL_TIMEOUT_MS;
  const exists = deps.exists ?? defaultExecutableExists;
  const fsDeps = deps.fs ?? defaultFs;
  const spawnDep = deps.spawn ?? defaultSpawn;
  const resolveNpm = deps.resolveNpm ?? resolveNpmInvocation;
  const terminate = deps.terminate ?? terminateChildTree;

  let phase: DbhubRuntimePhase = 'idle';
  let startedAt: number | undefined;
  let finishedAt: number | undefined;
  let error: string | undefined;
  let waiters: Array<(status: DbhubRuntimeStatus) => void> = [];

  const currentStatus = (envOverride?: NodeJS.ProcessEnv): DbhubRuntimeStatus => {
    const runtimeEnv = envOverride ?? configuredEnv ?? process.env;
    const runtime = resolveDbhubRuntime({
      env: runtimeEnv,
      platform,
      exists,
    });
    const status: DbhubRuntimeStatus = {
      phase,
      version: DBHUB_DEFAULT_VERSION,
      source: runtime.kind,
    };
    if (runtime.executable !== undefined) status.executable = runtime.executable;
    if (startedAt !== undefined) status.startedAt = startedAt;
    if (finishedAt !== undefined) status.finishedAt = finishedAt;
    if (error !== undefined) status.error = error;
    return status;
  };

  const settle = (next: 'success' | 'failed', failure?: string): void => {
    phase = next;
    finishedAt = now();
    error = failure === undefined ? undefined : sanitizeDbhubInstallError(failure);
    const status = currentStatus();
    const pending = waiters;
    waiters = [];
    for (const resolve of pending) resolve(status);
  };

  const runInstall = async (input: {
    npm: NpmInvocation;
    installRoot: string;
    staging: string;
    request: DbhubRuntimeInstallRequest;
    env: NodeJS.ProcessEnv;
  }): Promise<void> => {
    const installArgsInput: DbhubInstallArgsInput = { prefix: input.staging };
    if (input.request.registry !== undefined) installArgsInput.registry = input.request.registry;
    const args = buildDbhubInstallArgs(installArgsInput);
    let outputTail = '';
    try {
      await fsDeps.mkdir(input.staging);
      const child = spawnDep({
        command: input.npm.command,
        args: spawnArgsOf(input.npm, args),
        cwd: input.staging,
        env: { ...input.env, NO_COLOR: '1' },
        windowsVerbatimArguments: input.npm.shim !== null,
        detached: platform !== 'win32',
      });
      const outcome = await new Promise<ProcessOutcome>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (value: ProcessOutcome) => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          resolve(value);
        };
        timer = setTimeout(() => {
          if (settled) return;
          terminate(child);
          finish({ kind: 'timeout' });
        }, timeoutMs);
        const onOutput = (chunk: string) => {
          outputTail = `${outputTail}${chunk}`.slice(-OUTPUT_TAIL_LIMIT);
        };
        child.stdout?.onData(onOutput);
        child.stderr?.onData(onOutput);
        child.onError((cause) => {
          finish({ kind: 'error', error: cause });
        });
        child.onClose((code) => {
          finish({ kind: 'close', code });
        });
      });
      if (outcome.kind === 'timeout') throw new Error('dbhub installation timed out');
      if (outcome.kind === 'error') throw new Error(`Could not start npm: ${outcome.error.message}`);
      if (outcome.code !== 0) {
        const detail = sanitizeDbhubInstallError(outputTail);
        const code = String(outcome.code ?? 'unknown');
        throw new Error(detail === '' ? `dbhub installation failed with exit code ${code}` : `dbhub installation failed with exit code ${code}: ${detail}`);
      }
      const stagedExecutable = dbhubManagedExecutable(input.staging, platform);
      if (!await fsDeps.exists(stagedExecutable)) {
        throw new Error('dbhub installation did not create the dbhub executable');
      }
      if (await fsDeps.exists(input.installRoot)) {
        await fsDeps.remove(input.installRoot);
      }
      await fsDeps.rename(input.staging, input.installRoot);
      const installedExecutable = dbhubManagedExecutable(input.installRoot, platform);
      if (!await fsDeps.exists(installedExecutable)) {
        await fsDeps.remove(input.installRoot).catch(() => {});
        throw new Error('dbhub installation did not create the dbhub executable');
      }
      settle('success');
    } catch (cause) {
      await fsDeps.remove(input.staging).catch(() => {});
      const message = cause instanceof Error ? cause.message : 'dbhub installation failed';
      settle('failed', message);
    }
  };

  const startInstall = (request: DbhubRuntimeInstallRequest = {}): DbhubRuntimeStatus => {
    const runtimeEnv = configuredEnv ?? process.env;
    if (phase === 'installing') return currentStatus();
    const dataDir = dbhubDataDirOf(runtimeEnv, platform);
    const installRoot = dbhubManagedInstallRoot(dataDir, DBHUB_DEFAULT_VERSION, platform);
    const executable = dbhubManagedExecutable(installRoot, platform);
    if (exists(executable)) {
      const timestamp = now();
      startedAt = timestamp;
      finishedAt = timestamp;
      error = undefined;
      phase = 'success';
      return currentStatus();
    }
    const npm = resolveNpm({ platform, env: runtimeEnv, exists });
    if (npm === null) {
      const timestamp = now();
      startedAt = timestamp;
      finishedAt = timestamp;
      error = 'npm was not found on PATH';
      phase = 'failed';
      return currentStatus();
    }
    const timestamp = now();
    phase = 'installing';
    startedAt = timestamp;
    finishedAt = undefined;
    error = undefined;
    const staging = `${installRoot}.staging-${process.pid}-${randomBytes(6).toString('hex')}`;
    void runInstall({ npm, installRoot, staging, request, env: runtimeEnv });
    return currentStatus();
  };

  const getStatus = (envOverride?: NodeJS.ProcessEnv): DbhubRuntimeStatus => currentStatus(envOverride);

  const whenSettled = (): Promise<DbhubRuntimeStatus> => {
    if (phase !== 'installing') return Promise.resolve(currentStatus());
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  };

  return { getStatus, startInstall, whenSettled };
};

const defaultInstaller = createDbhubRuntimeInstaller();

export const getDbhubRuntimeStatus = (env?: NodeJS.ProcessEnv): DbhubRuntimeStatus =>
  defaultInstaller.getStatus(env);

export const startDbhubRuntimeInstall = (request: DbhubRuntimeInstallRequest = {}): DbhubRuntimeStatus =>
  defaultInstaller.startInstall(request);
