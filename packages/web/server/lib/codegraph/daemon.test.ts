import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeDaemonLock, daemonPidPath, stopCodeGraphDaemon } from './daemon.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const project = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-daemon-'));
  temporaryDirectories.push(directory);
  await fs.mkdir(path.join(directory, '.codegraph'), { recursive: true });
  return directory;
};

const lockInfo = {
  pid: 4242,
  version: '1.6.7',
  socketPath: '\\\\.\\pipe\\codegraph-test',
  startedAt: 1_000,
};

describe('CodeGraph daemon stop', () => {
  it('decodes JSON and legacy pid lockfiles', () => {
    expect(decodeDaemonLock(JSON.stringify(lockInfo))).toEqual(lockInfo);
    expect(decodeDaemonLock(' 12345\n')).toEqual({ pid: 12345, version: 'unknown', socketPath: '', startedAt: 0 });
    expect(decodeDaemonLock('nonsense')).toBeNull();
  });

  it('stops the verified daemon and removes its pid file', async () => {
    const root = await project();
    await fs.writeFile(daemonPidPath(root), JSON.stringify(lockInfo));
    const killProcess = vi.fn();
    const probeIdentity = vi.fn(async () => true);
    const waitForDeath = vi.fn(async () => true);

    const outcome = await stopCodeGraphDaemon(root, {
      env: {},
      platform: 'win32',
      isProcessAlive: () => true,
      probeIdentity,
      killProcess,
      waitForDeath,
    });

    expect(outcome).toBe('stopped');
    expect(probeIdentity).toHaveBeenCalledWith(lockInfo);
    expect(killProcess).toHaveBeenCalledWith(4242, 'SIGTERM');
    await expect(fs.stat(daemonPidPath(root))).rejects.toThrow();
  });

  it('escalates to SIGKILL when the daemon ignores SIGTERM', async () => {
    const root = await project();
    await fs.writeFile(daemonPidPath(root), JSON.stringify(lockInfo));
    const killProcess = vi.fn();
    const waitForDeath = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const outcome = await stopCodeGraphDaemon(root, {
      env: {},
      platform: 'win32',
      isProcessAlive: () => true,
      probeIdentity: async () => true,
      killProcess,
      waitForDeath,
    });

    expect(outcome).toBe('stopped');
    expect(killProcess.mock.calls).toEqual([[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  });

  it('never signals a reused pid when the socket identity check fails', async () => {
    const root = await project();
    await fs.writeFile(daemonPidPath(root), JSON.stringify(lockInfo));
    const killProcess = vi.fn();

    const outcome = await stopCodeGraphDaemon(root, {
      env: {},
      platform: 'win32',
      isProcessAlive: () => true,
      probeIdentity: async () => false,
      killProcess,
      waitForDeath: async () => true,
    });

    expect(outcome).toBe('not-running');
    expect(killProcess).not.toHaveBeenCalled();
    await expect(fs.stat(daemonPidPath(root))).rejects.toThrow();
  });

  it('only cleans artifacts when the recorded process is already gone', async () => {
    const root = await project();
    await fs.writeFile(daemonPidPath(root), JSON.stringify(lockInfo));
    const killProcess = vi.fn();

    const outcome = await stopCodeGraphDaemon(root, {
      env: {},
      platform: 'win32',
      isProcessAlive: () => false,
      probeIdentity: async () => true,
      killProcess,
      waitForDeath: async () => true,
    });

    expect(outcome).toBe('not-running');
    expect(killProcess).not.toHaveBeenCalled();
    await expect(fs.stat(daemonPidPath(root))).rejects.toThrow();
  });

  it('reports no-daemon when no pid file exists', async () => {
    const root = await project();
    expect(await stopCodeGraphDaemon(root, { env: {} })).toBe('no-daemon');
  });
});
