/**
 * URL policy shared by the registry and the OIDC provider.
 *
 * Every endpoint corpctl talks to is an absolute http(s) URL without embedded
 * credentials, query string or fragment. Plain HTTP and loopback/link-local
 * hosts are only reachable when the owning system explicitly opts in, so a
 * registry entry cannot smuggle a token to a local or cleartext target.
 */

function normalizeHostname(hostname) {
  return String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

/**
 * Host policy shared by registry validation, the HTTP adapter and the OIDC
 * provider: loopback, unspecified and link-local hosts (including IPv4-mapped
 * IPv6 and trailing-dot forms).
 */
export function isLoopbackOrLinkLocalHost(hostname) {
  const host = normalizeHostname(hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::') return true;
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (mapped.startsWith('127.') || mapped.startsWith('169.254.')) return true;
    // URL normalizes IPv4-mapped addresses to hex, e.g. ::ffff:7f00:1.
    if (/^7f[0-9a-f]{1,2}:/.test(mapped)) return true;
    if (/^a9fe:/.test(mapped)) return true;
  }
  if (/^127\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (host === '0.0.0.0') return true;
  // fe80::/10 link-local IPv6 addresses.
  if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true;
  return false;
}

/**
 * Validate and normalize an absolute http(s) URL that is opened in a browser.
 *
 * Device-flow verification URLs legitimately carry a `user_code` query, so the
 * query/fragment ban of `normalizeHttpUrl` does not apply here. The scheme,
 * credentials, HTTPS and host policy are the same.
 */
export function normalizeBrowserUrl(value, label, { allowInsecure = false, allowLoopback = false } = {}) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string`);
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid absolute URL`);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${label} must use http or https`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain credentials`);
  }
  if (url.protocol === 'http:' && !allowInsecure) {
    throw new Error(`${label} must use https unless allowInsecure is true`);
  }

  if (!allowLoopback && isLoopbackOrLinkLocalHost(url.hostname)) {
    throw new Error(`${label} points at a loopback or link-local host; set allowLoopback to true`);
  }

  return url.toString();
}

/**
 * Validate and normalize an absolute http(s) URL.
 *
 * Throws a plain Error whose message starts with `label`; callers decide
 * whether that becomes a registry error (exit 2) or an upstream error (exit 5).
 */
export function normalizeHttpUrl(value, label, policy = {}) {
  const normalized = normalizeBrowserUrl(value, label, policy);
  const url = new URL(normalized);
  if (url.search || url.hash) {
    throw new Error(`${label} must not contain a query string or fragment`);
  }
  return normalized;
}
