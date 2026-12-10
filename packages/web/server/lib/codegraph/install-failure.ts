import type { CodeGraphInstallFailureReason } from './contracts.js';

const INVALID_CREDENTIAL = /\b(?:_authToken|_auth|password)\s*=\s*\S*/gi;

const rules: Array<[CodeGraphInstallFailureReason, RegExp]> = [
  [
    'platform-package-missing',
    /(?:E404|ETARGET)[\s\S]{0,400}@colbymchenry\/codegraph-(?:linux|win32|darwin|freebsd|android)-(?:x64|arm64|arm|ia32)|@colbymchenry\/codegraph-(?:linux|win32|darwin|freebsd|android)-(?:x64|arm64|arm|ia32)[^\n]{0,120}(?:E404|ETARGET)/i,
  ],
  [
    'version-not-found',
    /(?:E404|ETARGET)[\s\S]{0,400}@colbymchenry\/codegraph\b|notarget\s+No matching version found for\s+@colbymchenry\/codegraph/i,
  ],
  [
    'certificate',
    /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|unable to (?:get|verify) (?:the )?(?:local )?issuer certificate|certificate has expired/i,
  ],
  ['auth', /(?:^|\s)E40[13](?:\s|$)|ENEEDAUTH|unable to authenticate|incorrect or missing password/i],
  ['disk-full', /ENOSPC|no space left on device/i],
  ['permission', /(?:^|\s)E(?:ACCES|PERM)(?:\s|$)|operation not permitted|permission denied/i],
  ['integrity', /EINTEGRITY|integrity checksum failed/i],
  [
    'registry-unreachable',
    /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|network request failed|request to .{0,200} failed|getaddrinfo/i,
  ],
];

export const diagnoseInstallFailure = (lines: string[]): CodeGraphInstallFailureReason | null => {
  const text = lines.join('\n').replace(INVALID_CREDENTIAL, ' ');
  for (const [reason, pattern] of rules) {
    if (pattern.test(text)) return reason;
  }
  return null;
};
