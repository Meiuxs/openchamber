import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { dbhubManagedExecutable, dbhubManagedInstallRoot } from './runtime.js';
import {
  buildDbhubInstallArgs,
  createDbhubRuntimeInstaller,
  resolveNpmInvocation,
  type DbhubInstallChildProcess,
  type DbhubInstallSpawnInput,
  type NpmInvocation,
} from './runtime-install.js';

const tempDirs: string[] = [];

const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-runtime-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

interface FakeChild {
  child: DbhubInstallChildProcess;
  stdout(text: string): void;
  stderr(text: string): void;
  close(code: number | null): void;
  errored(cause: Error): void;
  killed(): boolean;
}

const createFakeChild = (): FakeChild => {
  const stdoutListeners: Array<(chunk: string) => void> = [];
  const stderrListeners: Array<(chunk: string) => void> = [];
  let closeListener: ((code: number | null) => void) | null = null;
  let errorListener: ((error: Error) => void) | null = null;
  let killed = false;
  const child: DbhubInstallChildProcess = {
    pid: 4242,
    stdout: { onData: (listener) => { stdoutListeners.push(listener); } },
    stderr: { onData: (listener) => { stderrListeners.push(listener); } },
    onError: (listener) => { errorListener = listener; },
    onClose: (listener) => { closeListener = listener; },
    kill: () => { killed = true; },
  };
  return {
    child,
    stdout: (text) => { for (const listener of stdoutListeners) listener(text); },
    stderr: (text) => { for (const listener of stderrListeners) listener(text); },
    close: (code) => { closeListener?.(code); },
    errored: (cause) => { errorListener?.(cause); },
    killed: () => killed,
  };
};

interface SpawnHarness {
  calls: DbhubInstallSpawnInput[];
  spawn: (input: DbhubInstallSpawnInput) => DbhubInstallChildProcess;
  waitForSpawn: () => Promise<{ handle: FakeChild; input: DbhubInstallSpawnInput }>;
}

const createSpawnHarness = (): SpawnHarness => {
  interface SpawnedInstall {
    handle: FakeChild;
    input: DbhubInstallSpawnInput;
  }
  const calls: DbhubInstallSpawnInput[] = [];
  const pending: SpawnedInstall[] = [];
  const waiters: Array<() => void> = [];
  const waitForSpawn = async (): Promise<SpawnedInstall> => {
    while (pending.length === 0) {
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    }
    const next = pending.pop();
    if (next === undefined) throw new Error('expected a spawned install');
    return next;
  };
  const spawn = (input: DbhubInstallSpawnInput): DbhubInstallChildProcess => {
    const handle = createFakeChild();
    calls.push(input);
    pending.push({ handle, input });
    for (const wake of waiters.splice(0)) wake();
    return handle.child;
  };
  return { calls, spawn, waitForSpawn };
};

const npmInvocation: NpmInvocation = { command: 'npm', prefixArgs: [], shim: null };

const prefixOf = (input: DbhubInstallSpawnInput): string => {
  const index = input.args.indexOf('--prefix');
  const prefix = index === -1 ? undefined : input.args[index + 1];
  if (prefix === undefined) throw new Error('expected --prefix in npm arguments');
  return prefix;
};

const writeExecutableAt = async (prefix: string): Promise<string> => {
  const executable = dbhubManagedExecutable(prefix, process.platform);
  await mkdir(path.dirname(executable), { recursive: true });
  await writeFile(executable, 'dbhub-shim\n', 'utf8');
  return executable;
};

const fileExists = async (target: string): Promise<boolean> => {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
};

const managedExecutableIn = (dataDir: string): string =>
  dbhubManagedExecutable(dbhubManagedInstallRoot(dataDir, '2.2.0', process.platform), process.platform);

