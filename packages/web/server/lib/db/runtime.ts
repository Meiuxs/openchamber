import {
  DBHUB_DEFAULT_VERSION,
  DBHUB_MIN_READONLY_VERSION,
} from './types.js';

const VERSION_PATTERN = /^(?:latest|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const MIN_SUPPORTED_FALLBACK = '1.0.0';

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
