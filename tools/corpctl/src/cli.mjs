/**
 * Top-level CLI orchestration for corpctl.
 *
 * Flow: parse -> help/version/global health/init/auth -> registry -> system ->
 * credential -> adapter -> dispatch -> envelope -> audit -> stdout -> exit code.
 *
 * Every user-facing success is a JSON envelope on stdout; failures write only
 * an error envelope to stdout plus one fixed hint line to stderr. Credentials
 * never reach stdout, stderr, argv or the audit log.
 */

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseArgv } from './args.mjs';
import { createAuditLogger, defaultAuditPath } from './audit.mjs';
import {
  createOidcProvider,
  isExpired,
  parseStoredCredential,
  runLoginCommand,
  serializeStoredCredential,
} from './auth-providers.mjs';
import {
  createCredentialStore,
  describeCredential,
  pickHeader,
  resolveCredential,
} from './credentials.mjs';
import { okEnvelope, errorEnvelope } from './envelope.mjs';
import { CorpctlError, EXIT_CODES } from './errors.mjs';
import {
  assertWritePreconditions,
  computeIdempotencyKey,
  createHttpAdapter,
} from './http-adapter.mjs';
import { defaultRegistryPath, loadRegistry, resolveSystem } from './registry.mjs';
import { VERSION } from './version.mjs';

const WRITE_VERBS = new Set(['create', 'update', 'delete']);
// Auth types whose credential comes from `corpctl auth login`. `oidc` renews
// itself on a 401. A `login` command is re-run only when the registry opts in
// with `auth.login.renewOnUnauthorized`, because a helper can be interactive,
// slow, or trip upstream risk controls.
const LOGIN_AUTH_TYPES = new Set(['login', 'oidc']);

function loginRenewsOnUnauthorized(system) {
  const login = system && system.auth && typeof system.auth === 'object' ? system.auth.login : null;
  return (
    authTypeOf(system) === 'login' &&
    login !== null &&
    typeof login === 'object' &&
    login.renewOnUnauthorized === true
  );
}

