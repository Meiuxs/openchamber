/**
 * Authentication providers for corpctl.
 *
 * Two protocols live here:
 *   - external login commands, whose stdout is the credential;
 *   - the OIDC device authorization grant (RFC 8628), with token refresh.
 *
 * The module is dependency-free: only Node built-ins and the global `fetch`.
 * Nothing in this module may put a token, a device code, a refresh token or an
 * upstream response body into an error message.
 */

import { execFileSync } from 'node:child_process';

import { CorpctlError, EXIT_CODES } from './errors.mjs';
import { normalizeBrowserUrl, normalizeHttpUrl } from './url-policy.mjs';

const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const DEFAULT_INTERVAL_SECONDS = 5;
const MIN_INTERVAL_MS = 1000;
const DEFAULT_EXPIRES_IN_SECONDS = 600;
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_LOGIN_TIMEOUT_MS = 120000;
const DEFAULT_TOKEN_TYPE = 'Bearer';
const SLOW_DOWN_INCREMENT_MS = 5000;
const EXPIRY_SKEW_MS = 60000;

function configInvalid(message) {
  return new CorpctlError('AUTH_CONFIG_INVALID', message, { exitCode: EXIT_CODES.USAGE });
}

function authFailed(message) {
  return new CorpctlError('AUTH_FAILED', message, { exitCode: EXIT_CODES.AUTH });
}

function authMissing(message) {
  return new CorpctlError('AUTH_MISSING', message, { exitCode: EXIT_CODES.AUTH });
}

function upstreamError(message) {
  return new CorpctlError('UPSTREAM_ERROR', message, { exitCode: EXIT_CODES.UPSTREAM });
}

