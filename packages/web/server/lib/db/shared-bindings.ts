import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { errorCodeOf } from './db-error.js';

export const SHARED_BINDING_DIR_NAME = 'dbhub-shared';
export const MAX_SHARED_TOML_BYTES = 8 * 1024;
export const MAX_SHARED_HOST_LENGTH = 255;
export const MAX_SHARED_DATABASE_LENGTH = 255;
export const MAX_SHARED_USERNAME_LENGTH = 255;
export const MAX_SHARED_PASSWORD_LENGTH = 1024;

const ALIAS_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ENGINE_SCHEMA = z.enum(['mysql', 'postgresql']);
const SSL_SCHEMA = z.enum(['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full']);
export const MAX_SCOPE_PROJECTS = 200;
export const MAX_PROJECT_ID_LENGTH = 512;
const PROJECT_IDS_SCHEMA = z.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH)).max(MAX_SCOPE_PROJECTS);

const RECORD_SCHEMA = z.object({
  version: z.literal(1),
  alias: z.string().regex(ALIAS_SLUG),
  engine: ENGINE_SCHEMA,
  host: z.string().trim().min(1).max(MAX_SHARED_HOST_LENGTH),
  port: z.string().regex(/^\d{1,5}$/),
  database: z.string().trim().min(1).max(MAX_SHARED_DATABASE_LENGTH),
  username: z.string().max(MAX_SHARED_USERNAME_LENGTH),
  password: z.string().max(MAX_SHARED_PASSWORD_LENGTH),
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

export interface SharedBindingProblem {
  alias: string;
  kind: 'json' | 'toml-missing' | 'toml-invalid' | 'toml-unsafe';
  mode?: 'readonly' | 'readwrite';
  error: string;
}

export interface SharedBindingList {
  definitions: SharedBindingRecord[];
  problems: SharedBindingProblem[];
}

export interface SharedBindingFileOps {
  rename: (oldPath: string, newPath: string) => Promise<void>;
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
  projectIds === undefined ? undefined : Array.from(new Set(projectIds.map((id) => id.trim())));

const validateProjectIds = (projectIds: string[] | undefined): SharedBindingResult<never> | null => {
  if (projectIds === undefined || projectIds.length === 0) return null;
  if (projectIds.length > MAX_SCOPE_PROJECTS) return validationError('Too many projects');
  if (projectIds.some((id) => id === '' || id.length > MAX_PROJECT_ID_LENGTH)) {
    return validationError('A project id is not valid');
  }
  return null;
};

const stripTomlComment = (line: string): string => {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#') return line.slice(0, index);
  }
  return line;
};

const tomlStringValue = (raw: string): string | null => {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed = z.string().safeParse(JSON.parse(value));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  return null;
};

interface TomlTable {
  name: string;
  values: Record<string, string | boolean>;
}

const parseTomlTables = (toml: string): TomlTable[] => {
  const tables: TomlTable[] = [];
  let current: TomlTable | null = null;
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === '') continue;
    const arrayHeader = /^\[\[\s*([A-Za-z0-9_-]+)\s*\]\]$/.exec(line);
    if (arrayHeader?.[1]) {
      current = { name: arrayHeader[1], values: {} };
      tables.push(current);
      continue;
    }
    if (/^\[[^\]]+\]$/.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;
    const assignment = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!assignment?.[1] || assignment[2] === undefined) continue;
    const [, key, rawValue] = assignment;
    const trimmed = rawValue.trim();
    if (trimmed === 'true' || trimmed === 'false') {
      current.values[key] = trimmed === 'true';
      continue;
    }
    const stringValue = tomlStringValue(trimmed);
    if (stringValue !== null) current.values[key] = stringValue;
  }
  return tables;
};

export const validateSharedToml = (toml: string, readonly: boolean): string | null => {
  if (toml.trim() === '') return 'The config is required';
  if (Buffer.byteLength(toml, 'utf8') > MAX_SHARED_TOML_BYTES) return 'The config is too large';
  const tables = parseTomlTables(toml);
  const isStringValue = (value: string | boolean | undefined): value is string => typeof value === 'string';
  const sources = tables.filter((table) => table.name === 'sources'
    && isStringValue(table.values.dsn)
    && table.values.dsn.trim() !== '');
  if (sources.length === 0) return 'The config has no database source with a DSN';
  const tools = tables.filter((table) => table.name === 'tools' && table.values.name === 'execute_sql');
  if (tools.length === 0) return 'The config must define an execute_sql tool';
  if (!tools.every((tool) => tool.values.readonly === readonly)) {
    return 'The config has the wrong readonly mode';
  }
  return null;
};

