import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { findWindowsCommandInterpreter, findWindowsPackageManagerShim } from '../package-manager-probe.js';

export type NpmCommand = { command: string; prefixArgs: string[]; viaShell: boolean };

const isFile = (candidate: string): boolean => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const findPosixShim = (env: NodeJS.ProcessEnv, exists: (candidate: string) => boolean): boolean =>
  (env.PATH ?? '')
    .split(':')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
    .some((entry) => exists(path.posix.join(entry, 'npm')));

export function resolveNpmCommand({
  platform,
  env,
  exists = isFile,
}: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
}): NpmCommand | null {
  if (platform === 'win32') {
    const shim = findWindowsPackageManagerShim('npm', env, exists);
    if (!shim) return null;
    const interpreter = findWindowsCommandInterpreter(env);
    if (!interpreter) return null;
    return { command: interpreter, prefixArgs: ['/d', '/s', '/c', shim], viaShell: true };
  }

  if (!findPosixShim(env, exists)) return null;
  return { command: 'npm', prefixArgs: [], viaShell: false };
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/((?:^|\/\/[^\s:]+):(?:_authToken|_auth|_password|password)=)\S+/g, '$1***'],
  [/((?:^|\s)(?:password|_authToken|_auth)=)\S+/g, '$1***'],
  [/(Authorization:\s*(?:Bearer|Basic)\s+)\S+/gi, '$1***'],
];

export function redactAuth(line: string): string {
  return SECRET_PATTERNS.reduce((redacted, [pattern, replacement]) => redacted.replace(pattern, replacement), line);
}

const NPM_FETCH_LINE = /http fetch \w+ \d{3} (\S+)/;

export function assertRegistryHosts(lines: string[], registryUrl: string): boolean {
  let expected: string;
  try {
    expected = new URL(registryUrl).host;
  } catch {
    return false;
  }
  if (!expected) return false;

  return lines.every((line) => {
    const target = NPM_FETCH_LINE.exec(line)?.[1];
    if (!target) return true;
    try {
      return new URL(target).host === expected;
    } catch {
      return false;
    }
  });
}

const quoteWindowsArg = (value: string): string => `"${value.replace(/"/g, '""')}"`;

export const windowsShellArgs = (switches: string[], shim: string, args: string[]): string[] => [
  ...switches,
  `"${[shim, ...args].map(quoteWindowsArg).join(' ')}"`,
];

export type NpmRunInput = {
  npm: NpmCommand;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  onLine: (line: string) => void;
  signal?: AbortSignal;
};

export type NpmRunResult = { code: number | null; cancelled: boolean; timedOut: boolean };

export function runNpm({
  npm,
  args,
  cwd,
  env,
  timeoutMs,
  onLine,
  signal,
}: NpmRunInput): Promise<NpmRunResult> {
  if (signal?.aborted) return Promise.resolve({ code: null, cancelled: true, timedOut: false });

  const spawnArgs = npm.viaShell
    ? windowsShellArgs(npm.prefixArgs.slice(0, -1), npm.prefixArgs.at(-1) ?? npm.command, args)
    : args;

  return new Promise<NpmRunResult>((resolve) => {
    const spawnOptions: SpawnOptions = {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    };
    if (npm.viaShell) spawnOptions.windowsVerbatimArguments = true;
    const child = spawn(npm.command, spawnArgs, spawnOptions);

    let cancelled = false;
    let timedOut = false;
    let settled = false;
    let buffered = '';

    const emit = (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? '';
      for (const line of lines) if (line.trim() !== '') onLine(line);
    };

    const finish = (result: NpmRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (buffered.trim() !== '') onLine(buffered);
      buffered = '';
      resolve(result);
    };

    const kill = () => {
      const pid = child.pid;
      if (!pid) return;
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        return;
      }
      const signalGroup = (signal: NodeJS.Signals) => {
        try {
          process.kill(-pid, signal);
        } catch {
          child.kill(signal);
        }
      };
      signalGroup('SIGTERM');
      const escalate = setTimeout(() => {
        if (!settled) signalGroup('SIGKILL');
      }, 2_000);
      escalate.unref?.();
    };

    const onAbort = () => {
      cancelled = true;
      kill();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();

    child.on('error', () => finish({ code: null, cancelled, timedOut }));
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => emit(chunk));
    child.stderr?.on('data', (chunk: string) => emit(chunk));
    child.on('close', (code) => finish({ code, cancelled, timedOut }));

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
