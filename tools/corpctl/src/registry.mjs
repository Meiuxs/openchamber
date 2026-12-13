/**
 * Registry loading, validation, and system lookup.
 *
 * A registry is a user-owned JSON document describing the intranet systems
 * corpctl may talk to. Validation is intentionally strict per system but
 * isolated: one bad entry becomes an entry in `errors` and never disables the
 * remaining systems.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CorpctlError, EXIT_CODES } from './errors.mjs';
import { normalizeHttpUrl } from './url-policy.mjs';

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const AUTH_TYPES = new Set(['auto', 'keychain', 'env', 'exec', 'login', 'oidc']);
const AUTH_SCHEMES = new Set(['bearer', 'basic', 'private-token', 'cookie']);
const UPDATE_METHODS = new Set(['PUT', 'PATCH', 'POST', 'DELETE']);

function invalidRegistry(message) {
  return new CorpctlError('REGISTRY_INVALID', message, { exitCode: EXIT_CODES.USAGE });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string`);
  }
}

function assertOptionalString(value, label) {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`${label} must be a string when present`);
  }
}

/**
 * Pagination parameter names may be explicitly disabled with `null`/`false`;
 * the HTTP adapter treats both as "do not send this parameter". Any other
 * non-string value is a configuration error.
 */
function assertOptionalParamName(value, label) {
  if (value === undefined || value === null || value === false) {
    return;
  }
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string, null, or false when present`);
  }
}

function assertOptionalBoolean(value, label) {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean when present`);
  }
}