/** Trimmed non-empty string or null. */
function stringField(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Finite number from a JSON value or numeric string, else null. */
function numberField(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** True for 2xx responses, tolerating minimal fetch doubles in tests. */
function responseOk(response) {
  if (response && typeof response.ok === 'boolean') return response.ok;
  const status = numberField(response && response.status);
  return status !== null && status >= 200 && status < 300;
}

function responseStatus(response) {
  return numberField(response && response.status);
}

/**
 * External login command provider.
 *
 * `run` follows the repo convention used by credential proxies:
 * `run(command, args, options)` returns stdout and throws on a non-zero exit
 * (the thrown error may carry `.status`). The injected function is never
 * called with a shell, so arguments cannot be re-interpreted by one.
 *
 * Returns the trimmed stdout, or throws AUTH_FAILED / AUTH_MISSING. stderr is
 * deliberately discarded because it may contain the credential.
 */
export function runLoginCommand(spec, { run = execFileSync, timeoutMs = DEFAULT_LOGIN_TIMEOUT_MS } = {}) {
  if (!spec || typeof spec !== 'object' || typeof spec.command !== 'string' || spec.command.trim() === '') {
    throw configInvalid('Login command is not configured');
  }
  const args = Array.isArray(spec.args) ? spec.args.map(String) : [];
  let result;
  try {
    result = run(spec.command, args, {
      shell: false,
      timeout: timeoutMs,
      encoding: 'utf8',
      // Capture stderr: a login helper must not be able to print credentials or
      // diagnostics into the caller's terminal.
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw authFailed('Login command failed');
  }

  // Accept both injection styles used in this repo: raw stdout (execFileSync
  // with an encoding) or a result object with status/stdout.
  let status = 0;
  let output = result;
  if (
    result &&
    typeof result === 'object' &&
    ('stdout' in result || 'status' in result || 'exitCode' in result)
  ) {
    status = numberField(result.status) ?? numberField(result.exitCode) ?? 0;
    output = result.stdout;
  }
  if (status !== 0) throw authFailed('Login command failed');

  const credential = String(output ?? '').trim();
  if (credential === '') throw authMissing('Login command returned no credential');
  return credential;
}

/** Build `scope` from the configured scopes; absent/empty means no field. */
function scopeField(scopes) {
  if (Array.isArray(scopes)) {
    const parts = scopes.map((scope) => String(scope).trim()).filter(Boolean);
    return parts.length === 0 ? null : parts.join(' ');
  }
  return stringField(scopes);
}

/** Create the OIDC device-flow client. Configuration errors throw eagerly. */
export function createOidcProvider(config, { fetchImpl = fetch, now = Date.now } = {}) {
  if (!config || typeof config !== 'object') {
    throw configInvalid('OIDC provider config is required');
  }

  const clientId = stringField(config.clientId);
  if (clientId === null) throw configInvalid('OIDC client id is required');

  const issuer = stringField(config.issuer);
  const configuredDeviceEndpoint = stringField(config.deviceAuthorizationEndpoint);
  const configuredTokenEndpoint = stringField(config.tokenEndpoint);
  if (issuer === null && (configuredDeviceEndpoint === null || configuredTokenEndpoint === null)) {
    throw configInvalid('OIDC issuer or explicit endpoints are required');
  }

  const scopes = scopeField(config.scopes);
  const audience = stringField(config.audience);
  const timeoutMs = numberField(config.timeoutMs);
  const requestTimeoutMs = timeoutMs !== null && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  // The registry always injects both flags. When this provider is constructed
  // directly without them (tests, library use) URL shape is still validated,
  // but the HTTPS/loopback policy is not imposed.
  const policyEnforced =
    typeof config.allowInsecure === 'boolean' || typeof config.allowLoopback === 'boolean';
  const urlPolicy = policyEnforced
    ? { allowInsecure: config.allowInsecure === true, allowLoopback: config.allowLoopback === true }
    : { allowInsecure: true, allowLoopback: true };

  function checkConfiguredEndpoint(value, label) {
    if (value === null) return null;
    try {
      return normalizeHttpUrl(value, label, urlPolicy);
    } catch (error) {
      throw configInvalid(error.message);
    }
  }

  function checkDiscoveredEndpoint(value, label) {
    try {
      return normalizeHttpUrl(value, label, urlPolicy);
    } catch {
      throw upstreamError(`OIDC discovery returned an unsafe ${label}`);
    }
  }

  /**
   * A verification URL is opened in the browser, so it may carry a `user_code`
   * query. It still has to be http(s), credential-free, and obey the system's
   * HTTPS/loopback policy: `--open` must never hand `file:` or `javascript:`
   * to the operating system.
   */
  function checkVerificationUrl(value, label) {
    try {
      return normalizeBrowserUrl(value, label, urlPolicy);
    } catch {
      throw upstreamError(`OIDC device authorization returned an unsafe ${label}`);
    }
  }

  const checkedDeviceEndpoint = checkConfiguredEndpoint(
    configuredDeviceEndpoint,
    'deviceAuthorizationEndpoint',
  );
  const checkedTokenEndpoint = checkConfiguredEndpoint(configuredTokenEndpoint, 'tokenEndpoint');

  let cachedEndpoints = null;

  function clockMs() {
    const value = typeof now === 'function' ? now() : now;
    return numberField(value) ?? Date.now();
  }

  async function request(url, init, operation) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      // Redirects are never followed: a 307/308 would replay the form body
      // (device code or refresh token) to whatever host the redirect names.
      return await fetchImpl(url, { ...init, redirect: 'manual', signal: controller.signal });
    } catch {
      throw upstreamError(`OIDC ${operation} request failed`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function readJson(response, operation) {
    let parsed;
    try {
      if (response && typeof response.text === 'function') {
        parsed = JSON.parse(await response.text());
      } else if (response && typeof response.json === 'function') {
        parsed = await response.json();
      }
    } catch {
      // The parse error can quote the body; never surface it.
      parsed = undefined;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw upstreamError(`OIDC ${operation} response was not a JSON object`);
    }
    return parsed;
  }

  async function discover() {
    if (cachedEndpoints !== null) return cachedEndpoints;
    if (checkedDeviceEndpoint !== null && checkedTokenEndpoint !== null) {
      cachedEndpoints = {
        deviceAuthorizationEndpoint: checkedDeviceEndpoint,
        tokenEndpoint: checkedTokenEndpoint,
      };
      return cachedEndpoints;
    }

    // Eager validation guarantees an issuer whenever discovery is needed.
    const discoveryUrl = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    const response = await request(discoveryUrl, { method: 'GET', headers: { accept: 'application/json' } }, 'discovery');
    if (!responseOk(response)) throw upstreamError('OIDC discovery failed');
    const body = await readJson(response, 'discovery');

    // A discovery document that claims a different issuer would let a
    // compromised endpoint redirect token traffic elsewhere.
    const discoveredIssuer = stringField(body.issuer);
    if (discoveredIssuer !== null) {
      const expected = issuer.replace(/\/+$/, '');
      if (discoveredIssuer.replace(/\/+$/, '') !== expected) {
        throw upstreamError('OIDC discovery issuer does not match the configured issuer');
      }
    }

    const rawDeviceEndpoint =
      stringField(body.device_authorization_endpoint) ?? checkedDeviceEndpoint;
    const rawTokenEndpoint = stringField(body.token_endpoint) ?? checkedTokenEndpoint;
    if (rawDeviceEndpoint === null || rawTokenEndpoint === null) {
      throw configInvalid('OIDC discovery response is missing endpoints');
    }

    cachedEndpoints = {
      deviceAuthorizationEndpoint: checkDiscoveredEndpoint(
        rawDeviceEndpoint,
        'device authorization endpoint',
      ),
      tokenEndpoint: checkDiscoveredEndpoint(rawTokenEndpoint, 'token endpoint'),
    };
    return cachedEndpoints;
  }

  async function postForm(url, fields, operation) {
    return request(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams(fields).toString(),
      },
      operation,
    );
  }

  async function begin() {
    const { deviceAuthorizationEndpoint } = await discover();
    const fields = { client_id: clientId };
    if (scopes !== null) fields.scope = scopes;
    if (audience !== null) fields.audience = audience;

    const response = await postForm(deviceAuthorizationEndpoint, fields, 'device authorization');
    if (!responseOk(response)) {
      const status = responseStatus(response);
      throw upstreamError(
        status === null
          ? 'OIDC device authorization failed'
          : `OIDC device authorization failed (HTTP ${status})`,
      );
    }
    const body = await readJson(response, 'device authorization');

    const deviceCode = stringField(body.device_code);
    const userCode = stringField(body.user_code);
    // RFC 8628 originally named this field `verification_url`.
    const rawVerificationUri =
      stringField(body.verification_uri) ?? stringField(body.verification_url);
    if (deviceCode === null || userCode === null || rawVerificationUri === null) {
      throw upstreamError('OIDC device authorization response is missing fields');
    }

    const verificationUri = checkVerificationUrl(rawVerificationUri, 'verification URI');
    const rawVerificationComplete = stringField(body.verification_uri_complete);
    const verificationUriComplete =
      rawVerificationComplete === null
        ? null
        : checkVerificationUrl(rawVerificationComplete, 'verification URI');

    const intervalSeconds = numberField(body.interval) ?? DEFAULT_INTERVAL_SECONDS;
    const expiresInSeconds = numberField(body.expires_in) ?? DEFAULT_EXPIRES_IN_SECONDS;

    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete,
      // RFC 8628 lets the server pick the interval. A zero or negative value
      // would otherwise turn the poll loop into a hot loop against the IdP.
      intervalMs: Math.max(MIN_INTERVAL_MS, Math.round(intervalSeconds * 1000)),
      expiresAt: clockMs() + Math.max(0, expiresInSeconds) * 1000,
    };
  }

  function tokenFromBody(body, previousRefreshToken = null) {
    const accessToken = stringField(body.access_token);
    if (accessToken === null) throw upstreamError('OIDC token response is missing an access token');

    const tokenType = stringField(body.token_type) ?? DEFAULT_TOKEN_TYPE;
    if (tokenType.toLowerCase() !== 'bearer') {
      // corpctl only knows how to send a Bearer token; silently sending one
      // for a DPoP/MAC token would fail with a confusing upstream error.
      throw upstreamError(`OIDC token type "${tokenType}" is not supported`);
    }

    const refreshToken = stringField(body.refresh_token) ?? previousRefreshToken;
    const expiresInSeconds = numberField(body.expires_in);

    return {
      accessToken,
      refreshToken,
      expiresAt:
        expiresInSeconds === null ? null : clockMs() + Math.max(0, expiresInSeconds) * 1000,
      tokenType,
    };
  }

  async function poll(device) {
    if (!device || typeof device !== 'object' || stringField(device.deviceCode) === null) {
      throw configInvalid('Device authorization state is required');
    }
    const { tokenEndpoint } = await discover();
    const response = await postForm(
      tokenEndpoint,
      {
        grant_type: DEVICE_CODE_GRANT,
        device_code: device.deviceCode,
        client_id: clientId,
      },
      'token',
    );

    if (responseOk(response)) {
      return tokenFromBody(await readJson(response, 'token'));
    }

    if (responseStatus(response) === 400) {
      const body = await readJson(response, 'token');
      switch (body && body.error) {
        case 'authorization_pending':
          return null;
        case 'slow_down': {
          const current = numberField(device.intervalMs) ?? 0;
          device.intervalMs = current + SLOW_DOWN_INCREMENT_MS;
          return null;
        }
        case 'access_denied':
          throw authFailed('Device authorization was denied');
        case 'expired_token':
          throw authFailed('Device authorization expired');
        default:
          throw upstreamError('OIDC token request failed (HTTP 400)');
      }
    }

    const status = responseStatus(response);
    throw upstreamError(
      status === null ? 'OIDC token request failed' : `OIDC token request failed (HTTP ${status})`,
    );
  }

  async function refresh(refreshToken) {
    const currentRefreshToken = stringField(refreshToken);
    if (currentRefreshToken === null) throw authMissing('Refresh token is required');

    const { tokenEndpoint } = await discover();
    const response = await postForm(
      tokenEndpoint,
      {
        grant_type: 'refresh_token',
        refresh_token: currentRefreshToken,
        client_id: clientId,
      },
      'token',
    );

    if (responseOk(response)) {
      return tokenFromBody(await readJson(response, 'token'), currentRefreshToken);
    }

    if (responseStatus(response) === 400) {
      const body = await readJson(response, 'token');
      if (body && body.error === 'invalid_grant') {
        throw authFailed('Refresh token is invalid or expired');
      }
      throw upstreamError('OIDC token request failed (HTTP 400)');
    }

    const status = responseStatus(response);
    throw upstreamError(
      status === null ? 'OIDC token request failed' : `OIDC token request failed (HTTP ${status})`,
    );
  }

  return { discover, begin, poll, refresh };
}

/**
 * Normalize an OIDC credential object. snake_case keys are accepted so stored
 * values written by other tools still load. Returns null for anything that is
 * not a usable credential, including a stored value explicitly marked as a
 * different credential kind.
 */
function normalizeStoredCredential(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.kind !== undefined && value.kind !== 'oidc') return null;
  const accessToken = stringField(value.accessToken) ?? stringField(value.access_token);
  if (accessToken === null) return null;
  return {
    kind: 'oidc',
    accessToken,
    refreshToken: stringField(value.refreshToken) ?? stringField(value.refresh_token),
    expiresAt: numberField(value.expiresAt) ?? numberField(value.expires_at),
    tokenType: stringField(value.tokenType) ?? stringField(value.token_type) ?? DEFAULT_TOKEN_TYPE,
  };
}

/**
 * Decode a value read from the OS credential store.
 *
 * OIDC credentials are stored as a JSON string; other auth schemes store a
 * bare value, which is not an OIDC credential and therefore yields null.
 */
export function parseStoredCredential(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return normalizeStoredCredential(parsed);
}

/**
 * Encode a credential for the OS credential store.
 *
 * A bare string is treated as a non-OIDC value and returned unchanged. An
 * OIDC credential object is normalized and JSON-encoded so a later
 * parseStoredCredential call returns the same shape.
 */
export function serializeStoredCredential(value) {
  if (typeof value === 'string') return value;
  const normalized = normalizeStoredCredential(value);
  if (normalized === null) throw configInvalid('Credential value is not serializable');
  return JSON.stringify(normalized);
}

/**
 * True when the stored credential is expired, or will expire within `skewMs`.
 * A credential without an expiry time cannot be known to be expired.
 */
export function isExpired(stored, now = Date.now(), skewMs = EXPIRY_SKEW_MS) {
  if (!stored || typeof stored !== 'object') return true;
  const expiresAt = numberField(stored.expiresAt);
  if (expiresAt === null) return false;
  const reference = numberField(now) ?? Date.now();
  const skew = numberField(skewMs) ?? 0;
  return reference >= expiresAt - skew;
}
