/**
 * Field-level redaction shared by the HTTP adapter, the audit logger and the
 * dry-run preview. Everything returned here is safe to print, log or persist.
 */

// Credential words are matched by key segment, not as a raw substring.
// `sessionId`, `obsession` and `authorization_status` are ordinary keys, while
// `access_token`, `PRIVATE-TOKEN`, `client_secret` and camelCase `apiKey` stay
// sensitive. A single word is sensitive when it is the whole key or its final
// segment; multi-word names also match as consecutive segments anywhere.
const SENSITIVE_TERMS = Object.freeze(
  [
    'pwd',
    'passwd',
    'passphrase',
    'password',
    'token',
    'secret',
    'credential',
    'authorization',
    'cookie',
    'session',
  ].map((term) => term.toLowerCase()),
);

const SENSITIVE_COMPOUNDS = new Set(
  [
    ['access', 'key'],
    ['private', 'key'],
    ['secret', 'key'],
    ['client', 'secret'],
    ['api', 'key'],
  ].map((parts) => parts.join(' ')),
);

const MASK = '***';

/** Split a key on punctuation and camelCase boundaries, lowercased. */
function keySegments(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Mask the userinfo part of any URL embedded in a string. */
function stripUserInfo(text) {
  return text.replace(/(https?:\/\/)[^\s/@]+@/gi, `$1${MASK}@`);
}

/** Mask bearer/basic credentials that leaked into a string. */
function stripAuthValues(text) {
  return text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, `$1 ${MASK}`);
}

/** Mask credential-bearing HTTP headers (Private-Token, X-Api-Key, Cookie). */
function stripSecretHeaders(text) {
  return text.replace(
    /\b(PRIVATE-TOKEN|X-Api-Key|Cookie)\s*:\s*[^\r\n]+/gi,
    (_, header) => `${header}: ${MASK}`,
  );
}

/** Mask sensitive query parameter values in embedded URLs. */
function stripQuerySecrets(text) {
  return text.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (match, separator, name) =>
    isSensitiveKey(name) ? `${separator}${name}=${MASK}` : match,
  );
}

/**
 * Recursively copy `value`, masking sensitive keys and credential-looking
 * substrings. Returns the input untouched for primitives that need no change.
 */
export function redact(value, seen = new WeakSet()) {
  if (typeof value === 'string') {
    return stripQuerySecrets(stripSecretHeaders(stripAuthValues(stripUserInfo(value))));
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    return value.map((item) => redact(item, seen));
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? MASK : redact(item, seen);
    }
    return out;
  }
  return value;
}

/** True when `key` names a field that must never be projected or exported. */
export function isSensitiveKey(key) {
  const segments = keySegments(key);
  if (segments.length === 0) return false;
  if (SENSITIVE_TERMS.includes(segments[segments.length - 1])) return true;
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (SENSITIVE_COMPOUNDS.has(`${segments[index]} ${segments[index + 1]}`)) return true;
  }
  return false;
}
