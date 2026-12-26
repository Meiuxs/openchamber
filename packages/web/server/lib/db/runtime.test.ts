import { expect, test } from 'vitest';

import {
  assessDbhubVersion,
  dbhubManagedExecutable,
  dbhubManagedInstallRoot,
  dbhubPackageSpecOf,
  normalizeDbhubVersion,
  resolveDbhubRuntime,
} from './runtime.js';

test('an empty version defaults to the pinned tested version', () => {
  expect(normalizeDbhubVersion(undefined)).toBe('2.2.0');
  expect(normalizeDbhubVersion('')).toBe('2.2.0');
  expect(normalizeDbhubVersion('  ')).toBe('2.2.0');
  expect(normalizeDbhubVersion(' 2.1.0 ')).toBe('2.1.0');
  expect(normalizeDbhubVersion('latest')).toBe('latest');
});

test('a pinned version maps to a pinned npm spec and latest stays unpinned', () => {
  expect(dbhubPackageSpecOf('2.2.0')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.2.0' });
  expect(dbhubPackageSpecOf('')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.2.0' });
  expect(dbhubPackageSpecOf('latest')).toEqual({ ok: true, spec: '@bytebase/dbhub' });
  expect(dbhubPackageSpecOf('2.1.0-beta.1')).toEqual({ ok: true, spec: '@bytebase/dbhub@2.1.0-beta.1' });
  expect(dbhubPackageSpecOf('2.1; rm -rf /').ok).toBe(false);
});

test('the tested version needs no assessment warning', () => {
  expect(assessDbhubVersion('2.2.0', { readonly: true, ssh: false })).toEqual({ ok: true });
  expect(assessDbhubVersion('', { readonly: true, ssh: true })).toEqual({ ok: true });
});

test('versions below 1.0.0 are rejected', () => {
  const result = assessDbhubVersion('0.9.9', { readonly: false, ssh: false });
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/1\.0\.0/);
});

test('readonly and ssh require dbhub 1.4.0 or newer', () => {
  const readonly = assessDbhubVersion('1.3.9', { readonly: true, ssh: false });
  expect(readonly.ok).toBe(false);
  expect(readonly.error).toMatch(/readonly/);
  expect(readonly.error).toMatch(/1\.4\.0/);

  const ssh = assessDbhubVersion('1.2.0', { readonly: false, ssh: true });
  expect(ssh.ok).toBe(false);
  expect(ssh.error).toMatch(/SSH/);

  const both = assessDbhubVersion('1.0.0', { readonly: true, ssh: true });
  expect(both.ok).toBe(false);
  expect(both.error).toMatch(/readonly/);
  expect(both.error).toMatch(/SSH/);

  const prerelease = assessDbhubVersion('1.4.0-beta.1', { readonly: true, ssh: false });
  expect(prerelease.ok).toBe(false);
});

test('old versions are a warning when readonly and ssh are not used', () => {
  const result = assessDbhubVersion('1.2.0', { readonly: false, ssh: false });
  expect(result.ok).toBe(true);
  expect(result.warning).toMatch(/2\.2\.0/);
});

test('untested versions warn instead of failing', () => {
  const result = assessDbhubVersion('2.1.0', { readonly: true, ssh: false });
  expect(result.ok).toBe(true);
  expect(result.warning).toMatch(/not been tested/);

  const latest = assessDbhubVersion('latest', { readonly: true, ssh: false });
  expect(latest.ok).toBe(true);
  expect(latest.warning).toMatch(/latest/);
});

test('an invalid version is rejected', () => {
  const result = assessDbhubVersion('2.1; rm -rf /', { readonly: false, ssh: false });
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/Invalid dbhub version/);
});

const existsIn = (...candidates: string[]): ((candidate: string) => boolean) => {
  const present = new Set(candidates);
  return (candidate) => present.has(candidate);
};

const managedLinuxPaths = (dataDir = '/data', version = '2.2.0') => {
  const installRoot = dbhubManagedInstallRoot(dataDir, version, 'linux');
  return { installRoot, executable: dbhubManagedExecutable(installRoot, 'linux') };
};

test('resolution prefers an explicit override that exists', () => {
  const managed = managedLinuxPaths();
  const result = resolveDbhubRuntime({
    env: { OPENCHAMBER_DBHUB_BIN: '/custom/dbhub', PATH: '/usr/bin' },
    platform: 'linux',
    dataDir: '/data',
    exists: existsIn('/custom/dbhub', '/usr/bin/dbhub', managed.executable),
  });
  expect(result).toEqual({
    kind: 'override',
    executable: '/custom/dbhub',
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });
});

