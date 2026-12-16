import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { getMcpConfig } from '../opencode/mcp.js';
import { errorCodeOf } from './db-error.js';

const MAX_TOML_BYTES = 8 * 1024;
const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;
const primaryFileSchema = z.object({ alias: z.string().optional() });
const FILE_MODE = 0o600;

export const bindingFileNameOf = (alias: string): string => `dbhub-${alias}.toml`;

const bindingDirectoryOf = (directory: string): string => path.join(directory, '.opencode', 'dbhub');

type ConfigFailure = { ok: false; code: 'invalid' | 'io'; error: string };
type SafeResult = { ok: true; path: string | null } | ConfigFailure;
type WriteResult = { ok: true; path: string } | ConfigFailure;
type RootResult = { ok: true; path: string } | ConfigFailure;

const configError = (error: string, code: 'invalid' | 'io' = 'invalid'): ConfigFailure => ({
  ok: false,
  code,
  error,
});

const resolveProjectRoot = async (directory: string): Promise<RootResult> => {
  if (!path.isAbsolute(directory)) return configError('A binding needs an absolute project directory');
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) return configError('The project directory is not a directory');
    return { ok: true, path: await realpath(directory) };
  } catch (error) {
    const code = errorCodeOf(error);
    return configError(
      code === 'ENOENT' ? 'The project directory does not exist' : 'The project directory is unavailable',
      code === 'ENOENT' ? 'invalid' : 'io',
    );
  }
};

const resolveConfigDirectory = async (directory: string, create: boolean): Promise<SafeResult> => {
  const root = await resolveProjectRoot(directory);
  if (!root.ok) return root;
  let current = root.path;
  for (const segment of ['.opencode', 'dbhub']) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) return configError('The dbhub config directory must not be a symbolic link');
      if (!info.isDirectory()) return configError('The dbhub config path is not a directory');
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') return configError('The dbhub config directory is unavailable', 'io');
      if (!create) return { ok: true, path: null };
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (mkdirError) {
        return configError(
          mkdirError instanceof Error ? mkdirError.message : 'Could not create the dbhub config directory',
          'io',
        );
      }
    }
  }
  return { ok: true, path: current };
};

const ensureRegularTarget = async (directoryPath: string, fileName: string): Promise<WriteResult> => {
  const target = path.join(directoryPath, fileName);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) return configError('The binding config must not be a symbolic link');
    if (!info.isFile()) return configError('The binding config path is not a regular file');
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') return configError('The binding config is unavailable', 'io');
  }
  return { ok: true, path: target };
};

