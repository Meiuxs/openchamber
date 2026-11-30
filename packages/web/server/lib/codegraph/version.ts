import { compareVersions } from '../version-order.js';

export const CODEGRAPH_MIN_VERSION = '1.6.3';
export const CODEGRAPH_RECOMMENDED_VERSION = '1.6.7';
export const CODEGRAPH_NODE_RANGE = '>=20 <25';
export const CODEGRAPH_HEALTH_TIMEOUT_MS = 8_000;
export const CODEGRAPH_HEALTH_TTL_MS = 60_000;

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const NODE_MAJOR = /^v?(\d+)(?:\.|$)/;

export const isExactVersion = (value: string): boolean => EXACT_VERSION.test(value.trim());

export const isSupportedNodeVersion = (version: string | null): boolean => {
  if (!version) return false;
  const match = NODE_MAJOR.exec(version.trim());
  const digits = match?.[1];
  if (!digits) return false;
  const major = Number.parseInt(digits, 10);
  return Number.isInteger(major) && major >= 20 && major < 25;
};

export const isOutdatedCodeGraph = (version: string | null): boolean => {
  if (!version) return false;
  return compareVersions(version, CODEGRAPH_MIN_VERSION) < 0;
};

export const resolveInstallVersion = (env: NodeJS.ProcessEnv = process.env): string => {
  const requested = (env.OPENCHAMBER_CODEGRAPH_VERSION ?? '').trim();
  return isExactVersion(requested) ? requested : CODEGRAPH_RECOMMENDED_VERSION;
};