test('a missing override falls through to PATH and PATH beats managed', () => {
  const managed = managedLinuxPaths();
  const result = resolveDbhubRuntime({
    env: { OPENCHAMBER_DBHUB_BIN: '/missing/dbhub', PATH: '/usr/bin' },
    platform: 'linux',
    dataDir: '/data',
    exists: existsIn('/usr/bin/dbhub', managed.executable),
  });
  expect(result).toEqual({
    kind: 'path',
    executable: '/usr/bin/dbhub',
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });
});

test('pathEntries overrides the PATH environment for lookup', () => {
  const result = resolveDbhubRuntime({
    env: { PATH: '/usr/bin' },
    platform: 'linux',
    pathEntries: ['/opt/dbhub/bin'],
    exists: existsIn('/opt/dbhub/bin/dbhub'),
  });
  expect(result.kind).toBe('path');
  expect(result.executable).toBe('/opt/dbhub/bin/dbhub');
});

test('a mise or global install is used before the managed install', () => {
  const managed = managedLinuxPaths();
  const globalPath = '/home/u/.local/share/mise/shims/dbhub';
  const result = resolveDbhubRuntime({
    env: { HOME: '/home/u', PATH: '/usr/bin' },
    platform: 'linux',
    dataDir: '/data',
    exists: existsIn(globalPath, managed.executable),
  });
  expect(result).toEqual({
    kind: 'global',
    executable: globalPath,
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });
});

test('a managed install is used when no user dbhub exists', () => {
  const managed = managedLinuxPaths();
  const result = resolveDbhubRuntime({
    env: { PATH: '/usr/bin' },
    platform: 'linux',
    dataDir: '/data',
    exists: existsIn(managed.executable),
  });
  expect(result).toEqual({
    kind: 'managed',
    executable: managed.executable,
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
    installRoot: managed.installRoot,
  });
  expect(managed.executable).toBe('/data/tools/dbhub/2.2.0/node_modules/.bin/dbhub');
});

test('the data directory defaults to OPENCHAMBER_DATA_DIR when no override is provided', () => {
  const managed = managedLinuxPaths('/srv/openchamber');
  const result = resolveDbhubRuntime({
    env: { OPENCHAMBER_DATA_DIR: '/srv/openchamber', PATH: '' },
    platform: 'linux',
    exists: existsIn(managed.executable),
  });
  expect(result.kind).toBe('managed');
  expect(result.executable).toBe(managed.executable);
});

test('the fallback uses npx when no local executable is found', () => {
  const result = resolveDbhubRuntime({
    env: { PATH: '/usr/bin' },
    platform: 'linux',
    dataDir: '/data',
    exists: () => false,
  });
  expect(result).toEqual({
    kind: 'npx',
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });
});

test('an explicit version resolves its managed root and package spec', () => {
  const managed = managedLinuxPaths('/data', '2.1.0');
  const result = resolveDbhubRuntime({
    env: {},
    platform: 'linux',
    dataDir: '/data',
    version: '2.1.0',
    exists: existsIn(managed.executable),
  });
  expect(result).toEqual({
    kind: 'managed',
    executable: managed.executable,
    packageSpec: '@bytebase/dbhub@2.1.0',
    version: '2.1.0',
    installRoot: managed.installRoot,
  });

  const latest = resolveDbhubRuntime({
    env: {},
    platform: 'linux',
    dataDir: '/data',
    version: 'latest',
    exists: () => false,
  });
  expect(latest).toEqual({
    kind: 'npx',
    packageSpec: '@bytebase/dbhub',
    version: 'latest',
  });
});

test('an invalid version falls back to the pinned default resolution', () => {
  const result = resolveDbhubRuntime({
    env: {},
    platform: 'linux',
    dataDir: '/data',
    version: '2.1; rm -rf /',
    exists: () => false,
  });
  expect(result).toEqual({
    kind: 'npx',
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });
});

test('windows resolves PATH shims and the managed cmd shim', () => {
  const onPath = resolveDbhubRuntime({
    env: { PATH: 'C:\\tools;D:\\bin', PATHEXT: '.cmd;.exe' },
    platform: 'win32',
    dataDir: 'C:\\data',
    exists: existsIn('C:\\tools\\dbhub.cmd'),
  });
  expect(onPath).toEqual({
    kind: 'path',
    executable: 'C:\\tools\\dbhub.cmd',
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
  });

  const installRoot = dbhubManagedInstallRoot('C:\\data', '2.2.0', 'win32');
  const executable = dbhubManagedExecutable(installRoot, 'win32');
  expect(executable).toBe('C:\\data\\tools\\dbhub\\2.2.0\\node_modules\\.bin\\dbhub.cmd');
  const managed = resolveDbhubRuntime({
    env: { PATH: '' },
    platform: 'win32',
    dataDir: 'C:\\data',
    exists: existsIn(executable),
  });
  expect(managed).toEqual({
    kind: 'managed',
    executable,
    packageSpec: '@bytebase/dbhub@2.2.0',
    version: '2.2.0',
    installRoot,
  });
});
