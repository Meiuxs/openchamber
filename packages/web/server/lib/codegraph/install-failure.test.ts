import { describe, expect, it } from 'vitest';

import { diagnoseInstallFailure } from './install-failure.js';

describe('diagnoseInstallFailure', () => {
  it('recognises an unpublished version on the mirror', () => {
    expect(diagnoseInstallFailure([
      'npm error code E404',
      'npm error 404 Not Found - GET https://mirror.example/@colbymchenry/codegraph - Not found',
    ])).toBe('version-not-found');
  });

  it('prefers the platform package when that is what the mirror lacks', () => {
    expect(diagnoseInstallFailure([
      'npm error code E404',
      'npm error 404 Not Found - GET https://mirror.example/@colbymchenry/codegraph-linux-x64',
    ])).toBe('platform-package-missing');
  });

  it('recognises a mirror certificate the runtime does not trust', () => {
    expect(diagnoseInstallFailure(['npm error code SELF_SIGNED_CERT_IN_CHAIN'])).toBe('certificate');
  });

  it('recognises a rejected token without echoing it', () => {
    expect(diagnoseInstallFailure([
      'npm error code E401',
      'npm error Unable to authenticate, need: Bearer authorization',
    ])).toBe('auth');
  });

  it('recognises disk, permission and integrity failures', () => {
    expect(diagnoseInstallFailure(['npm error ENOSPC: no space left on device'])).toBe('disk-full');
    expect(diagnoseInstallFailure(['npm error EACCES: permission denied, mkdir'])).toBe('permission');
    expect(diagnoseInstallFailure(['npm error EINTEGRITY checksum failed'])).toBe('integrity');
  });

  it('recognises a mirror that cannot be reached', () => {
    expect(diagnoseInstallFailure(['npm error code ETIMEDOUT'])).toBe('registry-unreachable');
    expect(diagnoseInstallFailure(['npm error request to https://mirror.example/ failed, reason: getaddrinfo ENOTFOUND'])).toBe('registry-unreachable');
  });

  it('returns null when nothing matches', () => {
    expect(diagnoseInstallFailure(['npm exited with code 1'])).toBeNull();
    expect(diagnoseInstallFailure([])).toBeNull();
  });
});