const writeSafeFile = async (directoryPath: string, fileName: string, content: string): Promise<WriteResult> => {
  const target = await ensureRegularTarget(directoryPath, fileName);
  if (!target.ok) return target;
  const temp = path.join(directoryPath, `${fileName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, content, { encoding: 'utf8', mode: FILE_MODE });
    await chmod(temp, FILE_MODE).catch(() => undefined);
    await rename(temp, target.path);
    return { ok: true, path: target.path };
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    return configError(error instanceof Error ? error.message : 'Could not write the binding config', 'io');
  }
};

export const bindingConfigPathOf = (directory: string, alias: string): string | null => {
  if (!path.isAbsolute(directory)) return null;
  if (!ALIAS_SLUG.test(alias)) return null;
  return path.join(bindingDirectoryOf(directory), bindingFileNameOf(alias));
};

export const writeBindingConfig = async (
  directory: string,
  alias: string,
  toml: string,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
  if (toml.trim() === '') return { ok: false, error: 'dbhub.toml payload is required' };
  if (Buffer.byteLength(toml, 'utf8') > MAX_TOML_BYTES) return { ok: false, error: 'dbhub.toml payload is too large' };
  if (!ALIAS_SLUG.test(alias)) return { ok: false, error: 'A binding needs an absolute project directory and a valid name' };
  const directoryResult = await resolveConfigDirectory(directory, true);
  if (!directoryResult.ok) return { ok: false, error: directoryResult.error };
  if (!directoryResult.path) return { ok: false, error: 'The dbhub config directory is unavailable' };
  const written = await writeSafeFile(directoryResult.path, bindingFileNameOf(alias), toml);
  if (!written.ok) return { ok: false, error: written.error };
  return { ok: true, path: written.path };
};

export const removeBindingConfig = async (
  directory: string,
  alias: string,
): Promise<{ ok: true; removed: boolean } | { ok: false; code: 'invalid' | 'io'; error: string }> => {
  if (!ALIAS_SLUG.test(alias)) return configError('A binding needs a valid name');
  const directoryResult = await resolveConfigDirectory(directory, false);
  if (!directoryResult.ok) return directoryResult;
  if (!directoryResult.path) return { ok: true, removed: false };
  const target = await ensureRegularTarget(directoryResult.path, bindingFileNameOf(alias));
  if (!target.ok) return target;
  try {
    await lstat(target.path);
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return { ok: true, removed: false };
    return configError('The binding config is unavailable', 'io');
  }
  try {
    await rm(target.path);
    return { ok: true, removed: true };
  } catch (error) {
    return configError(error instanceof Error ? error.message : 'Could not remove the binding config', 'io');
  }
};

const PRIMARY_FILE_NAME = 'primary.json';

export const primaryConfigPathOf = (directory: string): string | null => {
  if (!path.isAbsolute(directory)) return null;
  return path.join(bindingDirectoryOf(directory), PRIMARY_FILE_NAME);
};

const isDbhubEntry = (directory: string, alias: string): boolean => {
  try {
    const entry = getMcpConfig(`dbhub-${alias}`, directory);
    return entry !== null && entry.type === 'local' && (entry.command ?? []).some((part) => part.includes('@bytebase/dbhub'));
  } catch {
    return false;
  }
};

const bindingExists = async (directory: string, alias: string): Promise<boolean> => {
  if (!bindingConfigPathOf(directory, alias)) return false;
  const directoryResult = await resolveConfigDirectory(directory, false);
  if (directoryResult.ok && directoryResult.path) {
    const target = await ensureRegularTarget(directoryResult.path, bindingFileNameOf(alias));
    if (target.ok) {
      try {
        if ((await lstat(target.path)).isFile()) return true;
      } catch {
        void 0;
      }
    }
  }
  return isDbhubEntry(directory, alias);
};

export const readPrimaryBinding = async (directory: string): Promise<string | null> => {
  if (!path.isAbsolute(directory)) return null;
  const directoryResult = await resolveConfigDirectory(directory, false);
  if (!directoryResult.ok || !directoryResult.path) return null;
  const target = await ensureRegularTarget(directoryResult.path, PRIMARY_FILE_NAME);
  if (!target.ok) return null;
  try {
    const parsed = primaryFileSchema.safeParse(JSON.parse(await readFile(target.path, 'utf8')));
    const alias = parsed.success ? (parsed.data.alias ?? '').trim().toLowerCase() : '';
    if (!ALIAS_SLUG.test(alias)) return null;
    return (await bindingExists(directory, alias)) ? alias : null;
  } catch {
    return null;
  }
};

export const writePrimaryBinding = async (
  directory: string,
  alias: string | null,
): Promise<{ ok: true; alias: string | null } | { ok: false; error: string }> => {
  if (!path.isAbsolute(directory)) return { ok: false, error: 'A primary binding needs an absolute project directory' };
  if (alias !== null && !ALIAS_SLUG.test(alias)) return { ok: false, error: 'Invalid binding name' };
  if (alias !== null && !(await bindingExists(directory, alias))) {
    return { ok: false, error: 'That binding does not exist' };
  }
  const directoryResult = await resolveConfigDirectory(directory, alias !== null);
  if (!directoryResult.ok) return { ok: false, error: directoryResult.error };
  if (!directoryResult.path) return { ok: true, alias: null };
  const target = await ensureRegularTarget(directoryResult.path, PRIMARY_FILE_NAME);
  if (!target.ok) return { ok: false, error: target.error };
  if (alias === null) {
    try {
      await rm(target.path, { force: true });
      return { ok: true, alias: null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not clear the primary binding' };
    }
  }
  const written = await writeSafeFile(directoryResult.path, PRIMARY_FILE_NAME, JSON.stringify({ alias }));
  if (!written.ok) return { ok: false, error: written.error };
  return { ok: true, alias };
};
