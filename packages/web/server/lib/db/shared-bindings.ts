import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const SHARED_BINDING_DIR_NAME = 'dbhub-shared';
export const MAX_SHARED_TOML_BYTES = 8 * 1024;

const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ENGINE_SCHEMA = z.enum(['mysql', 'postgresql']);
const SSL_SCHEMA = z.enum(['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full']);
export const MAX_SCOPE_PROJECTS = 200;
export const MAX_PROJECT_ID_LENGTH = 512;
const PROJECT_IDS_SCHEMA = z.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH)).min(1).max(MAX_SCOPE_PROJECTS);

const RECORD_SCHEMA = z.object({
  version: z.literal(1),
  alias: z.string().regex(ALIAS_SLUG),
  engine: ENGINE_SCHEMA,
  host: z.string().trim().min(1).max(255),
  port: z.string().regex(/^\d{1,5}$/),
  database: z.string().trim().min(1).max(255),
  username: z.string().max(255),
  password: z.string().max(1024),
  sslMode: SSL_SCHEMA,
  projectIds: PROJECT_IDS_SCHEMA.optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type SharedDbEngine = z.infer<typeof ENGINE_SCHEMA>;
export type SharedDbSslMode = z.infer<typeof SSL_SCHEMA>;

export interface SharedBindingInput {
  alias: string;
  engine: SharedDbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: SharedDbSslMode;
  tomlReadonly: string;
  tomlReadwrite: string;
  projectIds?: string[] | undefined;
}

export interface SharedBindingRecord extends Omit<SharedBindingInput, 'tomlReadonly' | 'tomlReadwrite'> {
  version: 1;
  createdAt: string;
  updatedAt: string;
  readonlyConfigPath: string;
  readwriteConfigPath: string;
}

export type SharedBindingResult<T> =
  | { ok: true; definition: T }
  | { ok: false; code: 'invalid' | 'exists' | 'not-found' | 'io'; error: string };

export const sharedDirectoryOf = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  const root = configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
  return path.join(root, SHARED_BINDING_DIR_NAME);
};

export const sharedConfigPathOf = (
  directory: string,
  slug: string,
  mode: 'readonly' | 'readwrite',
): string | null => {
  if (!path.isAbsolute(directory) || !ALIAS_SLUG.test(slug)) return null;
  return path.join(directory, `${slug}.${mode}.toml`);
};

const connectionOf = (input: SharedBindingInput) => ({
  alias: input.alias,
  engine: input.engine,
  host: input.host.trim(),
  port: input.port.trim(),
  database: input.database.trim(),
  username: input.username,
  password: input.password,
  sslMode: input.sslMode,
});

const validationError = (error: string): SharedBindingResult<never> => ({ ok: false, code: 'invalid', error });

const normalizeProjectIds = (projectIds: string[] | undefined): string[] | undefined =>
  projectIds === undefined ? undefined : Array.from(new Set(projectIds));

const validateProjectIds = (projectIds: string[] | undefined): SharedBindingResult<never> | null => {
  if (projectIds === undefined) return null;
  if (projectIds.length === 0) return validationError('Choose at least one project');
  if (projectIds.length > MAX_SCOPE_PROJECTS) return validationError('Too many projects');
  if (projectIds.some((id) => id.trim() === '' || id.length > MAX_PROJECT_ID_LENGTH)) {
    return validationError('A project id is not valid');
  }
  return null;
};

const validateInput = (input: SharedBindingInput): SharedBindingResult<never> | null => {
  if (!ALIAS_SLUG.test(input.alias)) return validationError('A shared database needs a valid name');
  if (!ENGINE_SCHEMA.safeParse(input.engine).success) return validationError('Unsupported database engine');
  if (!SSL_SCHEMA.safeParse(input.sslMode).success) return validationError('Unsupported SSL mode');
  if (input.host.trim() === '') return validationError('Host is required');
  if (input.database.trim() === '') return validationError('Database is required');
  if (!/^\d{1,5}$/.test(input.port.trim())) return validationError('Port must be a number');
  const port = Number(input.port.trim());
  if (port < 1 || port > 65535) return validationError('Port must be between 1 and 65535');
  const projectIdsInvalid = validateProjectIds(input.projectIds);
  if (projectIdsInvalid) return projectIdsInvalid;
  for (const [label, toml, readonly] of [
    ['read-only', input.tomlReadonly, true],
    ['read/write', input.tomlReadwrite, false],
  ] as const) {
    if (toml.trim() === '') return validationError(`The ${label} config is required`);
    if (Buffer.byteLength(toml, 'utf8') > MAX_SHARED_TOML_BYTES) return validationError(`The ${label} config is too large`);
    if (!toml.includes('[[sources]]') || !/dsn\s*=/.test(toml)) return validationError(`The ${label} config is incomplete`);
    if (!toml.includes(`readonly = ${readonly ? 'true' : 'false'}`)) {
      return validationError(`The ${label} config has the wrong readonly mode`);
    }
  }
  return null;
};

const fileExists = async (target: string): Promise<boolean> => {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
};

export const createSharedBindingStore = (directory: string = sharedDirectoryOf()) => {
  const jsonPathOf = (slug: string) => path.join(directory, `${slug}.json`);

  const writeAtomic = async (target: string, content: string): Promise<void> => {
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, target);
  };

  const withPaths = (
    record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>,
  ): SharedBindingRecord => ({
    ...record,
    readonlyConfigPath: sharedConfigPathOf(directory, record.alias, 'readonly')
      ?? path.join(directory, `${record.alias}.readonly.toml`),
    readwriteConfigPath: sharedConfigPathOf(directory, record.alias, 'readwrite')
      ?? path.join(directory, `${record.alias}.readwrite.toml`),
  });

  const read = async (slug: string): Promise<SharedBindingRecord | null> => {
    if (!ALIAS_SLUG.test(slug)) return null;
    let text: string;
    try {
      text = await readFile(jsonPathOf(slug), 'utf8');
    } catch {
      return null;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      return null;
    }
    const parsed = RECORD_SCHEMA.safeParse(parsedJson);
    if (!parsed.success || parsed.data.alias !== slug) return null;
    return withPaths(parsed.data);
  };

  const list = async (): Promise<SharedBindingRecord[]> => {
    let names: string[];
    try {
      names = await readdir(directory);
    } catch {
      return [];
    }
    const records = await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) => read(name.slice(0, -'.json'.length))),
    );
    return records
      .filter((record): record is SharedBindingRecord => record !== null)
      .sort((left, right) => left.alias.localeCompare(right.alias));
  };

  const writeFiles = async (
    input: SharedBindingInput,
    record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>,
  ): Promise<SharedBindingRecord> => {
    await mkdir(directory, { recursive: true });
    const resolved = withPaths(record);
    await writeAtomic(resolved.readonlyConfigPath, input.tomlReadonly);
    await writeAtomic(resolved.readwriteConfigPath, input.tomlReadwrite);
    await writeAtomic(jsonPathOf(record.alias), JSON.stringify(record, null, 2));
    return resolved;
  };

  const create = async (input: SharedBindingInput): Promise<SharedBindingResult<SharedBindingRecord>> => {
    const normalized = {
      ...input,
      alias: input.alias.trim().toLowerCase(),
      projectIds: normalizeProjectIds(input.projectIds),
    };
    const invalid = validateInput(normalized);
    if (invalid) return invalid;
    if (await fileExists(jsonPathOf(normalized.alias))) {
      return { ok: false, code: 'exists', error: 'A shared database with this name already exists' };
    }
    const now = new Date().toISOString();
    const record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'> = {
      ...connectionOf(normalized),
      version: 1 as const,
      createdAt: now,
      updatedAt: now,
    };
    if (normalized.projectIds) record.projectIds = normalized.projectIds;
    try {
      return { ok: true, definition: await writeFiles(normalized, record) };
    } catch (error) {
      return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
    }
  };

  const update = async (slug: string, input: SharedBindingInput): Promise<SharedBindingResult<SharedBindingRecord>> => {
    const existing = await read(slug);
    if (!existing) return { ok: false, code: 'not-found', error: 'That shared database does not exist' };
    const normalized = {
      ...input,
      alias: slug,
      projectIds: normalizeProjectIds(input.projectIds),
    };
    const invalid = validateInput(normalized);
    if (invalid) return invalid;
    const record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'> = {
      ...connectionOf(normalized),
      version: 1 as const,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    if (normalized.projectIds) record.projectIds = normalized.projectIds;
    try {
      return { ok: true, definition: await writeFiles(normalized, record) };
    } catch (error) {
      return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
    }
  };

  const remove = async (slug: string): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
    if (!ALIAS_SLUG.test(slug)) return { ok: true, removed: false };
    const existing = await read(slug);
    if (!existing) return { ok: true, removed: false };
    try {
      await rm(jsonPathOf(slug), { force: true });
      await rm(existing.readonlyConfigPath, { force: true });
      await rm(existing.readwriteConfigPath, { force: true });
      return { ok: true, removed: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' };
    }
  };

  return { list, read, create, update, remove };
};
