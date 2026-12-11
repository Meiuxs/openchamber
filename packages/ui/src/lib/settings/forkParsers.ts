import { parseTextUpTo, type SettingsParser } from './parsers';

/**
 * One typed plain-HTTP Git origin, as the server's allowlist accepts it:
 * `http:` only, no credentials, path, query or fragment, a hostname a real
 * origin can have (empty and wildcard hosts are refused). A bare host gets the
 * scheme added. `null` for anything else, so a control can show the line back
 * as not understood. Mirrors `normalizeInsecureGitOrigin` in the server's
 * `enterprise-mode.js` by hand.
 */
export const normalizeInsecureGitOrigin = (raw: string): string | null => {
  const value = raw.trim();
  if (!value || value.length > 512) return null;
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '' && url.pathname !== '/') return null;
  if (!url.hostname || url.hostname.includes('*')) return null;
  return url.origin;
};

/**
 * Distinct origins the list names; anything else is dropped, capped like the
 * policy file. The server's sanitizer mirrors this by hand.
 */
const insecureGitOriginsFromEntries = (entries: readonly string[]): string[] => {
  const origins: string[] = [];
  for (const entry of entries) {
    const origin = normalizeInsecureGitOrigin(entry);
    if (origin && !origins.includes(origin)) origins.push(origin);
    if (origins.length >= 100) break;
  }
  return origins;
};

/**
 * The one-origin-per-line box as a plain string. What persists is the same
 * list the server's check accepts — a line it would refuse is dropped here —
 * so the stored value and the trust it buys never diverge.
 */
export const parseInsecureGitOriginsText: SettingsParser<string> = (value, raw) => {
  const text = parseTextUpTo(10_000)(value, raw);
  return text === undefined ? undefined : insecureGitOriginsFromEntries(text.split(/\r?\n/)).join('\n');
};

/**
 * The npm registry box as a plain string: a trimmed `http(s)` URL without
 * credentials, query or fragment, a trailing slash added, '' kept as '' (the
 * box is cleared) and anything else dropped so it stays unused. `normalizeNpmRegistryUrl`
 * mirrors the server's validation; what persists and the registry the requests
 * use never diverge.
 */
export const parseNpmRegistryText: SettingsParser<string> = (value, raw) => {
  const text = parseTextUpTo(512)(value, raw);
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
    if (url.pathname.includes('*')) return undefined;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}/`;
  } catch {
    return undefined;
  }
};
