import fs from 'node:fs/promises';
import path from 'node:path';

import { isExactVersion } from './version.js';
import { managedCliPath, managedRoot, writeManagedPointer } from './managed.js';
import type { ManagedInstall } from './managed.js';

const STAGING_PREFIX = '.staging-';
const PACKAGE_NAME = '@colbymchenry/codegraph';

export type InstallPaths = { root: string; versions: string; pointer: string };

export const installPaths = (dataDirectory: string): InstallPaths => {
  const root = managedRoot(dataDirectory);
  return { root, versions: path.join(root, 'versions'), pointer: path.join(root, 'current.json') };
};

export const stagingPrefix = (paths: InstallPaths, suffix: string): string => path.join(paths.versions, `${STAGING_PREFIX}${suffix}`);

export const cleanupStaging = async (dataDirectory: string): Promise<void> => {
  const { versions } = installPaths(dataDirectory);
  const entries = await fs.readdir(versions).catch(() => []);
  await Promise.all(entries
    .filter((name) => name.startsWith(STAGING_PREFIX))
    .map((name) => fs.rm(path.join(versions, name), { recursive: true, force: true }).catch(() => {})));
};

export const buildIsolatedNpmrc = (registry: string): string => [
  `registry=${registry}`,
  `@colbymchenry:registry=${registry}`,
  '',
].join('\n');

export const buildInstallArgs = ({
  staging,
  version,
  registry,
}: {
  staging: string;
  version: string;
  registry: string | null;
}): string[] => {
  if (!isExactVersion(version)) throw new Error('only an exact CodeGraph version can be installed');
  const npmrc = path.join(staging, '.npmrc');
  const args = [
    'install',
    '--prefix',
    staging,
    `${PACKAGE_NAME}@${version}`,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--loglevel=http',
    '--userconfig',
    npmrc,
    '--globalconfig',
    npmrc,
  ];
  if (registry) args.push('--registry', registry);
  return args;
};

const exists = async (target: string): Promise<boolean> => fs.stat(target).then(() => true).catch(() => false);

export const commitManagedInstall = async ({
  dataDirectory,
  staging,
  version,
}: {
  dataDirectory: string;
  staging: string;
  version: string;
}): Promise<ManagedInstall> => {
  if (!isExactVersion(version)) throw new Error('only an exact CodeGraph version can be committed');
  const target = path.join(installPaths(dataDirectory).versions, version);
  await fs.mkdir(path.dirname(target), { recursive: true });

  let backup: string | null = null;
  if (await exists(target)) {
    backup = `${target}.old-${process.pid}-${Date.now()}`;
    await fs.rename(target, backup);
  }

  try {
    await fs.rename(staging, target);
  } catch (error) {
    if (backup) await fs.rename(backup, target).catch(() => {});
    throw error;
  }

  if (backup) await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
  await writeManagedPointer(dataDirectory, version);

  return { version, prefix: target, cliPath: managedCliPath(target) };
};
