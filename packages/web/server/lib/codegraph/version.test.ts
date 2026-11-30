import { describe, expect, it } from 'vitest';

import {
  CODEGRAPH_HEALTH_TIMEOUT_MS,
  CODEGRAPH_HEALTH_TTL_MS,
  CODEGRAPH_MIN_VERSION,
  CODEGRAPH_NODE_RANGE,
  CODEGRAPH_RECOMMENDED_VERSION,
  isExactVersion,
  isOutdatedCodeGraph,
  isSupportedNodeVersion,
  resolveInstallVersion,
} from './version.js';

describe('version rules', () => {
  it('pins the versions the rest of the integration reports', () => {
    expect(CODEGRAPH_MIN_VERSION).toBe('1.6.3');
    expect(CODEGRAPH_RECOMMENDED_VERSION).toBe('1.6.7');
    expect(CODEGRAPH_NODE_RANGE).toBe('>=20 <25');
    expect(CODEGRAPH_HEALTH_TIMEOUT_MS).toBe(8_000);
    expect(CODEGRAPH_HEALTH_TTL_MS).toBe(60_000);
  });

  it('treats Node 20 through 24 as supported and 25 or newer as unsupported', () => {
    expect(isSupportedNodeVersion('v20.0.0')).toBe(true);
    expect(isSupportedNodeVersion('24.19.0')).toBe(true);
    expect(isSupportedNodeVersion('25.0.0')).toBe(false);
    expect(isSupportedNodeVersion('v26.1.0')).toBe(false);
    expect(isSupportedNodeVersion(null)).toBe(false);
  });

  it('flags CodeGraph versions below the minimum', () => {
    expect(isOutdatedCodeGraph('1.6.2')).toBe(true);
    expect(isOutdatedCodeGraph('1.6.3')).toBe(false);
    expect(isOutdatedCodeGraph('1.7.0')).toBe(false);
    expect(isOutdatedCodeGraph(null)).toBe(false);
  });

  it('accepts only an exact three-part version for installs', () => {
    expect(isExactVersion('1.6.7')).toBe(true);
    expect(isExactVersion('^1.6.7')).toBe(false);
    expect(isExactVersion('1.6')).toBe(false);
  });

  it('resolves the install version from the environment with a safe default', () => {
    expect(resolveInstallVersion({})).toBe('1.6.7');
    expect(resolveInstallVersion({ OPENCHAMBER_CODEGRAPH_VERSION: '1.6.5' })).toBe('1.6.5');
    expect(resolveInstallVersion({ OPENCHAMBER_CODEGRAPH_VERSION: 'latest' })).toBe('1.6.7');
  });
});
