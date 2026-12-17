import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeGraphInstaller } from './install-service.js';
import { managedCliPath, managedRoot, readManagedInstall } from './managed.js';
import { installPaths } from './install.js';
import type { CodeGraphRuntimeInfo } from './contracts.js';
import type { NpmRunInput, NpmRunResult } from './npm-runner.js';

const tempDirs: string[] = [];

const makeDataDir = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-installer-'));
  tempDirs.push(directory);
  return directory;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

const runtimeInfo = (overrides: Partial<CodeGraphRuntimeInfo> = {}): CodeGraphRuntimeInfo => ({
  found: false,
  source: null,
  version: null,
  minVersion: '1.6.3',
  recommendedVersion: '1.6.7',
  outdated: false,
  node: { binary: '/node', version: '24.1.0', source: 'host', supported: true },
  registry: { url: 'https://mirror.example/', source: 'policy', required: true },
  ...overrides,
});

const mirrorLine = 'http fetch GET 200 https://mirror.example/@colbymchenry/codegraph 12ms';

const installCli = (staging: string) => {
  const cli = managedCliPath(staging);
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, 'cli');
};

const stagingOf = (args: string[]) => {
  const staging = args[args.indexOf('--prefix') + 1];
  if (!staging) throw new Error('--prefix is missing from the npm arguments');
  return staging;
};

const setup = (overrides: {
  runner?: (input: NpmRunInput) => Promise<NpmRunResult>;
  resolveNpm?: () => { command: string; prefixArgs: string[]; viaShell: boolean } | null;
  registry?: () => { url: string | null; source: 'policy' | 'env' | 'profile' | 'npmrc' | 'default' };
  enterpriseMode?: () => boolean;
  verify?: (input: { cliPath: string; version: string }) => Promise<boolean>;
  runtime?: CodeGraphRuntimeInfo;
  lifecycleResetMs?: number;
} = {}) => {
  const dataDirectory = makeDataDir();
  const manager = {
    current: vi.fn(() => overrides.runtime ?? runtimeInfo()),
    invalidate: vi.fn(),
    refresh: vi.fn(async () => overrides.runtime ?? runtimeInfo()),
  };
  const onRuntimeChanged = vi.fn(async () => {});
  const installerDeps = {
    dataDirectory,
    manager,
    resolveNpm: overrides.resolveNpm ?? (() => ({ command: 'npm', prefixArgs: [], viaShell: false })),
    registry: overrides.registry ?? (() => ({ url: 'https://mirror.example/', source: 'policy' as const })),
    enterpriseMode: overrides.enterpriseMode ?? (() => true),
    runner: overrides.runner ?? (async (input: NpmRunInput) => {
      installCli(stagingOf(input.args));
      input.onLine(mirrorLine);
      return { code: 0, cancelled: false, timedOut: false };
    }),
    verify: overrides.verify ?? (async () => true),
    onRuntimeChanged,
  };
  const installer = createCodeGraphInstaller(overrides.lifecycleResetMs === undefined
    ? installerDeps
    : { ...installerDeps, lifecycleResetMs: overrides.lifecycleResetMs });
  return { installer, manager, onRuntimeChanged, dataDirectory };
};

const installedVersions = (dataDirectory: string) => {
  try {
    return fs.readdirSync(installPaths(dataDirectory).versions);
  } catch {
    return [];
  }
};