function assertOptionalPositiveInteger(value, label) {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer when present`);
  }
}

function assertOptionalStringArray(value, label) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`${label} must be an array of strings when present`);
  }
}

/**
 * Validate the configuration block for an external login command.
 *
 * The command and its arguments live under `auth.login` (not the top-level
 * `auth.command` used by the `exec` credential proxy) so the two mechanisms
 * cannot be confused at load time.
 */
function validateLoginAuth(login) {
  if (!isPlainObject(login)) {
    throw new Error('auth.login must be an object when auth.type is "login"');
  }
  assertString(login.command, 'auth.login.command');
  assertOptionalStringArray(login.args, 'auth.login.args');
  assertOptionalPositiveInteger(login.timeoutMs, 'auth.login.timeoutMs');
  assertOptionalBoolean(login.renewOnUnauthorized, 'auth.login.renewOnUnauthorized');
  return { ...login };
}

/**
 * Validate the OIDC device-flow configuration. Endpoints can be supplied
 * explicitly or discovered from `issuer`; at least one source is mandatory.
 *
 * Issuer and endpoints follow the same URL policy as `baseUrl`: absolute
 * http(s), no embedded credentials/query/fragment, HTTPS unless the system
 * sets `allowInsecure`, and no loopback/link-local hosts unless it sets
 * `allowLoopback`. The resolved policy is carried into `auth.oidc` so the
 * provider can apply it to endpoints returned by discovery as well.
 */
function validateOidcAuth(oidc, { allowInsecure, allowLoopback }) {
  if (!isPlainObject(oidc)) {
    throw new Error('auth.oidc must be an object when auth.type is "oidc"');
  }
  assertString(oidc.clientId, 'auth.oidc.clientId');

  const hasIssuer = oidc.issuer !== undefined;
  if (hasIssuer) {
    normalizeHttpUrl(oidc.issuer, 'auth.oidc.issuer', { allowInsecure, allowLoopback });
  }

  const hasDeviceEndpoint = oidc.deviceAuthorizationEndpoint !== undefined;
  const hasTokenEndpoint = oidc.tokenEndpoint !== undefined;
  if (!hasIssuer && (!hasDeviceEndpoint || !hasTokenEndpoint)) {
    throw new Error(
      'auth.oidc requires an issuer or both deviceAuthorizationEndpoint and tokenEndpoint',
    );
  }
  if (hasDeviceEndpoint) {
    normalizeHttpUrl(oidc.deviceAuthorizationEndpoint, 'auth.oidc.deviceAuthorizationEndpoint', {
      allowInsecure,
      allowLoopback,
    });
  }
  if (hasTokenEndpoint) {
    normalizeHttpUrl(oidc.tokenEndpoint, 'auth.oidc.tokenEndpoint', {
      allowInsecure,
      allowLoopback,
    });
  }

  if (oidc.scopes !== undefined) {
    const validScopes =
      typeof oidc.scopes === 'string' ||
      (Array.isArray(oidc.scopes) && oidc.scopes.every((scope) => typeof scope === 'string'));
    if (!validScopes) {
      throw new Error('auth.oidc.scopes must be a string or an array of strings when present');
    }
  }
  assertOptionalString(oidc.audience, 'auth.oidc.audience');
  assertOptionalPositiveInteger(oidc.timeoutMs, 'auth.oidc.timeoutMs');
  return { ...oidc, allowInsecure, allowLoopback };
}

function validateAuth(auth, { allowInsecure, allowLoopback }) {
  if (auth === undefined) {
    return undefined;
  }
  if (!isPlainObject(auth)) {
    throw new Error('auth must be an object when present');
  }
  if (!AUTH_TYPES.has(auth.type)) {
    throw new Error(`auth.type must be one of ${[...AUTH_TYPES].join(', ')}`);
  }
  for (const field of ['scheme', 'header']) {
    if (auth[field] !== undefined) {
      if (
        typeof auth[field] !== 'string' ||
        !AUTH_SCHEMES.has(auth[field].trim().toLowerCase())
      ) {
        throw new Error(`auth.${field} must be one of Bearer, Basic, PRIVATE-TOKEN, Cookie`);
      }
    }
  }
  assertOptionalString(auth.env, 'auth.env');
  assertOptionalString(auth.command, 'auth.command');
  if (auth.args !== undefined) {
    if (!Array.isArray(auth.args) || auth.args.some((arg) => typeof arg !== 'string')) {
      throw new Error('auth.args must be an array of strings when present');
    }
  }

  const normalized = { ...auth };

  // `env`/`command`/`args` belong to the static credential sources. Accepting
  // them next to `login`/`oidc` would silently ignore an operator's intent, so
  // they are rejected instead of being kept as dead configuration.
  if (auth.type === 'login' || auth.type === 'oidc') {
    const misplaced = ['env', 'command', 'args'].find((field) => auth[field] !== undefined);
    if (misplaced !== undefined) {
      throw new Error(`auth.${misplaced} is not valid when auth.type is "${auth.type}"`);
    }
  }

  if (auth.type === 'login') {
    if (auth.login === undefined) {
      throw new Error('auth.login is required when auth.type is "login"');
    }
    normalized.login = validateLoginAuth(auth.login);
  } else if (auth.login !== undefined) {
    // A misplaced block would otherwise be silently ignored.
    throw new Error('auth.login is only valid when auth.type is "login"');
  }

  if (auth.type === 'oidc') {
    if (auth.oidc === undefined) {
      throw new Error('auth.oidc is required when auth.type is "oidc"');
    }
    normalized.oidc = validateOidcAuth(auth.oidc, { allowInsecure, allowLoopback });
    const scheme = auth.scheme ?? auth.header;
    if (scheme !== undefined && scheme.trim().toLowerCase() !== 'bearer') {
      throw new Error('auth.scheme must be Bearer when auth.type is "oidc"');
    }
  } else if (auth.oidc !== undefined) {
    throw new Error('auth.oidc is only valid when auth.type is "oidc"');
  }

  return normalized;
}

function validateBaseUrl(value, allowInsecure, allowLoopback) {
  return normalizeHttpUrl(value, 'baseUrl', { allowInsecure, allowLoopback });
}

function validateResourcePath(value, label) {
  assertString(value, label);

  if (!value.startsWith('/')) {
    throw new Error(`${label} must start with '/'`);
  }
  if (value.startsWith('//')) {
    throw new Error(`${label} must not start with '//'`);
  }
  if (value.includes('\\') || value.includes('?') || value.includes('#')) {
    throw new Error(`${label} must not contain backslashes, '?' or '#'`);
  }
  if (value.split('/').includes('..')) {
    throw new Error(`${label} must not contain '..' segments`);
  }

  // Literal percent-encoding is rejected here. The HTTP adapter compares path
  // segments after decoding them, so `%20` style paths would load but fail at
  // request time. Dynamic values belong in `{placeholder}` segments instead.
  if (value.includes('%')) {
    throw new Error(`${label} must not contain percent-encoding; use placeholders instead of percent-encoding`);
  }

  return value;
}

function validateResource(name, resource) {
  if (!isPlainObject(resource)) {
    throw new Error(`resource '${name}' must be an object`);
  }

  const normalized = { ...resource };
  normalized.path = validateResourcePath(resource.path, `resource '${name}' path`);

  for (const field of ['itemPath', 'searchPath']) {
    if (resource[field] !== undefined) {
      normalized[field] = validateResourcePath(resource[field], `resource '${name}' ${field}`);
    }
  }

  for (const field of ['itemsField', 'idField', 'scope']) {
    assertOptionalString(resource[field], `resource '${name}' ${field}`);
  }
  for (const field of ['limitParam', 'cursorParam']) {
    assertOptionalParamName(resource[field], `resource '${name}' ${field}`);
  }

  if (resource.updateMethod !== undefined) {
    assertString(resource.updateMethod, `resource '${name}' updateMethod`);
    const method = resource.updateMethod.toUpperCase();
    if (!UPDATE_METHODS.has(method)) {
      throw new Error(
        `resource '${name}' updateMethod must be one of ${[...UPDATE_METHODS].join(', ')}`,
      );
    }
    normalized.updateMethod = method;
  }

  // readOnly defaults to false and is only honored when explicitly true.
  if (resource.readOnly !== undefined && typeof resource.readOnly !== 'boolean') {
    throw new Error(`resource '${name}' readOnly must be a boolean when present`);
  }
  normalized.readOnly = resource.readOnly === true;

  return normalized;
}

function validateSystem(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('system must be an object');
  }

  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    throw new Error("id must match ^[a-z][a-z0-9-]{1,31}$");
  }
  assertString(raw.name, 'name');
  if (raw.mode !== 'http') {
    throw new Error("mode must be 'http'");
  }

  assertOptionalBoolean(raw.readOnlyByDefault, 'readOnlyByDefault');
  assertOptionalBoolean(raw.allowInsecure, 'allowInsecure');
  assertOptionalBoolean(raw.allowLoopback, 'allowLoopback');

  const allowInsecure = raw.allowInsecure === true;
  const allowLoopback = raw.allowLoopback === true;
  const baseUrl = validateBaseUrl(raw.baseUrl, allowInsecure, allowLoopback);

  if (raw.scopes !== undefined) {
    if (!Array.isArray(raw.scopes) || raw.scopes.some((scope) => typeof scope !== 'string')) {
      throw new Error('scopes must be an array of strings when present');
    }
  }

  if (!isPlainObject(raw.resources) || Object.keys(raw.resources).length === 0) {
    throw new Error('resources must be a non-empty object');
  }

  const resources = {};
  for (const [name, resource] of Object.entries(raw.resources)) {
    resources[name] = validateResource(name, resource);
  }

  let healthPath;
  if (raw.healthPath !== undefined) {
    healthPath = validateResourcePath(raw.healthPath, 'healthPath');
  }

  return {
    id: raw.id,
    name: raw.name,
    mode: 'http',
    baseUrl,
    auth: validateAuth(raw.auth, { allowInsecure, allowLoopback }),
    resources,
    scopes: raw.scopes ? [...raw.scopes] : [],
    readOnlyByDefault: raw.readOnlyByDefault === true,
    allowInsecure,
    allowLoopback,
    risk: raw.risk,
    status: raw.status,
    owner: raw.owner,
    skill: raw.skill,
    healthPath,
  };
}

/**
 * Load and validate a registry document.
 *
 * Malformed JSON or a missing `systems` array rejects the whole registry with
 * `REGISTRY_INVALID`. Individual systems that fail validation are collected in
 * `errors` without affecting valid siblings.
 */
export function loadRegistry({ file, readFile = fs.readFileSync } = {}) {
  const rawText = readFile(file, 'utf8');

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw invalidRegistry('Registry file is not valid JSON');
  }

  if (!isPlainObject(parsed)) {
    throw invalidRegistry('Registry must be a JSON object');
  }
  if (!Array.isArray(parsed.systems)) {
    throw invalidRegistry('Registry must contain a systems array');
  }

  const errors = [];
  const candidates = [];

  for (const raw of parsed.systems) {
    const errorId = isPlainObject(raw) && typeof raw.id === 'string' ? raw.id : null;
    try {
      candidates.push(validateSystem(raw));
    } catch (error) {
      errors.push({ id: errorId, message: error.message });
    }
  }

  const counts = new Map();
  for (const system of candidates) {
    counts.set(system.id, (counts.get(system.id) ?? 0) + 1);
  }

  const systems = new Map();
  for (const system of candidates) {
    if (counts.get(system.id) > 1) {
      errors.push({ id: system.id, message: `duplicate system id '${system.id}'` });
    } else {
      systems.set(system.id, system);
    }
  }

  return { systems, errors };
}

/**
 * Return the validated system object for `id`.
 *
 * A system present only in `errors` is reported as `SYSTEM_INVALID` (exit 2);
 * an id the registry has never heard of is `SYSTEM_NOT_FOUND` (exit 4).
 */
export function resolveSystem(registry, id) {
  const systems = registry && registry.systems instanceof Map ? registry.systems : new Map();
  const system = systems.get(id);
  if (system) {
    return system;
  }

  const errors = (registry && registry.errors) || [];
  if (errors.some((error) => error.id === id)) {
    throw new CorpctlError('SYSTEM_INVALID', `System '${id}' has an invalid configuration`, {
      exitCode: EXIT_CODES.USAGE,
    });
  }

  throw new CorpctlError('SYSTEM_NOT_FOUND', `Unknown system '${id}'`, {
    exitCode: EXIT_CODES.NOT_FOUND,
  });
}

function win32Path(...segments) {
  return path.win32.join(...segments);
}

function posixPath(...segments) {
  return path.posix.join(...segments);
}

/**
 * User-level registry path. Never requires administrator rights on any
 * platform; falls back to the conventional home-relative location when an
 * environment variable is absent.
 */
export function defaultRegistryPath({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA || win32Path(home, 'AppData', 'Roaming');
    return win32Path(appData, 'CorpCtl', 'registry.json');
  }
  if (platform === 'darwin') {
    return posixPath(home, 'Library', 'Application Support', 'CorpCtl', 'registry.json');
  }
  return posixPath(home, '.config', 'corpctl', 'registry.json');
}