/** Whether a 401 may be recovered by renewing the credential. */
function canRenewCredential(system) {
  return authTypeOf(system) === 'oidc' || loginRenewsOnUnauthorized(system);
}
// `default` is the static-credential sample; `sso` shows a complete OIDC and
// login-command entry, so an SSO rollout does not start from a blank auth block.
const REGISTRY_TEMPLATES = {
  default: new URL('../templates/registry.example.json', import.meta.url),
  sso: new URL('../templates/registry.sso.example.json', import.meta.url),
};
const DEFAULT_SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const HELP_TEXT = `corpctl ${VERSION} - safe access to intranet systems through a declarative registry

Usage:
  corpctl --help | --version
  corpctl health
  corpctl init [--force] [--template default|sso]
  corpctl auth set|status|delete|probe <system>
  corpctl auth login <system> [--open]
  corpctl <system> health|describe
  corpctl <system> <resource> list|get|search [--limit N] [--cursor C] [--fields a,b]
  corpctl <system> <resource> create|update|delete --data JSON [--confirm | --dry-run]
                                   [--idempotency-key KEY] [--data-file FILE]

Options accept both --name value and --name=value.

Options:
  --limit N            Page size, 1..200 (default 20); list/search only
  --cursor C           Opaque pagination cursor; list/search only
  --fields a,b         Project response fields; resource reads only
  --timeout S          HTTP request timeout in seconds (default 30)
  --data JSON          Write body; write commands only
  --data-file FILE     Write body read from a JSON file; write commands only
  --idempotency-key K  Explicit idempotency key; write commands only
  --dry-run            Preview a write without sending it; write commands only
  --confirm            Required to execute a write; write commands only
  --json               Emit JSON (already the default)
  --force              init only: overwrite an existing registry (with backup)
  --template NAME      init template: default (static credentials) or sso
  --open               auth login only: open the verification URL in a browser

Exit codes:
  0 success, 1 internal, 2 usage, 3 auth, 4 not found, 5 upstream, 6 confirmation
`;

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Let an explicit `--timeout` override `auth.oidc.timeoutMs`. Without the flag
 * the registry value (or the provider's 30 s default) stays in effect.
 */
function oidcConfig(system, timeoutOverrideMs) {
  const oidc = system.auth.oidc;
  if (timeoutOverrideMs === null || timeoutOverrideMs === undefined) return oidc;
  return { ...oidc, timeoutMs: timeoutOverrideMs };
}

/**
 * A dry run resolves no credential, so the adapter has no header name to mask.
 * Derive it from the declared scheme and always render the value as `***`.
 */
function maskedPreviewHeaders(system, headers) {
  if (headers && typeof headers === 'object' && Object.keys(headers).length > 0) {
    return headers;
  }
  const auth = (system && system.auth) || {};
  const rawScheme = auth.scheme ?? auth.header;
  const scheme = typeof rawScheme === 'string' ? rawScheme.trim().toLowerCase() : 'bearer';
  const headerName =
    scheme === 'private-token' ? 'PRIVATE-TOKEN' : scheme === 'cookie' ? 'Cookie' : 'Authorization';
  return { [headerName]: '***' };
}

function resolveConfigDir(env, home, platform) {
  if (platform === 'win32') {
    const roaming = nonEmpty(env.APPDATA) ?? path.win32.join(home, 'AppData', 'Roaming');
    return path.win32.join(roaming, 'CorpCtl');
  }
  if (platform === 'darwin') {
    return path.posix.join(home, 'Library', 'Application Support', 'CorpCtl');
  }
  const configHome = nonEmpty(env.XDG_CONFIG_HOME) ?? path.posix.join(home, '.config');
  return path.posix.join(configHome, 'corpctl');
}

function buildPaths(env) {
  const platform = process.platform;
  const home = nonEmpty(env.HOME) ?? nonEmpty(env.USERPROFILE) ?? os.homedir();

  return {
    platform,
    home,
    registryPath:
      nonEmpty(env.CORPCTL_REGISTRY) ?? defaultRegistryPath({ platform, env, home }),
    auditPath: nonEmpty(env.CORPCTL_AUDIT_FILE) ?? defaultAuditPath({ platform, env, home }),
    configDir: nonEmpty(env.CORPCTL_CONFIG_DIR) ?? resolveConfigDir(env, home, platform),
  };
}

function resolveActor(env) {
  const explicit = nonEmpty(env.CORPCTL_ACTOR);
  if (explicit !== null) return explicit;
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
}

function createStore(env, paths) {
  const store = createCredentialStore({
    platform: paths.platform,
    home: paths.home,
    appDir: paths.configDir,
  });

  // Reading the OS store is not free (on Windows each read starts PowerShell),
  // and one invocation may read the same credential several times. Cache the
  // last read per system; every write invalidates it.
  const cache = new Map();
  return {
    backend: store.backend,
    get(systemId) {
      if (!cache.has(systemId)) cache.set(systemId, store.get(systemId));
      return cache.get(systemId);
    },
    /** Bypass the cache: used when another process may have rotated a token. */
    peek(systemId) {
      const value = store.get(systemId);
      cache.set(systemId, value);
      return value;
    },
    set(systemId, value) {
      cache.delete(systemId);
      return store.set(systemId, value);
    },
    delete(systemId) {
      cache.delete(systemId);
      return store.delete(systemId);
    },
    status(systemId) {
      const status = store.status(systemId);
      if (!cache.has(systemId) && status && status.present === false) {
        cache.set(systemId, null);
      }
      return status;
    },
  };
}

function authTypeOf(system) {
  const auth = system && typeof system.auth === 'object' && system.auth !== null ? system.auth : {};
  return typeof auth.type === 'string' ? auth.type : 'auto';
}

function authFailed(message) {
  return new CorpctlError('AUTH_FAILED', message, { exitCode: EXIT_CODES.AUTH });
}

function loginHint(system) {
  return `run corpctl auth login ${system.id}`;
}

/**
 * Audit label for the credential actually used. OIDC and login credentials
 * live in the OS store, so `credential.mode` alone would report `keychain` and
 * hide which login flow produced them.
 */
function auditAuthMode(system, credential) {
  const type = authTypeOf(system);
  if (type === 'oidc' || type === 'login') return type;
  return credential ? credential.mode : type;
}

/**
 * Open a validated verification URL in the platform browser. A failure to
 * launch is reported, never fatal: the URL and code are already on stderr.
 */
function openInBrowser(url) {
  return new Promise((resolve) => {
    const command =
      process.platform === 'win32' ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

/** The registry-configured login command, honoring its timeout. */
function runConfiguredLogin(system) {
  const spec = system.auth && typeof system.auth.login === 'object' ? system.auth.login : null;
  const timeoutMs = spec && Number.isInteger(spec.timeoutMs) ? spec.timeoutMs : undefined;
  return runLoginCommand(spec, { timeoutMs });
}

/** True for the AUTH_FAILED the provider raises for an invalid refresh token. */
function isInvalidGrant(error) {
  return error instanceof CorpctlError && error.code === 'AUTH_FAILED';
}

/** Build an adapter credential from a bare token, keeping the scheme. */
function credentialFromToken(system, token, mode) {
  const auth = system && typeof system.auth === 'object' && system.auth !== null ? system.auth : {};
  const header = pickHeader(auth.scheme ?? auth.header ?? 'Bearer', token);
  return { token, mode, headerName: header.headerName, headerValue: header.headerValue };
}

/**
 * Refresh a stored OIDC credential and persist the new token.
 *
 * A rejected refresh token is AUTH_FAILED (exit 3) with the command that
 * rebuilds the credential. Transport, discovery and IdP failures keep their own
 * code (exit 5) and `retryable` flag: retrying a 5xx is correct, re-running
 * `auth login` is not. When the IdP rotates refresh tokens, a concurrent
 * process may already have stored a newer one; that case is retried once.
 */
async function refreshOidcCredential(system, { store, fetchImpl, now, timeoutOverrideMs = null }) {
  const stored = parseStoredCredential(store.get(system.id));
  if (stored === null) {
    throw authFailed(`No stored OIDC credential for system "${system.id}"; ${loginHint(system)}`);
  }
  if (typeof stored.refreshToken !== 'string' || stored.refreshToken.trim() === '') {
    throw authFailed(
      `OIDC credential for system "${system.id}" has no refresh token; ${loginHint(system)}`,
    );
  }

  const provider = createOidcProvider(oidcConfig(system, timeoutOverrideMs), { fetchImpl, now });

  async function exchange(refreshToken) {
    try {
      return await provider.refresh(refreshToken);
    } catch (error) {
      if (isInvalidGrant(error)) {
        throw authFailed(`${error.message} for system "${system.id}"; ${loginHint(system)}`);
      }
      if (error instanceof CorpctlError) {
        throw new CorpctlError(error.code, `${error.message} for system "${system.id}"`, {
          exitCode: error.exitCode,
          retryable: error.retryable,
          details: error.details,
        });
      }
      throw authFailed(`OIDC token refresh failed for system "${system.id}"; ${loginHint(system)}`);
    }
  }

  let tokens;
  try {
    tokens = await exchange(stored.refreshToken);
  } catch (error) {
    const reread = () =>
      typeof store.peek === 'function' ? store.peek(system.id) : store.get(system.id);
    const latest = isInvalidGrant(error) ? parseStoredCredential(reread()) : null;
    if (latest === null || latest.refreshToken === stored.refreshToken) throw error;
    tokens = await exchange(latest.refreshToken);
  }

  store.set(system.id, serializeStoredCredential(tokens));
  return tokens;
}

/**
 * Resolve the credential for one request, renewing an expired OIDC token
 * before the request instead of waiting for a 401.
 */
async function resolveCredentialForRequest(
  system,
  { env, store, fetchImpl, now, platform, home, timeoutOverrideMs = null },
) {
  const credential = resolveCredential(system, { env, store, platform, home });
  if (authTypeOf(system) !== 'oidc') return credential;

  const stored = parseStoredCredential(store.get(system.id));
  // resolveCredential already rejected an unusable blob; keep its result.
  if (stored === null || !isExpired(stored, now())) return credential;

  const tokens = await refreshOidcCredential(system, {
    store,
    fetchImpl,
    now,
    timeoutOverrideMs,
  });
  return credentialFromToken(system, tokens.accessToken, credential.mode);
}

/**
 * Recover from an upstream 401. OIDC refreshes its token; a `login` system
 * re-runs its helper only when `auth.login.renewOnUnauthorized` is set, and
 * stores the fresh credential so later invocations reuse it. An OIDC
 * credential without a refresh token fails instead of starting a new device
 * flow, because a CLI invocation cannot ask the user for a code.
 */
async function recoverAfterUnauthorized(system, {
  store,
  fetchImpl,
  now,
  timeoutOverrideMs = null,
}) {
  if (loginRenewsOnUnauthorized(system)) {
    const token = runConfiguredLogin(system);
    store.set(system.id, token);
    return credentialFromToken(system, token, 'keychain');
  }
  const tokens = await refreshOidcCredential(system, {
    store,
    fetchImpl,
    now,
    timeoutOverrideMs,
  });
  return credentialFromToken(system, tokens.accessToken, 'keychain');
}

/** A 401 is recoverable; 403 (missing permission) must never be retried. */
function isUnauthorized(error) {
  return (
    error instanceof CorpctlError &&
    error.code === 'AUTH_FAILED' &&
    error.details !== null &&
    typeof error.details === 'object' &&
    error.details.status === 401
  );
}

/**
 * Run a request and retry it exactly once after recovering from a 401. The
 * recovered credential is returned so the caller can update its audit state.
 *
 * `allowRetry` is false for requests the upstream might already have applied:
 * `create` and an `update` whose HTTP method is POST. Replaying either creates
 * a duplicate unless the upstream honors Idempotency-Key.
 */
async function performWithAuthRetry({ system, credential, dryRun, perform, recover, allowRetry = true }) {
  try {
    return { data: await perform(credential), credential };
  } catch (error) {
    if (
      dryRun ||
      allowRetry === false ||
      !canRenewCredential(system) ||
      !isUnauthorized(error)
    ) {
      throw error;
    }
    const recovered = await recover();
    return { data: await perform(recovered), credential: recovered };
  }
}

function readRegistry(paths) {
  try {
    return loadRegistry({ file: paths.registryPath });
  } catch (error) {
    if (error instanceof CorpctlError) throw error;
    if (error && error.code === 'ENOENT') {
      throw new CorpctlError('REGISTRY_NOT_FOUND', 'Registry file was not found', {
        exitCode: EXIT_CODES.NOT_FOUND,
      });
    }
    throw new CorpctlError('REGISTRY_INVALID', 'Registry file could not be read', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
}

/**
 * Non-fatal global health snapshot. Never contacts an upstream and never throws
 * for a missing or malformed registry: both are reported as `registry.ok: false`.
 */
function checkHealth({ paths, audit }) {
  let systems = 0;
  let errors = [];
  let ok = true;

  try {
    const registry = loadRegistry({ file: paths.registryPath });
    systems = registry.systems.size;
    errors = registry.errors;
    ok = errors.length === 0;
  } catch (error) {
    ok = false;
    if (error instanceof CorpctlError) {
      errors = [{ id: null, message: error.message }];
    } else if (error && error.code === 'ENOENT') {
      errors = [{ id: null, message: 'Registry file was not found' }];
    } else {
      errors = [{ id: null, message: 'Registry file could not be read' }];
    }
  }

  let writable = false;
  try {
    audit.ensureWritable();
    writable = true;
  } catch {
    writable = false;
  }

  return {
    cliVersion: VERSION,
    registry: { path: paths.registryPath, ok, systems, errors },
    audit: { path: paths.auditPath, writable },
    node: process.version,
  };
}

function initRegistry(paths, options, now = Date.now) {
  const existed = existsSync(paths.registryPath);
  if (existed && options.force !== true) {
    throw new CorpctlError(
      'REGISTRY_EXISTS',
      'Registry file already exists; pass --force to overwrite it',
      { exitCode: EXIT_CODES.USAGE },
    );
  }

  const templateName = options.template ?? 'default';
  const templateUrl = REGISTRY_TEMPLATES[templateName];
  if (!templateUrl) {
    throw new CorpctlError('USAGE', `Unknown init template "${templateName}"`, {
      exitCode: EXIT_CODES.USAGE,
    });
  }

  let template;
  try {
    template = readFileSync(templateUrl, 'utf8');
  } catch {
    throw new CorpctlError('INTERNAL', 'Bundled registry template is unavailable', {
      exitCode: EXIT_CODES.INTERNAL,
    });
  }

  let backup = null;
  try {
    mkdirSync(path.dirname(paths.registryPath), { recursive: true, mode: 0o700 });
    if (existed) {
      // Overwriting a user-owned registry is destructive: keep a recoverable
      // copy next to it before the template replaces the original.
      const stamp = new Date(now()).toISOString().replaceAll(':', '');
      backup = `${paths.registryPath}.bak-${stamp}`;
      copyFileSync(paths.registryPath, backup);
    }
    writeFileSync(paths.registryPath, template, { encoding: 'utf8', mode: 0o600 });
  } catch {
    throw new CorpctlError('WRITE_FAILED', 'Registry file could not be written', {
      exitCode: EXIT_CODES.INTERNAL,
    });
  }

  return { path: paths.registryPath, template: templateName, created: true, overwritten: existed, backup };
}

async function readFirstLine(stream) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return '';

  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    const newline = buffer.indexOf('\n');
    if (newline !== -1) {
      buffer = buffer.slice(0, newline);
      break;
    }
  }
  return buffer.replace(/\r$/, '').trim();
}

async function runAuth(
  command,
  { env, paths, stdin, stderr, fetchImpl, now, sleep, openUrl, state, timeoutOverrideMs },
) {
  const store = createStore(env, paths);

  if (command.action === 'status') {
    // `status` reports the credential the registry system would actually use.
    // It never executes an `exec` command and never returns a token.
    const registry = readRegistry(paths);
    const system = resolveSystem(registry, command.system);
    const type = authTypeOf(system);
    const report = describeCredential(system, { env, store });
    // `auto` has no single source until a credential resolves: report the
    // source `status` found, not the registry keyword.
    state.authMode = type === 'login' || type === 'oidc' ? type : report.source;
    return report;
  }

  if (command.action === 'probe') {
    const registry = readRegistry(paths);
    const system = resolveSystem(registry, command.system);
    const type = authTypeOf(system);

    if (type === 'oidc') {
      // Discovery only: no device code, no credential, no browser. This is the
      // first check an operator runs after writing an OIDC entry.
      state.authMode = 'oidc';
      const provider = createOidcProvider(oidcConfig(system, timeoutOverrideMs), {
        fetchImpl,
        now,
      });
      return { system: system.id, mode: 'oidc', ok: true, ...(await provider.discover()) };
    }

    if (type === 'login') {
      state.authMode = 'login';
      const spec = system.auth.login;
      // A bare command name is resolved through PATH when it runs; only an
      // absolute path can be checked here without executing anything.
      const executable = path.isAbsolute(spec.command) ? existsSync(spec.command) : null;
      return {
        system: system.id,
        mode: 'login',
        ok: true,
        command: spec.command,
        args: Array.isArray(spec.args) ? spec.args : [],
        timeoutMs: spec.timeoutMs ?? null,
        executable,
      };
    }

    // Static credential types: report the configured source without a token.
    const credential = describeCredential(system, { env, store });
    state.authMode = credential.source;
    return { system: system.id, mode: type, ok: true, credential };
  }

  if (command.action === 'login') {
    const registry = readRegistry(paths);
    const system = resolveSystem(registry, command.system);
    const type = authTypeOf(system);

    if (type === 'login') {
      state.authMode = 'login';
      const token = runConfiguredLogin(system);
      store.set(system.id, token);
      return { system: system.id, mode: 'login', present: true, backend: store.backend };
    }

    if (type === 'oidc') {
      state.authMode = 'oidc';
      const provider = createOidcProvider(oidcConfig(system, timeoutOverrideMs), {
        fetchImpl,
        now,
      });
      const device = await provider.begin();

      // The user needs the URI and code before polling can ever succeed. The
      // complete URI already carries the code, so prefer it; both are public
      // values and neither is a token.
      const verificationUri = device.verificationUriComplete ?? device.verificationUri;
      stderr.write(
        `corpctl: open ${verificationUri} and enter code ${device.userCode}\n`,
      );
      const opened =
        command.options.open === true ? await openUrl(verificationUri) : null;

      let tokens = null;
      while (tokens === null) {
        // Check before polling: an expired device code must not cost another
        // request to the IdP.
        if (now() >= device.expiresAt) {
          throw authFailed(`Device authorization expired; ${loginHint(system)}`);
        }
        tokens = await provider.poll(device);
        if (tokens === null) {
          await sleep(Math.max(1000, device.intervalMs));
        }
      }

      store.set(system.id, serializeStoredCredential(tokens));
      return {
        system: system.id,
        mode: 'oidc',
        present: true,
        backend: store.backend,
        expiresAt: tokens.expiresAt ?? null,
        verificationUri,
        userCode: device.userCode,
        ...(opened === null ? {} : { opened }),
      };
    }

    throw new CorpctlError(
      'USAGE',
      `System "${system.id}" does not support auth login; use corpctl auth set ${system.id}`,
      { exitCode: EXIT_CODES.USAGE },
    );
  }

  if (command.action === 'set') {
    // Resolve the system first: a typo used to succeed and leave an orphaned
    // credential that no command could use.
    const registry = readRegistry(paths);
    const system = resolveSystem(registry, command.system);
    const type = authTypeOf(system);

    // Login-backed credentials are produced by a command or an OAuth flow;
    // accepting a pasted token would silently break their renewal semantics.
    if (LOGIN_AUTH_TYPES.has(type)) {
      throw new CorpctlError(
        'USAGE',
        `System "${system.id}" uses corpctl auth login; run corpctl auth login ${system.id}`,
        { exitCode: EXIT_CODES.USAGE },
      );
    }

    if (stdin && stdin.isTTY === true) {
      const auth = system.auth && typeof system.auth === 'object' ? system.auth : {};
      const scheme = String(auth.scheme ?? auth.header ?? 'Bearer').trim().toLowerCase();
      const kind =
        scheme === 'cookie' ? 'Cookie header' : scheme === 'basic' ? 'base64 user:password' : 'token';
      stderr.write(`corpctl: reading the ${kind} for "${system.id}" from stdin\n`);
    }
    const token = await readFirstLine(stdin);
    if (token === '') {
      throw new CorpctlError('USAGE', 'A token must be provided on stdin', {
        exitCode: EXIT_CODES.USAGE,
      });
    }
    store.set(system.id, token);
    // Report where the freshly stored credential will be read from, which for
    // an `auto` system is the OS store rather than the registry keyword.
    state.authMode = describeCredential(system, { env, store }).source;
  } else if (command.action === 'delete') {
    store.delete(command.system);
  } else {
    throw new CorpctlError('USAGE', 'Unknown auth action', { exitCode: EXIT_CODES.USAGE });
  }

  const status = store.status(command.system);
  return { present: status.present, backend: status.backend };
}

function resolveWriteData(options) {
  if (options.data !== null) return options.data;
  if (options.dataFile === null) return null;

  let raw;
  try {
    raw = readFileSync(options.dataFile, 'utf8');
  } catch {
    throw new CorpctlError('USAGE', 'Option --data-file could not be read', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new CorpctlError('USAGE', 'Option --data-file must contain valid JSON', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
}

async function runSystem(command, { env, paths, fetchImpl, now, state, timeoutOverrideMs }) {
  const registry = readRegistry(paths);
  const system = resolveSystem(registry, command.system);
  state.systemId = system.id;
  state.risk = system.risk ?? null;
  state.endpoint = system.baseUrl;

  if (command.verb === 'describe') {
    // Describe is a local operation: it must not resolve or require a credential.
    const adapter = createHttpAdapter(system, { fetchImpl, now });
    return { data: await adapter.describe() };
  }

  const store = createStore(env, paths);
  let credential = await resolveCredentialForRequest(system, {
    env,
    store,
    fetchImpl,
    now,
    platform: paths.platform,
    home: paths.home,
    timeoutOverrideMs,
  });
  state.authMode = auditAuthMode(system, credential);

  const perform = (activeCredential) =>
    createHttpAdapter(system, { fetchImpl, now, credential: activeCredential }).health({
      timeoutMs: command.options.timeoutMs,
    });

  const outcome = await performWithAuthRetry({
    system,
    credential,
    dryRun: false,
    perform,
    recover: () =>
      recoverAfterUnauthorized(system, {
        env,
        store,
        fetchImpl,
        now,
        timeoutOverrideMs,
      }),
  });

  credential = outcome.credential;
  state.authMode = auditAuthMode(system, credential);
  return { data: outcome.data };
}

async function runResource(
  command,
  { env, paths, fetchImpl, now, audit, state, timeoutOverrideMs },
) {
  const registry = readRegistry(paths);
  const system = resolveSystem(registry, command.system);
  state.systemId = system.id;
  state.risk = system.risk ?? null;
  state.endpoint = system.baseUrl;

  const options = command.options;
  const isWrite = WRITE_VERBS.has(command.verb);
  const isDryRun = isWrite && options.dryRun === true;
  let writeData = null;
  let actor = null;
  let idempotencyKey = null;

  if (isWrite) {
    // Compute the intent before resolving credentials so failed attempts are
    // still audited with a deterministic idempotency key.
    writeData = resolveWriteData(options);
    actor = resolveActor(env);
    idempotencyKey = options.idempotencyKey ?? computeIdempotencyKey({
      system: system.id,
      resource: command.resource,
      verb: command.verb,
      method: command.verb,
      target: { params: command.params ?? {} },
      body: writeData,
      actor,
    });
    state.idempotencyKey = idempotencyKey;
    state.dryRun = isDryRun;

    // readOnly/scope/--confirm are caller-contract errors and must win over a
    // missing credential: an unconfirmed write reports exit 6, not exit 3.
    assertWritePreconditions(system, command.resource, {
      verb: command.verb,
      confirm: options.confirm === true,
      dryRun: isDryRun,
    });
  }

  const store = createStore(env, paths);
  let credential = null;
  if (!isDryRun) {
    credential = await resolveCredentialForRequest(system, {
      env,
      store,
      fetchImpl,
      now,
      platform: paths.platform,
      home: paths.home,
      timeoutOverrideMs,
    });
    state.authMode = auditAuthMode(system, credential);
  }

  // A dry run sends nothing, so it must not resolve a credential and must not
  // require a writable audit log. The adapter receives no credential and no
  // audit gate; the preview header is masked below.
  const requestInput = isWrite
    ? {
        resource: command.resource,
        params: command.params,
        data: writeData,
        confirm: options.confirm,
        dryRun: options.dryRun,
        idempotencyKey,
        actor,
        timeoutMs: options.timeoutMs,
      }
    : {
        resource: command.resource,
        params: command.params,
        limit: options.limit,
        cursor: options.cursor,
        fields: options.fields,
        timeoutMs: options.timeoutMs,
      };

  const perform = (activeCredential) =>
    createHttpAdapter(system, {
      fetchImpl,
      now,
      credential: activeCredential,
      audit: isDryRun ? null : audit,
    })[command.verb](requestInput);

  // A POST may have been applied before the upstream answered 401, so it is
  // never replayed: `create` is always a POST, and an `update` configured with
  // `updateMethod: "POST"` carries the same duplicate-write risk.
  const resourceConfig = Object.hasOwn(system.resources, command.resource)
    ? system.resources[command.resource]
    : null;
  const updateMethod =
    typeof resourceConfig?.updateMethod === 'string'
      ? resourceConfig.updateMethod.toUpperCase()
      : null;
  const retryUnsafe =
    command.verb === 'create' || (command.verb === 'update' && updateMethod === 'POST');

  const outcome = await performWithAuthRetry({
    system,
    credential,
    dryRun: isDryRun,
    perform,
    allowRetry: !retryUnsafe,
    recover: () =>
      recoverAfterUnauthorized(system, {
        env,
        store,
        fetchImpl,
        now,
        timeoutOverrideMs,
      }),
  });

  const data = outcome.data;
  if (!isDryRun && outcome.credential) state.authMode = auditAuthMode(system, outcome.credential);

  if (isDryRun && data && typeof data === 'object' && !Array.isArray(data)) {
    data.headers = maskedPreviewHeaders(system, data.headers);
  }

  if (data && typeof data === 'object' && typeof data.idempotencyKey === 'string') {
    state.idempotencyKey = data.idempotencyKey;
  }
  return { data };
}

function actionFor(command) {
  if (!command) return 'parse';
  if (command.kind === 'resource' || command.kind === 'system') return command.verb;
  if (command.kind === 'auth') return command.action;
  if (command.kind === 'init') return 'init';
  if (command.kind === 'global-health') return 'health';
  return command.kind;
}

function verbFor(command) {
  if (!command) return null;
  if (command.kind === 'resource' || command.kind === 'system') return command.verb;
  if (command.kind === 'auth') return command.action;
  if (command.kind === 'init') return 'init';
  if (command.kind === 'global-health') return 'health';
  return null;
}

/** A write that actually reached upstream and therefore must be audited. */
function isConfirmedWrite(command, state) {
  return Boolean(
    command &&
      command.kind === 'resource' &&
      WRITE_VERBS.has(command.verb) &&
      state &&
      state.dryRun !== true,
  );
}

function metaFor(command, startedAt, now, state = null) {
  const meta = { durationMs: Math.max(0, now() - startedAt) };
  if (!command) return meta;

  meta.command = command.kind;
  if (command.system) meta.system = command.system;
  if (command.resource) meta.resource = command.resource;
  if (command.verb) meta.verb = command.verb;
  if (command.action) meta.action = command.action;
  if (state && state.backup) meta.backup = state.backup;
  if (state && state.auditError) meta.auditError = state.auditError;
  return meta;
}

function completeEvent({ command, state, env, now, startedAt, result, summary }) {
  return {
    actor: resolveActor(env),
    authMode: state.authMode,
    session: nonEmpty(env.CORPCTL_SESSION),
    system: state.systemId ?? (command && command.system) ?? null,
    resource: command && command.kind === 'resource' ? command.resource : null,
    action: actionFor(command),
    verb: verbFor(command),
    mode: command ? command.kind : 'cli',
    risk: state.risk,
    result,
    summary,
    durationMs: Math.max(0, now() - startedAt),
    dryRun: state.dryRun,
    idempotencyKey: state.idempotencyKey,
    endpoint: state.endpoint,
    appVersion: VERSION,
  };
}

/**
 * Run one CLI invocation.
 *
 * Dependencies are injectable so callers can drive the CLI in-process without
 * touching real streams or the network. Returns the process exit code.
 */
export async function runCli(
  argv,
  {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = fetch,
    now = Date.now,
    stdin = process.stdin,
    sleep = DEFAULT_SLEEP,
    openUrl = openInBrowser,
  } = {},
) {
  const startedAt = now();
  const paths = buildPaths(env);
  const audit = createAuditLogger({ file: paths.auditPath, env, appVersion: VERSION, now });
  const state = {
    systemId: null,
    risk: null,
    endpoint: null,
    authMode: null,
    idempotencyKey: null,
    dryRun: false,
    backup: null,
    auditError: null,
  };
  let command = null;

  try {
    command = parseArgv(argv);
    const timeoutOverrideMs =
      Array.isArray(argv) &&
      argv.some(
        (token) =>
          typeof token === 'string' &&
          (token === '--timeout' || token.startsWith('--timeout=')),
      )
        ? command.options.timeoutMs
        : null;

    if (command.kind === 'help') {
      stdout.write(HELP_TEXT);
      return EXIT_CODES.OK;
    }
    if (command.kind === 'version') {
      stdout.write(`${VERSION}\n`);
      return EXIT_CODES.OK;
    }

    let result;
    if (command.kind === 'global-health') {
      result = { data: checkHealth({ paths, audit }) };
    } else if (command.kind === 'init') {
      result = { data: initRegistry(paths, command.options, now) };
      state.backup = result.data.backup;
    } else if (command.kind === 'auth') {
      state.systemId = command.system;
      result = {
        data: await runAuth(command, {
          env,
          paths,
          stdin,
          stderr,
          fetchImpl,
          now,
          sleep,
          openUrl,
          state,
          timeoutOverrideMs,
        }),
      };
    } else if (command.kind === 'system') {
      result = await runSystem(command, {
        env,
        paths,
        fetchImpl,
        now,
        state,
        timeoutOverrideMs,
      });
    } else if (command.kind === 'resource') {
      result = await runResource(command, {
        env,
        paths,
        fetchImpl,
        now,
        audit,
        state,
        timeoutOverrideMs,
      });
    } else {
      throw new CorpctlError('USAGE', 'Unknown command', { exitCode: EXIT_CODES.USAGE });
    }

    const auditResult = audit.log(
      completeEvent({
        command,
        state,
        env,
        now,
        startedAt,
        result: 'success',
        summary: `${actionFor(command)} ok`,
      }),
    );
    if (!auditResult || auditResult.ok !== true) {
      state.auditError = (auditResult && auditResult.error) || 'Audit log write failed';
    }

    stdout.write(
      `${JSON.stringify(okEnvelope(result.data, metaFor(command, startedAt, now, state)))}\n`,
    );

    if (state.auditError && isConfirmedWrite(command, state)) {
      // The upstream write succeeded, so the envelope stays a success, but a
      // missing audit trail is a compliance failure for writes.
      stderr.write('corpctl: warning: audit log could not be written\n');
      return EXIT_CODES.INTERNAL;
    }
    return EXIT_CODES.OK;
  } catch (caught) {
    const error =
      caught instanceof CorpctlError
        ? caught
        : new CorpctlError('INTERNAL', 'Internal error', { exitCode: EXIT_CODES.INTERNAL });
    const exitCode = Number.isInteger(error.exitCode) ? error.exitCode : EXIT_CODES.INTERNAL;

    const auditResult = audit.log(
      completeEvent({
        command,
        state,
        env,
        now,
        startedAt,
        result: 'failure',
        summary: `error:${error.code}`,
      }),
    );
    if (!auditResult || auditResult.ok !== true) {
      state.auditError = (auditResult && auditResult.error) || 'Audit log write failed';
    }

    stdout.write(
      `${JSON.stringify(errorEnvelope(error, metaFor(command, startedAt, now, state)))}\n`,
    );
    stderr.write(`corpctl: command failed (${error.code})\n`);
    return exitCode;
  }
}