test('npm invocation resolves the windows cmd shim and the posix npm command', () => {
  expect(resolveNpmInvocation({ platform: 'linux', env: {} })).toEqual({
    command: 'npm',
    prefixArgs: [],
    shim: null,
  });
  expect(resolveNpmInvocation({
    platform: 'win32',
    env: { PATH: 'C:\\nodejs', PATHEXT: '.cmd', COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
    exists: (candidate) => candidate === 'C:\\nodejs\\npm.cmd',
  })).toEqual({
    command: 'C:\\Windows\\System32\\cmd.exe',
    prefixArgs: ['/d', '/s', '/c'],
    shim: 'C:\\nodejs\\npm.cmd',
  });
  expect(resolveNpmInvocation({
    platform: 'win32',
    env: { PATH: 'C:\\empty', COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
    exists: () => false,
  })).toBeNull();
});

test('install arguments include the pinned dbhub and direct drivers without a mirror by default', () => {
  const args = buildDbhubInstallArgs({ prefix: '/stage' });
  expect(args).toEqual(expect.arrayContaining([
    'install',
    '--prefix',
    '/stage',
    '@bytebase/dbhub@2.2.0',
    'mysql2',
    'pg',
    'mssql',
    'mariadb',
  ]));
  expect(args).not.toContain('--registry');
  expect(args).not.toContain('oracledb');
  expect(args).not.toContain('clickhouse');
  expect(args.join(' ')).not.toContain('aws-sdk');
});

test('the mirror registry flag appears only when explicitly requested', () => {
  const mirrored = buildDbhubInstallArgs({ prefix: '/stage', registry: 'npmmirror' });
  expect(mirrored).toEqual(expect.arrayContaining(['--registry', 'https://registry.npmmirror.com/']));
});

test('an install is single-flight and becomes a managed success after verification', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
  });

  const first = installer.startInstall();
  const second = installer.startInstall();
  expect(first.phase).toBe('installing');
  expect(second.phase).toBe('installing');
  expect(first.version).toBe('2.2.0');
  expect(installer.getStatus().phase).toBe('installing');

  const { handle, input } = await harness.waitForSpawn();
  expect(harness.calls).toHaveLength(1);
  expect(input.args).toEqual(expect.arrayContaining([
    '@bytebase/dbhub@2.2.0',
    'mysql2',
    'pg',
    'mssql',
    'mariadb',
  ]));
  expect(input.args).not.toContain('--registry');
  expect(input.windowsVerbatimArguments).toBe(false);

  const prefix = prefixOf(input);
  const stagedExecutable = await writeExecutableAt(prefix);
  handle.stdout('added 42 packages in 1s\n');
  handle.close(0);

  const done = await installer.whenSettled();
  expect(done.phase).toBe('success');
  expect(done.source).toBe('managed');
  expect(done.executable).toBe(managedExecutableIn(dataDir));
  expect(done.error).toBeUndefined();
  expect(Number.isFinite(done.startedAt)).toBe(true);
  expect(Number.isFinite(done.finishedAt)).toBe(true);
  expect(await fileExists(done.executable ?? '')).toBe(true);
  expect(await fileExists(stagedExecutable)).toBe(false);
  expect(await fileExists(prefix)).toBe(false);
});

test('a requested mirror registry reaches the npm command', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
  });

  installer.startInstall({ registry: 'npmmirror' });
  const { handle, input } = await harness.waitForSpawn();
  expect(input.args).toEqual(expect.arrayContaining(['--registry', 'https://registry.npmmirror.com/']));
  await writeExecutableAt(prefixOf(input));
  handle.close(0);
  const done = await installer.whenSettled();
  expect(done.phase).toBe('success');
});

test('an install that already exists reports success without spawning npm', async () => {
  const dataDir = await tempDir();
  const executable = managedExecutableIn(dataDir);
  await mkdir(path.dirname(executable), { recursive: true });
  await writeFile(executable, 'dbhub-shim\n', 'utf8');
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
  });

  const status = installer.startInstall();
  expect(status.phase).toBe('success');
  expect(status.source).toBe('managed');
  expect(status.executable).toBe(executable);
  expect(harness.calls).toHaveLength(0);
  expect((await installer.whenSettled()).phase).toBe('success');
});

test('a failed install records a sanitized error and removes the staging directory', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
  });

  installer.startInstall();
  const { handle, input } = await harness.waitForSpawn();
  const prefix = prefixOf(input);
  const leaked = ['hunter', '2'].join('');
  handle.stderr(`npm ERR! code E401 https://alice:${leaked}@registry.example/npm\n`);
  handle.stderr(`npm ERR! _authToken=${leaked}`);
  handle.close(1);

  const done = await installer.whenSettled();
  expect(done.phase).toBe('failed');
  expect(done.error).toMatch(/exit code 1/);
  expect(done.error).not.toContain(leaked);
  expect(done.error).not.toContain('alice');
  expect(done.error).toContain('***');
  expect(await fileExists(prefix)).toBe(false);
  expect(await fileExists(managedExecutableIn(dataDir))).toBe(false);
  expect(installer.getStatus().phase).toBe('failed');
  expect(installer.getStatus().source).toBe('npx');
});

