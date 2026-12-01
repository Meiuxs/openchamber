import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { buildInstallArgs, buildIsolatedNpmrc, cleanupStaging, commitManagedInstall, installPaths } from './install.js';
import { managedCliPath, managedRoot, readManagedInstall } from './managed.js';

const tempDirs: string[] = [];

const makeDataDir = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-install-'));
  tempDirs.push(directory);
  return directory;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('install layout', () => {
  it('keeps managed versions under the data directory', () => {
    expect(installPaths('/data')).toEqual({
      root: path.join('/data', 'tools', 'codegraph'),
      versions: path.join('/data', 'tools', 'codegraph', 'versions'),
      pointer: path.join('/data', 'tools', 'codegraph', 'current.json'),
    });
  });
});

describe('buildInstallArgs', () => {
  it('isolates npm configuration and keeps the log readable', () => {
    const args = buildInstallArgs({ staging: '/data/tools/codegraph/versions/.staging-1', version: '1.6.7', registry: 'https://mirror.example/' });

    expect(args).toContain('@colbymchenry/codegraph@1.6.7');
    expect(args).toContain('--ignore-scripts');
    expect(args).toContain('--no-audit');
    expect(args).toContain('--no-fund');
    expect(args).toContain('--loglevel=http');
    expect(args).toContain('--userconfig');
    expect(args).toContain('--globalconfig');
    expect(args).toContain('--registry');
    expect(args[args.indexOf('--registry') + 1]).toBe('https://mirror.example/');
  });

  it('rejects a version that is not exact', () => {
    expect(() => buildInstallArgs({ staging: '/staging', version: '^1.6.7', registry: null })).toThrow();
  });
});

describe('buildIsolatedNpmrc', () => {
  it('pins both the default and the scoped registry', () => {
    const npmrc = buildIsolatedNpmrc('https://mirror.example/');

    expect(npmrc).toContain('registry=https://mirror.example/');
    expect(npmrc).toContain('@colbymchenry:registry=https://mirror.example/');
  });
});

describe('cleanupStaging', () => {
  it('removes leftovers from an interrupted install and keeps committed versions', async () => {
    const dataDirectory = makeDataDir();
    const versions = installPaths(dataDirectory).versions;
    const leftover = path.join(versions, '.staging-123-abcd');
    const committed = path.join(versions, '1.6.7');
    fs.mkdirSync(leftover, { recursive: true });
    fs.mkdirSync(committed, { recursive: true });

    await cleanupStaging(dataDirectory);

    expect(fs.existsSync(leftover)).toBe(false);
    expect(fs.existsSync(committed)).toBe(true);
  });
});

describe('commitManagedInstall', () => {
  it('moves the staged prefix into place and points at it', async () => {
    const dataDirectory = makeDataDir();
    const staging = path.join(installPaths(dataDirectory).versions, '.staging-1');
    const cliPath = managedCliPath(staging);
    fs.mkdirSync(path.dirname(cliPath), { recursive: true });
    fs.writeFileSync(cliPath, '');

    const install = await commitManagedInstall({ dataDirectory, staging, version: '1.6.7' });

    expect(install.cliPath).toBe(managedCliPath(path.join(managedRoot(dataDirectory), 'versions', '1.6.7')));
    expect(fs.existsSync(install.cliPath)).toBe(true);
    expect(readManagedInstall(dataDirectory)).toEqual(install);
  });

  it('replaces an existing version without leaving the pointer broken', async () => {
    const dataDirectory = makeDataDir();
    const existing = path.join(managedRoot(dataDirectory), 'versions', '1.6.7');
    fs.mkdirSync(path.dirname(managedCliPath(existing)), { recursive: true });
    fs.writeFileSync(managedCliPath(existing), 'old');
    const staging = path.join(managedRoot(dataDirectory), 'versions', '.staging-2');
    fs.mkdirSync(path.dirname(managedCliPath(staging)), { recursive: true });
    fs.writeFileSync(managedCliPath(staging), 'new');

    await commitManagedInstall({ dataDirectory, staging, version: '1.6.7' });

    expect(fs.readFileSync(managedCliPath(existing), 'utf8')).toBe('new');
  });

  it('refuses an invalid version', async () => {
    const dataDirectory = makeDataDir();
    await expect(commitManagedInstall({ dataDirectory, staging: '/staging', version: '../x' })).rejects.toThrow();
  });
});
