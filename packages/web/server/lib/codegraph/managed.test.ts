import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  listManagedVersions,
  managedCliPath,
  managedRoot,
  readManagedInstall,
  removeManagedVersion,
  writeManagedPointer,
} from './managed.js';

const tempDirs: string[] = [];

const makeDataDir = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-managed-'));
  tempDirs.push(directory);
  return directory;
};

const installFakeVersion = (dataDirectory: string, version: string) => {
  const prefix = path.join(managedRoot(dataDirectory), 'versions', version);
  const cliPath = managedCliPath(prefix);
  fs.mkdirSync(path.dirname(cliPath), { recursive: true });
  fs.writeFileSync(cliPath, '');
  return { version, prefix, cliPath };
};

const writePointer = (dataDirectory: string, value: { version: string; prefix: string }) => {
  fs.mkdirSync(managedRoot(dataDirectory), { recursive: true });
  fs.writeFileSync(path.join(managedRoot(dataDirectory), 'current.json'), JSON.stringify(value));
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('managed installs', () => {
  it('reads the install the pointer names', () => {
    const dataDirectory = makeDataDir();
    const install = installFakeVersion(dataDirectory, '1.6.7');
    writePointer(dataDirectory, { version: '1.6.7', prefix: 'versions/1.6.7' });

    expect(readManagedInstall(dataDirectory)).toEqual(install);
  });

  it('returns null for a pointer that is not valid JSON', () => {
    const dataDirectory = makeDataDir();
    installFakeVersion(dataDirectory, '1.6.7');
    fs.mkdirSync(managedRoot(dataDirectory), { recursive: true });
    fs.writeFileSync(path.join(managedRoot(dataDirectory), 'current.json'), '{not json');

    expect(readManagedInstall(dataDirectory)).toBeNull();
  });

  it('returns null for a pointer whose prefix is outside versions/', () => {
    const dataDirectory = makeDataDir();
    installFakeVersion(dataDirectory, '1.6.7');
    writePointer(dataDirectory, { version: '1.6.7', prefix: '../1.6.7' });

    expect(readManagedInstall(dataDirectory)).toBeNull();
  });

  it('falls back to the highest valid version when the pointed CLI is missing', () => {
    const dataDirectory = makeDataDir();
    const older = installFakeVersion(dataDirectory, '1.6.5');
    const newer = installFakeVersion(dataDirectory, '1.6.7');
    writePointer(dataDirectory, { version: '1.6.7', prefix: 'versions/1.6.7' });
    fs.rmSync(newer.cliPath);

    expect(readManagedInstall(dataDirectory)).toEqual(older);
  });

  it('lists installed versions newest first and ignores other directory names', () => {
    const dataDirectory = makeDataDir();
    installFakeVersion(dataDirectory, '1.6.5');
    installFakeVersion(dataDirectory, '1.6.7');
    installFakeVersion(dataDirectory, '1.6.6');
    fs.mkdirSync(path.join(managedRoot(dataDirectory), 'versions', 'staging-123'), { recursive: true });

    expect(listManagedVersions(dataDirectory).map((install) => install.version)).toEqual(['1.6.7', '1.6.6', '1.6.5']);
  });

  it('writes the pointer atomically and can read it back', async () => {
    const dataDirectory = makeDataDir();
    const install = installFakeVersion(dataDirectory, '1.6.7');

    await writeManagedPointer(dataDirectory, '1.6.7');

    expect(readManagedInstall(dataDirectory)).toEqual(install);
  });

  it('removes one version without touching the others', async () => {
    const dataDirectory = makeDataDir();
    installFakeVersion(dataDirectory, '1.6.5');
    installFakeVersion(dataDirectory, '1.6.7');

    await removeManagedVersion(dataDirectory, '1.6.7');

    expect(fs.existsSync(path.join(managedRoot(dataDirectory), 'versions', '1.6.7'))).toBe(false);
    expect(fs.existsSync(path.join(managedRoot(dataDirectory), 'versions', '1.6.5'))).toBe(true);
  });

  it('refuses to remove anything that is not an exact version', async () => {
    const dataDirectory = makeDataDir();

    await expect(removeManagedVersion(dataDirectory, '..')).rejects.toThrow();
    expect(fs.existsSync(managedRoot(dataDirectory))).toBe(false);
  });
});
