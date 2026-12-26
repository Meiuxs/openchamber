import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { createPluginSecretVault, type PluginSecretKey, type PluginSecretVault } from '../guests/plugin-secret-vault.js';
import { isString } from '../shared/guards.js';
import { parseJsonFileText, type JsonValue } from '../shared/json-values.js';
import { errorCodeOf } from './db-error.js';

export interface DbSecretStore {
  readonly kind: 'system' | 'file';
  set(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
}

const SECRET_REF_RE = /^dbhsec_[a-f0-9]{12}$/;
const SECRETS_FILE_NAME = 'dbhub-secrets.json';
const SECRETS_FILE_MODE = 0o600;
const DATA_DIR_MODE = 0o700;
const VAULT_GUEST_ID = 'dbhub';
const VAULT_INSTALLATION_ID = 'v2';
const VAULT_VERSION = '1';

const secretsFileSchema = z.object({
  version: z.literal(1),
  secrets: z.record(z.string().regex(SECRET_REF_RE), z.string()),
});

type SecretsState = { version: 1; secrets: Record<string, string> };

export const newSecretRef = (): string => `dbhsec_${randomBytes(6).toString('hex')}`;

export const isValidSecretRef = (ref: string): boolean => isString(ref) && SECRET_REF_RE.test(ref);

export const secretsFilePathOf = (dataDir: string): string => path.join(dataDir, SECRETS_FILE_NAME);

const defaultDataDirOf = (env: NodeJS.ProcessEnv): string => {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'openchamber');
};

const locks = new Map<string, Promise<void>>();

const withFileLock = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const prior = locks.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queued = prior.catch(() => undefined).then(() => gate);
  locks.set(key, queued);
  await prior.catch(() => undefined);
  try {
    return await run();
  } finally {
    release();
    if (locks.get(key) === queued) locks.delete(key);
  }
};

const corruptError = (): Error => new Error('The database secret store is corrupt');

const createFileStore = (dataDir: string): DbSecretStore => {
  const resolvedDataDir = path.resolve(dataDir);
  const filePath = secretsFilePathOf(resolvedDataDir);

  const readState = async (): Promise<SecretsState> => {
    let text: string;
    try {
      const info = await lstat(filePath);
      if (info.isSymbolicLink()) throw new Error('The database secret store file must not be a symbolic link');
      if (!info.isFile()) throw corruptError();
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (errorCodeOf(error) === 'ENOENT') return { version: 1, secrets: {} };
      if (error instanceof Error && (error.message === 'The database secret store is corrupt'
        || error.message === 'The database secret store file must not be a symbolic link')) {
        throw error;
      }
      throw new Error('The database secret store is unavailable');
    }
    let raw: JsonValue;
    try {
      raw = parseJsonFileText(text);
    } catch {
      throw corruptError();
    }
    const parsed = secretsFileSchema.safeParse(raw);
    if (!parsed.success) throw corruptError();
    return { version: 1, secrets: { ...parsed.data.secrets } };
  };

  const writeState = async (state: SecretsState): Promise<void> => {
    await mkdir(resolvedDataDir, { recursive: true, mode: DATA_DIR_MODE });
    try {
      const info = await lstat(filePath);
      if (info.isSymbolicLink()) throw new Error('The database secret store file must not be a symbolic link');
      if (!info.isFile()) throw new Error('The database secret store path is not a regular file');
    } catch (error) {
      if (errorCodeOf(error) !== 'ENOENT') throw error;
    }
    const temp = path.join(resolvedDataDir, `${SECRETS_FILE_NAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: SECRETS_FILE_MODE });
      await chmod(temp, SECRETS_FILE_MODE).catch(() => undefined);
      await rename(temp, filePath);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error instanceof Error ? error : new Error('Could not write the database secret store');
    }
  };

  return {
    kind: 'file',
    set: async (ref, value) => {
      if (!isValidSecretRef(ref)) throw new Error('Invalid database secret reference');
      await withFileLock(filePath, async () => {
        const state = await readState();
        state.secrets[ref] = value;
        await writeState(state);
      });
    },
    get: async (ref) => {
      if (!isValidSecretRef(ref)) return null;
      return await withFileLock(filePath, async () => {
        const state = await readState();
        return Object.hasOwn(state.secrets, ref) ? state.secrets[ref] ?? null : null;
      });
    },
    delete: async (ref) => {
      if (!isValidSecretRef(ref)) return;
      await withFileLock(filePath, async () => {
        const state = await readState();
        if (!Object.hasOwn(state.secrets, ref)) return;
        delete state.secrets[ref];
        await writeState(state);
      });
    },
  };
};

const createSystemStore = (vault: PluginSecretVault): DbSecretStore => {
  const keyOf = (ref: string): PluginSecretKey => ({
    guestId: VAULT_GUEST_ID,
    installationId: VAULT_INSTALLATION_ID,
    fieldId: ref,
    version: VAULT_VERSION,
  });
  return {
    kind: 'system',
    set: async (ref, value) => {
      if (!isValidSecretRef(ref)) throw new Error('Invalid database secret reference');
      await vault.set(keyOf(ref), value);
    },
    get: async (ref) => {
      if (!isValidSecretRef(ref)) return null;
      return await vault.get(keyOf(ref));
    },
    delete: async (ref) => {
      if (!isValidSecretRef(ref)) return;
      await vault.delete(keyOf(ref));
    },
  };
};

export const createDbSecretStore = (
  options: {
    dataDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    useSystem?: boolean;
  } = {},
): DbSecretStore => {
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? defaultDataDirOf(env);
  const platform = options.platform ?? process.platform;
  const openSystemStore = (): DbSecretStore | null => {
    try {
      const vault = createPluginSecretVault({ dataDir, env, platform });
      return vault.available ? createSystemStore(vault) : null;
    } catch {
      return null;
    }
  };
  if (options.useSystem !== false) {
    const systemStore = openSystemStore();
    if (systemStore !== null) return systemStore;
  }
  return createFileStore(dataDir);
};
