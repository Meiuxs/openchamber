import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { compareVersions } from '../version-order.js';
import { isExactVersion } from './version.js';

export type ManagedInstall = {
  version: string;
  prefix: string;
  cliPath: string;
};

const POINTER_NAME = 'current.json';
const VERSIONS_DIR = 'versions';
const CLI_RELATIVE = path.join('node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');

const defaultExists = (candidate: string) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

export const managedRoot = (dataDirectory: string): string => path.join(dataDirectory, 'tools', 'codegraph');

export const managedCliPath = (prefix: string): string => path.join(prefix, CLI_RELATIVE);

const versionsDirectory = (dataDirectory: string) => path.join(managedRoot(dataDirectory), VERSIONS_DIR);

const installOf = (dataDirectory: string, version: string): ManagedInstall => {
  const prefix = path.join(versionsDirectory(dataDirectory), version);
  return { version, prefix, cliPath: managedCliPath(prefix) };
};

export const listManagedVersions = (
  dataDirectory: string,
  exists: (path: string) => boolean = defaultExists,
): ManagedInstall[] => {
  let entries: string[];
  try {
    entries = fs.readdirSync(versionsDirectory(dataDirectory));
  } catch {
    return [];
  }

  return entries
    .filter((entry) => isExactVersion(entry))
    .map((version) => installOf(dataDirectory, version))
    .filter((install) => exists(install.cliPath))
    .sort((left, right) => compareVersions(right.version, left.version));
};

const pointerSchema = z.object({ version: z.string(), prefix: z.string() });

export const readManagedInstall = (
  dataDirectory: string,
  exists: (path: string) => boolean = defaultExists,
): ManagedInstall | null => {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(managedRoot(dataDirectory), POINTER_NAME), 'utf8');
  } catch {
    return null;
  }

  let pointer: unknown;
  try {
    pointer = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = pointerSchema.safeParse(pointer);
  if (!parsed.success) return null;
  const { version, prefix } = parsed.data;
  if (!isExactVersion(version)) return null;
  if (prefix !== `${VERSIONS_DIR}/${version}`) return null;

  const install = installOf(dataDirectory, version);
  if (exists(install.cliPath)) return install;
  return listManagedVersions(dataDirectory, exists)[0] ?? null;
};

export const writeManagedPointer = async (dataDirectory: string, version: string): Promise<void> => {
  if (!isExactVersion(version)) throw new Error('a managed pointer needs an exact version');
  const root = managedRoot(dataDirectory);
  await fs.promises.mkdir(root, { recursive: true });
  const target = path.join(root, POINTER_NAME);
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.promises.writeFile(temporary, JSON.stringify({ version, prefix: `${VERSIONS_DIR}/${version}` }, null, 2));
  await fs.promises.rename(temporary, target);
};

export const removeManagedVersion = async (dataDirectory: string, version: string): Promise<void> => {
  if (!isExactVersion(version)) throw new Error('only an exact managed version can be removed');
  const target = path.join(versionsDirectory(dataDirectory), version);
  if (path.dirname(target) !== versionsDirectory(dataDirectory)) throw new Error('version escapes the managed directory');
  await fs.promises.rm(target, { recursive: true, force: true });
};
