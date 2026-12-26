import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { errorCodeOf } from './db-error.js';

const FILE_NAME = 'dbhub-options.json';

const optionsSchema = z.object({
  defaultMaxRows: z.number().int().min(0),
  exportDir: z.string(),
  announceAccessPolicy: z.boolean(),
});

export type DbhubOptions = z.infer<typeof optionsSchema>;

export const DBHUB_OPTION_DEFAULTS: DbhubOptions = {
  defaultMaxRows: 200,
  exportDir: '',
  announceAccessPolicy: true,
};

export const dbhubOptionsPathOf = (dataDir: string): string => path.join(dataDir, FILE_NAME);

export const readDbhubOptions = async (env: NodeJS.ProcessEnv = process.env): Promise<DbhubOptions> => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  const dataDir = configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
  try {
    const parsed: unknown = JSON.parse(await readFile(dbhubOptionsPathOf(dataDir), 'utf8'));
    const result = optionsSchema.safeParse(parsed);
    return result.success ? result.data : { ...DBHUB_OPTION_DEFAULTS };
  } catch {
    return { ...DBHUB_OPTION_DEFAULTS };
  }
};

export const writeDbhubOptions = async (options: DbhubOptions, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: true; options: DbhubOptions } | { ok: false; error: string }> => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  const dataDir = configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid database options' };
  const dirProblem = await validateExportDirWritable(parsed.data.exportDir, dataDir);
  if (dirProblem) return { ok: false, error: dirProblem };
  try {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const target = dbhubOptionsPathOf(dataDir);
    const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, `${JSON.stringify(parsed.data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, target);
    return { ok: true, options: parsed.data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Could not save database options' };
  }
};

export const resolveDbhubExportDir = (configured: string, dataDir: string): string => {
  const value = configured.trim();
  if (value === '') return path.join(dataDir, 'dbhub-exports');
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return path.isAbsolute(value) ? value : path.resolve(dataDir, value);
};

const validateExportDirWritable = async (configured: string, dataDir: string): Promise<string | null> => {
  const target = resolveDbhubExportDir(configured, dataDir);
  try {
    await mkdir(target, { recursive: true, mode: 0o700 });
    const probe = path.join(target, `.openchamber-dbhub-write-test-${process.pid}-${randomBytes(4).toString('hex')}`);
    await writeFile(probe, 'ok', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rm(probe, { force: true });
    return null;
  } catch (error) {
    const code = errorCodeOf(error) ?? '';
    return `The export directory is not writable${code ? ` (${code})` : ''}: ${target}`;
  }
};