test('a zero exit without the dbhub executable fails as verification error', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
  });

  installer.startInstall();
  const { handle, input } = await harness.waitForSpawn();
  const prefix = prefixOf(input);
  handle.close(0);

  const done = await installer.whenSettled();
  expect(done.phase).toBe('failed');
  expect(done.error).toMatch(/did not create the dbhub executable/);
  expect(await fileExists(prefix)).toBe(false);
});

test('a timed out install terminates the process tree and cleans staging', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const terminated: DbhubInstallChildProcess[] = [];
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => npmInvocation,
    timeoutMs: 0,
    terminate: (child) => {
      terminated.push(child);
      child.kill('SIGTERM');
    },
  });

  installer.startInstall();
  const { handle, input } = await harness.waitForSpawn();
  const prefix = prefixOf(input);
  handle.stdout('still installing\n');

  const done = await installer.whenSettled();
  expect(done.phase).toBe('failed');
  expect(done.error).toMatch(/timed out/);
  expect(terminated).toHaveLength(1);
  expect(handle.killed()).toBe(true);
  expect(await fileExists(prefix)).toBe(false);
});

test('a missing npm fails immediately without spawning', async () => {
  const dataDir = await tempDir();
  const harness = createSpawnHarness();
  const installer = createDbhubRuntimeInstaller({
    env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' },
    spawn: harness.spawn,
    resolveNpm: () => null,
  });
  expect(installer.getStatus().phase).toBe('idle');

  const status = installer.startInstall();
  expect(status.phase).toBe('failed');
  expect(status.error).toMatch(/npm was not found/);
  expect(status.source).toBe('npx');
  expect(Number.isFinite(status.startedAt)).toBe(true);
  expect(Number.isFinite(status.finishedAt)).toBe(true);
  expect(harness.calls).toHaveLength(0);
});

test('status detection reports override, path, managed and npx sources', async () => {
  const dataDir = await tempDir();
  const installer = createDbhubRuntimeInstaller({ env: { OPENCHAMBER_DATA_DIR: dataDir, PATH: '' } });
  expect(installer.getStatus()).toMatchObject({ phase: 'idle', version: '2.2.0', source: 'npx' });
  expect(installer.getStatus().executable).toBeUndefined();

  const overridePath = path.join(dataDir, process.platform === 'win32' ? 'dbhub.cmd' : 'dbhub');
  await writeFile(overridePath, 'shim\n', 'utf8');
  const override = installer.getStatus({
    OPENCHAMBER_DATA_DIR: dataDir,
    PATH: '',
    OPENCHAMBER_DBHUB_BIN: overridePath,
  });
  expect(override.source).toBe('override');
  expect(override.executable).toBe(overridePath);

  const binDir = path.join(dataDir, 'bin');
  await mkdir(binDir, { recursive: true });
  const pathExecutable = path.join(binDir, process.platform === 'win32' ? 'dbhub.CMD' : 'dbhub');
  await writeFile(pathExecutable, 'shim\n', 'utf8');
  const onPath = installer.getStatus({
    OPENCHAMBER_DATA_DIR: dataDir,
    PATH: binDir,
    OPENCHAMBER_DBHUB_BIN: '',
  });
  expect(onPath.source).toBe('path');
  expect(onPath.executable).toBe(pathExecutable);

  const managedExecutable = managedExecutableIn(dataDir);
  await mkdir(path.dirname(managedExecutable), { recursive: true });
  await writeFile(managedExecutable, 'shim\n', 'utf8');
  const managed = installer.getStatus({
    OPENCHAMBER_DATA_DIR: dataDir,
    PATH: '',
    OPENCHAMBER_DBHUB_BIN: '',
  });
  expect(managed.source).toBe('managed');
  expect(managed.executable).toBe(managedExecutable);
});
