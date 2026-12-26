import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DBHUB_DEFAULT_VERSION,
  DBHUB_MIN_READONLY_VERSION,
} from './types.js';

const VERSION_PATTERN = /^(?:latest|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const MIN_SUPPORTED_FALLBACK = '1.0.0';
const DBHUB_BIN_ENV = 'OPENCHAMBER_DBHUB_BIN';
const DEFAULT_WINDOWS_PATH_EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

export interface ParsedDbhubVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export const normalizeDbhubVersion = (raw: string | undefined): string => {
  const value = (raw ?? '').trim();
  return value === '' ? DBHUB_DEFAULT_VERSION : value;
};

export const dbhubPackageSpecOf = (
  version: string,
): { ok: true; spec: string } | { ok: false; error: string } => {
  const normalized = normalizeDbhubVersion(version);
  if (!VERSION_PATTERN.test(normalized)) {
    return { ok: false, error: `Invalid dbhub version "${normalized}". Use a version like 2.2.0 or latest.` };
  }
  return {
    ok: true,
    spec: normalized === 'latest' ? '@bytebase/dbhub' : `@bytebase/dbhub@${normalized}`,
  };
};

export interface DbhubVersionAssessment {
  ok: boolean;
  warning?: string;
  error?: string;
}

const parseVersion = (version: string): ParsedDbhubVersion | null => {
  if (version === 'latest' || !VERSION_PATTERN.test(version)) return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(version);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1] ?? '0', 10),
    minor: Number.parseInt(match[2] ?? '0', 10),
    patch: Number.parseInt(match[3] ?? '0', 10),
    prerelease: match[4] ?? null,
  };
};

const compareTo = (parsed: ParsedDbhubVersion, version: string): number => {
  const min = parseVersion(version);
  if (!min) return 1;
  if (parsed.major !== min.major) return parsed.major - min.major;
  if (parsed.minor !== min.minor) return parsed.minor - min.minor;
  if (parsed.patch !== min.patch) return parsed.patch - min.patch;
  if (parsed.prerelease === null && min.prerelease === null) return 0;
  if (parsed.prerelease === null) return 1;
  if (min.prerelease === null) return -1;
  return parsed.prerelease.localeCompare(min.prerelease);
};

export const assessDbhubVersion = (
  version: string,
  features: { readonly?: boolean; ssh?: boolean },
): DbhubVersionAssessment => {
  const normalized = normalizeDbhubVersion(version);
  if (normalized === 'latest') {
    return {
      ok: true,
      warning: `dbhub "latest" is not pinned; OpenChamber is tested with dbhub ${DBHUB_DEFAULT_VERSION}.`,
    };
  }
  const parsed = parseVersion(normalized);
  if (!parsed) {
    return { ok: false, error: `Invalid dbhub version "${normalized}". Use a version like 2.2.0 or latest.` };
  }
  const minimum = parseVersion(MIN_SUPPORTED_FALLBACK);
  if (minimum && compareTo(parsed, MIN_SUPPORTED_FALLBACK) < 0) {
    return { ok: false, error: `dbhub ${normalized} is not supported. dbhub ${MIN_SUPPORTED_FALLBACK} or newer is required.` };
  }
  const needsModern = features.readonly === true || features.ssh === true;
  if (needsModern && compareTo(parsed, DBHUB_MIN_READONLY_VERSION) < 0) {
    const required = [
      features.readonly === true ? 'readonly mode' : null,
      features.ssh === true ? 'SSH tunnels' : null,
    ].filter((entry): entry is string => entry !== null).join(' and ');
    return {
      ok: false,
      error: `dbhub ${normalized} does not support ${required}. dbhub ${DBHUB_MIN_READONLY_VERSION} or newer is required.`,
    };
  }
  if (normalized !== DBHUB_DEFAULT_VERSION) {
    const old = compareTo(parsed, DBHUB_MIN_READONLY_VERSION) < 0;
    return {
      ok: true,
      warning: old
        ? `dbhub ${normalized} is old and has not been tested with OpenChamber; dbhub ${DBHUB_DEFAULT_VERSION} is the tested version.`
        : `dbhub ${normalized} has not been tested with OpenChamber; dbhub ${DBHUB_DEFAULT_VERSION} is the tested version.`,
    };
  }
  return { ok: true };
};

export type DbhubRuntimeKind = 'override' | 'path' | 'global' | 'managed' | 'npx';

export interface DbhubRuntimeResolution {
  kind: DbhubRuntimeKind;
  executable?: string;
  packageSpec: string;
  version: string;
  installRoot?: string;
}

export interface ResolveDbhubRuntimeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (candidate: string) => boolean;
  pathEntries?: readonly string[];
  dataDir?: string;
  version?: string;
}

const pathApiOf = (platform: NodeJS.Platform): typeof path.posix | typeof path.win32 =>
  platform === 'win32' ? path.win32 : path.posix;

export const dbhubDataDirOf = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string => {
  const pathApi = pathApiOf(platform);
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? pathApi.resolve(configured) : pathApi.join(os.homedir(), '.config', 'openchamber');
};

const safeRuntimeVersionOf = (version: string | undefined): string => {
  const normalized = normalizeDbhubVersion(version);
  return VERSION_PATTERN.test(normalized) ? normalized : DBHUB_DEFAULT_VERSION;
};

export const dbhubManagedInstallRoot = (
  dataDir: string,
  version: string = DBHUB_DEFAULT_VERSION,
  platform: NodeJS.Platform = process.platform,
): string =>
  pathApiOf(platform).join(dataDir, 'tools', 'dbhub', safeRuntimeVersionOf(version));

export const dbhubManagedExecutable = (
  installRoot: string,
  platform: NodeJS.Platform = process.platform,
): string =>
  pathApiOf(platform).join(installRoot, 'node_modules', '.bin', platform === 'win32' ? 'dbhub.cmd' : 'dbhub');

const defaultExecutableExists = (candidate: string): boolean => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const envValueOf = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const key = Object.keys(env).find((entry) => entry.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
};

const pathEntriesOf = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] => {
  const raw = envValueOf(env, 'PATH') ?? '';
  return raw
    .split(platform === 'win32' ? ';' : ':')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry.length > 0);
};

const findDbhubOnPath = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (candidate: string) => boolean,
  pathEntries: readonly string[] | undefined,
): string | null => {
  const entries = pathEntries ?? pathEntriesOf(env, platform);
  const pathApi = pathApiOf(platform);
  if (platform !== 'win32') {
    for (const entry of entries) {
      const candidate = pathApi.join(entry, 'dbhub');
      if (exists(candidate)) return candidate;
    }
    return null;
  }
  const rawExtensions = envValueOf(env, 'PATHEXT') ?? DEFAULT_WINDOWS_PATH_EXTENSIONS;
  const extensions = rawExtensions
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of entries) {
    for (const extension of extensions) {
      const candidate = pathApi.join(entry, `dbhub${extension}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
};

const findDbhubGlobal = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (candidate: string) => boolean,
): string | null => {
  const home = (platform === 'win32' ? envValueOf(env, 'USERPROFILE') : envValueOf(env, 'HOME'))?.trim() ?? '';
  if (home === '') return null;
  const pathApi = pathApiOf(platform);
  const relative = platform === 'win32'
    ? ['AppData\\Roaming\\npm\\dbhub.cmd', 'AppData\\Local\\pnpm\\dbhub.cmd', '.local\\bin\\dbhub.exe']
    : ['.local/share/mise/shims/dbhub', '.asdf/shims/dbhub', '.local/bin/dbhub', '.npm-global/bin/dbhub'];
  for (const candidate of relative) {
    const full = pathApi.join(home, ...candidate.split(platform === 'win32' ? '\\' : '/'));
    if (exists(full)) return full;
  }
  return null;
};

export const resolveDbhubRuntime = (options: ResolveDbhubRuntimeOptions = {}): DbhubRuntimeResolution => {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? defaultExecutableExists;
  const version = safeRuntimeVersionOf(options.version);
  const spec = dbhubPackageSpecOf(version);
  const packageSpec = spec.ok ? spec.spec : `@bytebase/dbhub@${DBHUB_DEFAULT_VERSION}`;

  const override = (envValueOf(env, DBHUB_BIN_ENV) ?? '').trim();
  if (override !== '' && exists(override)) {
    return { kind: 'override', executable: override, packageSpec, version };
  }

  const pathExecutable = findDbhubOnPath(env, platform, exists, options.pathEntries);
  if (pathExecutable !== null) {
    return { kind: 'path', executable: pathExecutable, packageSpec, version };
  }

  const globalExecutable = findDbhubGlobal(env, platform, exists);
  if (globalExecutable !== null) {
    return { kind: 'global', executable: globalExecutable, packageSpec, version };
  }

  const dataDir = options.dataDir ?? dbhubDataDirOf(env, platform);
  const installRoot = dbhubManagedInstallRoot(dataDir, version, platform);
  const managedExecutable = dbhubManagedExecutable(installRoot, platform);
  if (exists(managedExecutable)) {
    return { kind: 'managed', executable: managedExecutable, packageSpec, version, installRoot };
  }

  return { kind: 'npx', packageSpec, version };
};