const validateInput = (input: SharedBindingInput): SharedBindingResult<never> | null => {
  if (!ALIAS_SLUG.test(input.alias)) return validationError('A shared database needs a valid name');
  if (!ENGINE_SCHEMA.safeParse(input.engine).success) return validationError('Unsupported database engine');
  if (!SSL_SCHEMA.safeParse(input.sslMode).success) return validationError('Unsupported SSL mode');
  const host = input.host.trim();
  if (host === '') return validationError('Host is required');
  if (host.length > MAX_SHARED_HOST_LENGTH) return validationError('Host is too long');
  const database = input.database.trim();
  if (database === '') return validationError('Database is required');
  if (database.length > MAX_SHARED_DATABASE_LENGTH) return validationError('Database name is too long');
  if (input.username.length > MAX_SHARED_USERNAME_LENGTH) return validationError('Username is too long');
  if (input.password.length > MAX_SHARED_PASSWORD_LENGTH) return validationError('Password is too long');
  if (!/^\d{1,5}$/.test(input.port.trim())) return validationError('Port must be a number');
  const port = Number(input.port.trim());
  if (port < 1 || port > 65535) return validationError('Port must be between 1 and 65535');
  const projectIdsInvalid = validateProjectIds(input.projectIds);
  if (projectIdsInvalid) return projectIdsInvalid;
  for (const [label, toml, readonly] of [
    ['read-only', input.tomlReadonly, true],
    ['read/write', input.tomlReadwrite, false],
  ] as const) {
    const problem = validateSharedToml(toml, readonly);
    if (problem) return validationError(`${label}: ${problem}`);
  }
  return null;
};