describe('install', () => {
  it('commits a verified staging directory and refreshes the runtime', async () => {
    const { installer, manager, onRuntimeChanged, dataDirectory } = setup();

    const started = installer.install();
    expect(started).toMatchObject({ state: 'installing', version: '1.6.7' });

    await vi.waitFor(() => expect(installer.info().install.state).toBe('done'));

    expect(readManagedInstall(dataDirectory)?.version).toBe('1.6.7');
    expect(installedVersions(dataDirectory)).toEqual(['1.6.7']);
    expect(manager.invalidate).toHaveBeenCalled();
    expect(manager.refresh).toHaveBeenCalled();
    expect(onRuntimeChanged).toHaveBeenCalledTimes(1);
    expect(installer.info().install.lines).toContain(mirrorLine);
  });

  it('deletes staging and keeps the previous version when npm fails', async () => {
    const { installer, onRuntimeChanged, dataDirectory } = setup({
      runner: async () => ({ code: 1, cancelled: false, timedOut: false }),
    });
    const previous = path.join(managedRoot(dataDirectory), 'versions', '1.6.6');
    installCli(previous);
    fs.writeFileSync(installPaths(dataDirectory).pointer, JSON.stringify({ version: '1.6.6', prefix: 'versions/1.6.6' }));

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error?.code).toBe('npm-failed');
    expect(installedVersions(dataDirectory)).toEqual(['1.6.6']);
    expect(readManagedInstall(dataDirectory)?.version).toBe('1.6.6');
    expect(onRuntimeChanged).not.toHaveBeenCalled();
  });

  it('names the cause from the npm log instead of only the exit code', async () => {
    const { installer } = setup({
      runner: async (input) => {
        input.onLine('npm error code E404');
        input.onLine('npm error 404 Not Found - GET https://mirror.example/@colbymchenry/codegraph');
        return { code: 1, cancelled: false, timedOut: false };
      },
    });

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error).toMatchObject({ code: 'npm-failed', reason: 'version-not-found' });
  });

  it('keeps an unknown reason when the log says nothing actionable', async () => {
    const { installer } = setup({
      runner: async () => ({ code: 1, cancelled: false, timedOut: false }),
    });

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error).toMatchObject({ code: 'npm-failed', reason: 'unknown' });
  });

  it('removes staging and reports cancellation', async () => {
    vi.useFakeTimers();
    try {
      const { installer, onRuntimeChanged, dataDirectory } = setup({
        lifecycleResetMs: 5,
        runner: (input) => new Promise((resolve) => {
          const finish = () => resolve({ code: null, cancelled: true, timedOut: false });
          if (input.signal?.aborted) return finish();
          input.signal?.addEventListener('abort', finish, { once: true });
        }),
      });

      installer.install();
      installer.cancel();
      await vi.waitFor(() => expect(installer.info().install.state).toBe('cancelled'));
      await vi.advanceTimersByTimeAsync(50);

      expect(installer.info().install.state).toBe('cancelled');
      expect(installedVersions(dataDirectory)).toEqual([]);
      expect(onRuntimeChanged).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a failure visible instead of resetting it to idle', async () => {
    vi.useFakeTimers();
    try {
      const { installer } = setup({
        lifecycleResetMs: 5,
        runner: async () => ({ code: 1, cancelled: false, timedOut: false }),
      });

      installer.install();
      await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));
      await vi.advanceTimersByTimeAsync(50);

      expect(installer.info().install).toMatchObject({ state: 'failed', error: { code: 'npm-failed' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a second install while one is running', async () => {
    const { installer } = setup({ runner: () => new Promise(() => {}) });

    installer.install();
    expect(() => installer.install()).toThrowError(expect.objectContaining({ code: 'install-in-progress' }));
    installer.cancel();
  });

  it('refuses to install in enterprise mode without a registry', () => {
    const { installer } = setup({ registry: () => ({ url: null, source: 'default' }) });

    expect(() => installer.install()).toThrowError(expect.objectContaining({ code: 'registry-required' }));
    expect(installer.info().policy).toMatchObject({ installAllowed: false, reason: 'registry-required' });
  });

  it('reports a missing npm instead of starting a job', () => {
    const { installer } = setup({ resolveNpm: () => null });

    expect(() => installer.install()).toThrowError(expect.objectContaining({ code: 'npm-missing' }));
    expect(installer.info()).toMatchObject({ npm: { found: false }, policy: { reason: 'npm-missing' } });
  });

  it('rejects a version that is not exact', () => {
    const { installer } = setup();

    expect(() => installer.install('^1.6.7')).toThrowError(expect.objectContaining({ code: 'invalid-version' }));
  });

  it('fails when npm fetched from a host that is not the mirror', async () => {
    const { installer, dataDirectory } = setup({
      runner: async (input) => {
        installCli(stagingOf(input.args));
        input.onLine('http fetch GET 200 https://registry.npmjs.org/@colbymchenry/codegraph 8ms');
        return { code: 0, cancelled: false, timedOut: false };
      },
    });

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error?.code).toBe('registry-host-mismatch');
    expect(installedVersions(dataDirectory)).toEqual([]);
  });

  it('remembers a foreign registry fetch even after the log tail rotates', async () => {
    const { installer, dataDirectory } = setup({
      runner: async (input) => {
        installCli(stagingOf(input.args));
        input.onLine('http fetch GET 200 https://registry.npmjs.org/@colbymchenry/codegraph 8ms');
        for (let index = 0; index < 250; index += 1) input.onLine(`live log line ${index}`);
        return { code: 0, cancelled: false, timedOut: false };
      },
    });

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error?.code).toBe('registry-host-mismatch');
    expect(installedVersions(dataDirectory)).toEqual([]);
  });

  it('fails when the installed CLI does not report the target version', async () => {
    const { installer } = setup({ verify: async () => false });

    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('failed'));

    expect(installer.info().install.error?.code).toBe('verify-failed');
  });
});

describe('uninstall', () => {
  it('removes a managed version and clears the pointer', async () => {
    const { installer, dataDirectory, manager } = setup();
    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('done'));

    const result = await installer.uninstall();

    expect(result.managed).toEqual({ activeVersion: null, versions: [] });
    expect(installedVersions(dataDirectory)).toEqual([]);
    expect(fs.existsSync(installPaths(dataDirectory).pointer)).toBe(false);
    expect(manager.invalidate).toHaveBeenCalledTimes(2);
  });

  it('refuses a version it does not manage', async () => {
    const { installer, dataDirectory } = setup();
    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('done'));

    await expect(installer.uninstall('1.4.0')).rejects.toMatchObject({ code: 'not-managed' });
    expect(installedVersions(dataDirectory)).toEqual(['1.6.7']);
  });

  it('removes every managed version when no version is named', async () => {
    const { installer, dataDirectory } = setup();
    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('done'));
    const older = path.join(managedRoot(dataDirectory), 'versions', '1.6.5');
    installCli(older);

    const result = await installer.uninstall();

    expect(result.managed).toEqual({ activeVersion: null, versions: [] });
    expect(installedVersions(dataDirectory)).toEqual([]);
  });
});

describe('info', () => {
  it('reports the install gate and the managed versions', async () => {
    const { installer } = setup();
    installer.install();
    await vi.waitFor(() => expect(installer.info().install.state).toBe('done'));

    expect(installer.info()).toMatchObject({
      npm: { found: true },
      managed: { activeVersion: '1.6.7', versions: [{ version: '1.6.7' }] },
      policy: { enterpriseMode: true, installAllowed: true, reason: null },
    });
  });
});