export const createSharedBindingStore = (directory: string = sharedDirectoryOf(), fileOps: Partial<SharedBindingFileOps> = {}) => {
  const renameFile = fileOps.rename ?? rename;
  const resolvedDirectory = path.resolve(directory);
  if (!path.isAbsolute(directory) || path.basename(resolvedDirectory) !== SHARED_BINDING_DIR_NAME) {
    throw new Error('The shared database directory is not valid');
  }

  const jsonPathOf = (slug: string) => path.join(resolvedDirectory, `${slug}.json`);
  const locks = new Map<string, Promise<void>>();

  const withSlugLock = async <T>(slug: string, run: () => Promise<T>): Promise<T> => {
    const previous = locks.get(slug) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.catch(() => undefined).then(() => gate);
    locks.set(slug, queued);
    await previous.catch(() => undefined);
    try {
      return await run();
    } finally {
      release();
      if (locks.get(slug) === queued) locks.delete(slug);
    }
  };

  const ensureDirectory = async (): Promise<void> => {
    try {
      const info = await lstat(resolvedDirectory);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('The shared database directory is not safe');
      return;
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') throw error;
    }
    try {
      await mkdir(resolvedDirectory, { mode: 0o700 });
    } catch (error) {
      if (errorCodeOf(error) !== 'EEXIST') throw error;
    }
    const info = await lstat(resolvedDirectory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('The shared database directory is not safe');
  };

  const writeAtomic = async (target: string, content: string): Promise<void> => {
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink()) throw new Error('The shared database file must not be a symbolic link');
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') throw error;
    }
    const temp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, content, { encoding: 'utf8', mode: 0o600 });
      await renameFile(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  const withPaths = (
    record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>,
  ): SharedBindingRecord => ({
    ...record,
    readonlyConfigPath: sharedConfigPathOf(resolvedDirectory, record.alias, 'readonly')
      ?? path.join(resolvedDirectory, `${record.alias}.readonly.toml`),
    readwriteConfigPath: sharedConfigPathOf(resolvedDirectory, record.alias, 'readwrite')
      ?? path.join(resolvedDirectory, `${record.alias}.readwrite.toml`),
  });

  const parseRecord = (slug: string, text: string): SharedBindingRecord | null => {
    try {
      const parsed = RECORD_SCHEMA.safeParse(JSON.parse(text));
      if (!parsed.success || parsed.data.alias !== slug) return null;
      return withPaths(parsed.data);
    } catch {
      return null;
    }
  };

  const read = async (slug: string): Promise<SharedBindingRecord | null> => {
    if (!ALIAS_SLUG.test(slug)) return null;
    let text: string;
    try {
      const info = await lstat(jsonPathOf(slug));
      if (info.isSymbolicLink() || !info.isFile()) return null;
      text = await readFile(jsonPathOf(slug), 'utf8');
    } catch {
      return null;
    }
    return parseRecord(slug, text);
  };

  const inspectToml = async (
    alias: string,
    mode: 'readonly' | 'readwrite',
    target: string,
    problems: SharedBindingProblem[],
  ): Promise<void> => {
    let text: string;
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isFile()) {
        problems.push({ alias, kind: 'toml-unsafe', mode, error: 'The shared config is not a regular file' });
        return;
      }
      text = await readFile(target, 'utf8');
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') {
        problems.push({ alias, kind: 'toml-missing', mode, error: 'The shared config file is missing' });
        return;
      }
      problems.push({ alias, kind: 'toml-unsafe', mode, error: 'The shared config file is unreadable' });
      return;
    }
    const problem = validateSharedToml(text, mode === 'readonly');
    if (problem) problems.push({ alias, kind: 'toml-invalid', mode, error: problem });
  };

  const listStatus = async (): Promise<SharedBindingList> => {
    let names: string[];
    try {
      const directoryInfo = await lstat(resolvedDirectory);
      if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
        throw new Error('The shared database directory is not safe');
      }
      names = await readdir(resolvedDirectory);
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return { definitions: [], problems: [] };
      throw error;
    }
    const definitions: SharedBindingRecord[] = [];
    const problems: SharedBindingProblem[] = [];
    for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
      const slug = name.slice(0, -'.json'.length);
      if (!ALIAS_SLUG.test(slug)) continue;
      let text: string;
      try {
        const info = await lstat(jsonPathOf(slug));
        if (info.isSymbolicLink() || !info.isFile()) {
          problems.push({ alias: slug, kind: 'json', error: 'The definition file is not a regular file' });
          continue;
        }
        text = await readFile(jsonPathOf(slug), 'utf8');
      } catch {
        problems.push({ alias: slug, kind: 'json', error: 'The definition file is unreadable' });
        continue;
      }
      const record = parseRecord(slug, text);
      if (!record) {
        problems.push({ alias: slug, kind: 'json', error: 'The definition file is not valid' });
        continue;
      }
      definitions.push(record);
      await inspectToml(record.alias, 'readonly', record.readonlyConfigPath, problems);
      await inspectToml(record.alias, 'readwrite', record.readwriteConfigPath, problems);
    }
    definitions.sort((left, right) => left.alias.localeCompare(right.alias));
    return { definitions, problems };
  };

  const list = async (): Promise<SharedBindingRecord[]> => (await listStatus()).definitions;

  const readOptional = async (target: string): Promise<string | null> => {
    try {
      return await readFile(target, 'utf8');
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return null;
      throw error;
    }
  };

  const writeFiles = async (
    input: SharedBindingInput,
    record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'>,
  ): Promise<SharedBindingRecord> => {
    await ensureDirectory();
    const resolved = withPaths(record);
    const files: Array<[string, string]> = [
      [resolved.readonlyConfigPath, input.tomlReadonly],
      [resolved.readwriteConfigPath, input.tomlReadwrite],
      [jsonPathOf(record.alias), JSON.stringify(record, null, 2)],
    ];
    const previous = new Map<string, string | null>();
    for (const [target] of files) previous.set(target, await readOptional(target));
    try {
      for (const [target, content] of files) await writeAtomic(target, content);
    } catch (error) {
      for (const [target, content] of previous) {
        try {
          if (content === null) await rm(target, { force: true });
          else await writeAtomic(target, content);
        } catch {
          void 0;
        }
      }
      throw error;
    }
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
    return await withSlugLock(normalized.alias, async () => {
      try {
        await ensureDirectory();
        try {
          const info = await lstat(jsonPathOf(normalized.alias));
          if (info) return { ok: false, code: 'exists', error: 'A shared database with this name already exists' };
        } catch (error) {
          if (errorCodeOf(error) !== 'ENOENT') throw error;
        }
        const now = new Date().toISOString();
        const record: Omit<SharedBindingRecord, 'readonlyConfigPath' | 'readwriteConfigPath'> = {
          ...connectionOf(normalized),
          version: 1 as const,
          createdAt: now,
          updatedAt: now,
        };
        if (normalized.projectIds && normalized.projectIds.length > 0) record.projectIds = normalized.projectIds;
        return { ok: true, definition: await writeFiles(normalized, record) };
      } catch (error) {
        return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
      }
    });
  };

  const update = async (slug: string, input: SharedBindingInput): Promise<SharedBindingResult<SharedBindingRecord>> => {
    return await withSlugLock(slug, async () => {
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
      if (normalized.projectIds && normalized.projectIds.length > 0) record.projectIds = normalized.projectIds;
      try {
        return { ok: true, definition: await writeFiles(normalized, record) };
      } catch (error) {
        return { ok: false, code: 'io', error: error instanceof Error ? error.message : 'Could not save the shared database' };
      }
    });
  };

  const remove = async (slug: string): Promise<{ ok: true; removed: boolean } | { ok: false; error: string }> => {
    if (!ALIAS_SLUG.test(slug)) return { ok: true, removed: false };
    return await withSlugLock(slug, async () => {
      const targets = [
        jsonPathOf(slug),
        path.join(resolvedDirectory, `${slug}.readonly.toml`),
        path.join(resolvedDirectory, `${slug}.readwrite.toml`),
      ];
      try {
        let found = false;
        for (const target of targets) {
          try {
            const info = await lstat(target);
            if (info.isSymbolicLink()) return { ok: false, error: 'The shared database file must not be a symbolic link' };
            found = true;
          } catch (error) {
            if (errorCodeOf(error) === 'ENOENT') continue;
            throw error;
          }
        }
        if (!found) return { ok: true, removed: false };
        for (const target of targets) await rm(target, { force: true });
        return { ok: true, removed: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' };
      }
    });
  };

  return { list, listStatus, read, create, update, remove };
};
