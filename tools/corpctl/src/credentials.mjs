import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, win32 as winPath } from 'node:path';

import { CorpctlError, EXIT_CODES } from './errors.mjs';
import { parseStoredCredential } from './auth-providers.mjs';

/**
 * Credential resolution for corpctl.
 *
 * Tokens come from the current user's OS credential store (Windows DPAPI,
 * macOS Keychain, Linux Secret Service), a controlled environment variable or
 * a credential-proxy `exec` command. Plaintext file credentials are not
 * supported. Tokens must never appear in argv, logs, audit events or error
 * messages produced by this module.
 */

// `execFileSync` prints a child's stderr to the parent by default. Credential
// helpers may log diagnostics (or secrets in debug builds), so stderr stays
// captured and never reaches our terminal.
const RUN_DEFAULTS = Object.freeze({
  shell: false,
  timeout: 10000,
  encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'pipe'],
});
const SAFE_SYSTEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const AUTH_SCHEMES = new Set(['bearer', 'basic', 'private-token', 'cookie']);
const MACOS_ALLOW_ARGV_ENV = 'CORPCTL_MACOS_ALLOW_ARGV';
// `security` exits 44 (errSecItemNotFound) only when the item is genuinely
// absent; every other non-zero exit means the Keychain could not be queried.
const MACOS_ITEM_NOT_FOUND = 44;
// `secret-tool lookup` exits 1 with no output when the item is absent.
const LINUX_ITEM_NOT_FOUND = 1;

const POWERSHELL_BASE_ARGS = ['-NoProfile', '-NonInteractive', '-Command'];
const POWERSHELL_ENCRYPT = [
  '$plain = [Console]::In.ReadToEnd().TrimEnd("`r", "`n")',
  '$secure = ConvertTo-SecureString -String $plain -AsPlainText -Force',
  'ConvertFrom-SecureString $secure',
].join('; ');
const POWERSHELL_DECRYPT = [
  '$enc = [Console]::In.ReadToEnd().TrimEnd("`r", "`n")',
  '$secure = ConvertTo-SecureString -String $enc',
  '$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)',
  '[Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)',
].join('; ');

function usageError(message) {
  return new CorpctlError('USAGE', message, { exitCode: EXIT_CODES.USAGE });
}

function missingCredential(message) {
  return new CorpctlError('AUTH_MISSING', message, { exitCode: EXIT_CODES.AUTH });
}

function failedCredential(message) {
  return new CorpctlError('AUTH_FAILED', message, { exitCode: EXIT_CODES.AUTH });
}

/**
 * Read the exit status a synchronous child-process failure carries. Node's
 * `execFileSync` sets `.status`; the tests (and some wrappers) may use
 * `.exitCode` instead.
 */
function commandStatus(error) {
  if (!error || typeof error !== 'object') return null;
  if (Number.isInteger(error.status)) return error.status;
  if (Number.isInteger(error.exitCode)) return error.exitCode;
  return null;
}

/** Normalized (trimmed) text captured on a failed child process. */
function commandOutput(error, field) {
  const value = error && typeof error === 'object' ? error[field] : undefined;
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function assertSafeSystemId(systemId) {
  if (typeof systemId !== 'string' || !SAFE_SYSTEM_ID.test(systemId)) {
    throw usageError('Invalid system id for credential store');
  }
}

function envTokenName(systemId) {
  return `CORPCTL_${systemId.toUpperCase().replace(/-/g, '_')}_TOKEN`;
}

function readEnvToken(env, name) {
  const raw = env ? env[name] : undefined;
  if (typeof raw !== 'string') return null;
  const token = raw.trim();
  return token === '' ? null : token;
}

/**
 * Validate an authentication scheme against the supported whitelist. The
 * comparison is case-insensitive so both `PRIVATE-TOKEN` and `private-token`
 * select the same header. Unknown values are rejected instead of silently
 * falling back to an anonymous request.
 */
function normalizeScheme(scheme) {
  const normalized = String(scheme ?? 'Bearer').trim().toLowerCase();
  if (!AUTH_SCHEMES.has(normalized)) {
    throw new CorpctlError('AUTH_SCHEME_INVALID', 'Unsupported authentication scheme', {
      exitCode: EXIT_CODES.USAGE,
    });
  }
  return normalized;
}

/**
 * Build the authentication header for a supported scheme. Unknown schemes are
 * rejected instead of silently falling back to an anonymous request.
 */
export function pickHeader(scheme, token) {
  const normalized = normalizeScheme(scheme);
  if (normalized === 'bearer') {
    return { headerName: 'Authorization', headerValue: `Bearer ${token}` };
  }
  if (normalized === 'private-token') {
    return { headerName: 'PRIVATE-TOKEN', headerValue: token };
  }
  // Cookie authentication sends the stored value verbatim as the Cookie
  // header, so `corpctl auth set` receives the full `name=value; name2=value2`
  // string obtained from the browser session.
  if (normalized === 'cookie') {
    return { headerName: 'Cookie', headerValue: token };
  }
  return { headerName: 'Authorization', headerValue: `Basic ${token}` };
}

function defaultAppDir(platform, home) {
  if (platform === 'win32') {
    const roaming = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    return join(roaming, 'CorpCtl');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'CorpCtl');
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(home, '.config');
  return join(configHome, 'corpctl');
}

function defaultBackend(platform) {
  if (platform === 'win32') return 'dpapi';
  if (platform === 'darwin') return 'keychain';
  return 'secret-service';
}

function accountName() {
  return process.env.USER || process.env.LOGNAME || process.env.USERNAME || 'corpctl';
}

function invoke(run, command, args, extra = {}) {
  return run(command, args, { ...RUN_DEFAULTS, ...extra });
}

/**
 * Build a clean environment for Windows PowerShell 5.1.
 *
 * The parent process may have a PSModulePath inherited from PowerShell 7.
 * Passing that through makes Windows PowerShell 5.1 fail to auto-load
 * Microsoft.PowerShell.Security, so the DPAPI cmdlets become unavailable.
 * Pin PSModulePath to the Windows PowerShell 5.1 module directory while
 * keeping every other environment variable (including SystemRoot) intact.
 */
function windowsPowerShellEnv() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) {
    if (key.toLowerCase() === 'psmodulepath') delete clean[key];
  }
  clean.PSModulePath = winPath.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'Modules',
  );
  return clean;
}

/**
 * Write the encrypted blob with a same-directory temporary file plus an atomic
 * rename. The temporary file is created with owner-only permissions.
 */
function atomicWrite(file, contents) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Best-effort cleanup; the original error is more useful.
    }
    throw error;
  }
}

/**
 * Create a store backed by the platform credential facility.
 *
 * `run` is injectable so tests never touch the real OS credential store.
 * `appDir` only affects the Windows DPAPI file layout.
 */
export function createCredentialStore({
  platform = process.platform,
  run = execFileSync,
  home = homedir(),
  appDir,
} = {}) {
  const backend = defaultBackend(platform);
  const credentialsDir = join(appDir ?? defaultAppDir(platform, home), 'credentials');
  const fileFor = (systemId) => join(credentialsDir, `${systemId}.dpapi`);

  function set(systemId, token) {
    assertSafeSystemId(systemId);
    if (typeof token !== 'string' || token.trim() === '') {
      throw usageError('Token must be a non-empty string');
    }

    if (platform === 'win32') {
      let encrypted;
      try {
        encrypted = String(
          invoke(run, 'powershell', [...POWERSHELL_BASE_ARGS, POWERSHELL_ENCRYPT], {
            input: token,
            env: windowsPowerShellEnv(),
          }),
        ).trim();
      } catch {
        throw failedCredential('Failed to store credential');
      }
      if (encrypted === '') throw failedCredential('Failed to store credential');
      try {
        atomicWrite(fileFor(systemId), encrypted);
      } catch {
        throw failedCredential('Failed to store credential');
      }
      return;
    }

    try {
      if (platform === 'darwin') {
        const baseArgs = [
          'add-generic-password',
          '-U',
          '-s',
          `corpctl:${systemId}`,
          '-a',
          accountName(),
        ];
        if (process.env[MACOS_ALLOW_ARGV_ENV] === '1') {
          // Explicit opt-in: the user accepts the token being visible in the
          // process list because their Keychain only supports `-w <token>`.
          invoke(run, 'security', [...baseArgs, '-w', token]);
        } else {
          try {
            // `security` reads the password from stdin when `-w` has no value, so
            // the token never enters argv. This is the default, fail-closed path.
            invoke(run, 'security', [...baseArgs, '-w'], { input: token });
          } catch {
            throw new CorpctlError(
              'AUTH_UNSUPPORTED',
              'macOS Keychain rejected the credential on stdin; use auth.type "env" or "exec", or set CORPCTL_MACOS_ALLOW_ARGV=1 to explicitly allow the token in argv',
              { exitCode: EXIT_CODES.USAGE },
            );
          }
        }
      } else {
        invoke(
          run,
          'secret-tool',
          ['store', '--label', `corpctl:${systemId}`, 'service', 'corpctl', 'system', systemId],
          { input: token },
        );
      }
    } catch (error) {
      if (error instanceof CorpctlError) throw error;
      throw failedCredential('Failed to store credential');
    }
  }

  /**
   * Read and decrypt the Windows DPAPI blob.
   *
   * A missing file is not an error: it means no credential was stored and
   * callers may fall back to another source. A file that exists but cannot be
   * read or decrypted is a failure, so it must not be reported as absent.
   */
  function readWindowsBlob(systemId) {
    let encrypted;
    try {
      encrypted = readFileSync(fileFor(systemId), 'utf8').trim();
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw failedCredential('Stored credential could not be read');
    }
    return encrypted === '' ? null : encrypted;
  }

  function decryptWindowsBlob(encrypted) {
    let plain;
    try {
      plain = String(
        invoke(run, 'powershell', [...POWERSHELL_BASE_ARGS, POWERSHELL_DECRYPT], {
          input: encrypted,
          env: windowsPowerShellEnv(),
        }),
      ).trim();
    } catch {
      throw failedCredential('Stored credential could not be decrypted');
    }
    if (plain === '') throw failedCredential('Stored credential could not be decrypted');
    return plain;
  }

  function get(systemId) {
    assertSafeSystemId(systemId);
    if (platform === 'win32') {
      const encrypted = readWindowsBlob(systemId);
      if (encrypted === null) return null;
      return decryptWindowsBlob(encrypted);
    }

    if (platform === 'darwin') {
      try {
        const output = String(
          invoke(run, 'security', ['find-generic-password', '-s', `corpctl:${systemId}`, '-w']),
        ).trim();
        return output === '' ? null : output;
      } catch (error) {
        // errSecItemNotFound is the only "no credential stored" outcome. A
        // locked Keychain (or any other failure) must not look absent, or
        // `auto` would silently fall back to the environment variable.
        if (commandStatus(error) === MACOS_ITEM_NOT_FOUND) return null;
        throw failedCredential('Stored credential could not be read');
      }
    }

    try {
      const output = String(
        invoke(run, 'secret-tool', ['lookup', 'service', 'corpctl', 'system', systemId]),
      ).trim();
      return output === '' ? null : output;
    } catch (error) {
      // exit 1 with no stdout/stderr is the Secret Service "not found"
      // result. Anything else (service unavailable, stderr diagnostics,
      // unexpected output) is a real failure and fails closed.
      const absent =
        commandStatus(error) === LINUX_ITEM_NOT_FOUND &&
        commandOutput(error, 'stdout') === '' &&
        commandOutput(error, 'stderr') === '';
      if (absent) return null;
      throw failedCredential('Stored credential could not be read');
    }
  }

  function remove(systemId) {
    assertSafeSystemId(systemId);
    if (platform === 'win32') {
      try {
        rmSync(fileFor(systemId), { force: true });
      } catch {
        // Removing an absent credential is a no-op.
      }
      return;
    }
    try {
      if (platform === 'darwin') {
        invoke(run, 'security', ['delete-generic-password', '-s', `corpctl:${systemId}`]);
      } else {
        invoke(run, 'secret-tool', ['clear', 'service', 'corpctl', 'system', systemId]);
      }
    } catch {
      // Removing an absent credential is a no-op.
    }
  }

  function status(systemId) {
    assertSafeSystemId(systemId);
    if (platform === 'win32') {
      let present = false;
      try {
        present = statSync(fileFor(systemId)).size > 0;
      } catch {
        present = false;
      }
      if (!present) return { present: false, readable: false, backend };
      let readable = false;
      try {
        const encrypted = readWindowsBlob(systemId);
        readable = encrypted !== null && decryptWindowsBlob(encrypted) !== null;
      } catch {
        readable = false;
      }
      return { present: true, readable, backend };
    }
    const token = get(systemId);
    return { present: token !== null, readable: token !== null, backend };
  }

  return { set, get, delete: remove, status, backend };
}

function authFor(system) {
  return system && typeof system.auth === 'object' && system.auth !== null ? system.auth : {};
}

/**
 * Report credential availability without resolving a token.
 *
 * `source` follows the same precedence as `resolveCredential` (OS store first,
 * then environment). An `exec` credential is only reported as configured; the
 * command is never executed and no token is returned. A locked or unavailable
 * OS store propagates AUTH_FAILED instead of being masked as an env fallback.
 */
export function describeCredential(system, { env = process.env, store, backend } = {}) {
  if (!system || typeof system !== 'object' || typeof system.id !== 'string' || system.id === '') {
    throw usageError('System definition with an id is required');
  }

  const auth = authFor(system);
  const type = auth.type ?? 'auto';
  const backendName =
    backend ?? (store && typeof store.backend === 'string' ? store.backend : defaultBackend(process.platform));

  // `login` and `oidc` credentials are written by `corpctl auth login` into the
  // OS store. Reporting them reads the store only: no command is executed and
  // no network request is made. The token itself never leaves this module.
  if (type === 'login' || type === 'oidc') {
    const status =
      store && typeof store.status === 'function' ? store.status(system.id) : null;

    let raw = null;
    try {
      raw = safeStoreGet(store, system.id);
    } catch (error) {
      // `status` already told us the credential exists. A read failure here
      // (for example a corrupt DPAPI blob) is reported as unreadable instead
      // of being masked as absent. Without a status probe the failure stands.
      if (status === null) throw error;
    }

    const storedOidc = parseStoredCredential(raw);
    // A stored credential whose shape belongs to the other login-backed type
    // (OIDC JSON vs. a bare login token) is reported instead of being used.
    const kindMismatch =
      raw !== null && (type === 'login' ? storedOidc !== null : storedOidc === null);
    const stored = type === 'oidc' ? storedOidc : null;
    const token = kindMismatch ? null : type === 'login' ? raw : stored && stored.accessToken;
    const readable = typeof token === 'string' && token !== '';

    const report = {
      present: Boolean(status && status.present) || raw !== null,
      readable,
      backend: backendName,
      source: readable ? 'keychain' : null,
      env: false,
      exec: false,
      login: type === 'login',
    };
    if (kindMismatch) {
      report.kindMismatch = true;
    }
    if (type === 'oidc') {
      report.expiresAt = stored && stored.expiresAt !== undefined ? stored.expiresAt : null;
    }
    return report;
  }

  const envToken = readEnvToken(env, auth.env ?? envTokenName(system.id));
  const envConfigured = envToken !== null;
  const execConfigured = typeof auth.command === 'string' && auth.command.trim() !== '';

  let keychain = null;
  if (type === 'auto' || type === 'keychain') {
    keychain =
      store && typeof store.status === 'function'
        ? store.status(system.id)
        : { present: false, readable: false };
  }

  let source = null;
  if (type === 'env') {
    source = envConfigured ? 'env' : null;
  } else if (type === 'exec') {
    source = execConfigured ? 'exec' : null;
  } else if (keychain && keychain.present) {
    // A stored-but-unreadable credential is not replaced by the environment:
    // that is the same fail-closed behavior `auto` resolution uses.
    source = keychain.readable ? 'keychain' : null;
  } else if (type === 'auto' && envConfigured) {
    source = 'env';
  }

  let readable = false;
  if (source === 'keychain') readable = keychain.readable === true;
  else if (source === 'env') readable = true;
  else if (source === 'exec') readable = true;

  return {
    present: source !== null || Boolean(keychain && keychain.present),
    readable,
    backend: backendName,
    source,
    env: envConfigured,
    exec: type === 'exec' && execConfigured,
  };
}

function safeStoreGet(store, systemId) {
  if (!store || typeof store.get !== 'function') return null;
  try {
    const token = store.get(systemId);
    return typeof token === 'string' && token.trim() !== '' ? token.trim() : null;
  } catch (error) {
    // A corrupt credential store must not look like an absent credential, or
    // `auto` would silently fall back to env while `status` still says present.
    if (error instanceof CorpctlError && error.code === 'AUTH_FAILED') throw error;
    return null;
  }
}

function readExecToken(auth, run) {
  if (typeof auth.command !== 'string' || auth.command.trim() === '') {
    throw missingCredential('Exec credential command is not configured');
  }
  const args = Array.isArray(auth.args) ? auth.args.map(String) : [];
  let output;
  try {
    output = run(auth.command, args, { ...RUN_DEFAULTS });
  } catch {
    // Never echo the proxy's stderr: it may contain the token.
    throw failedCredential('Credential command failed');
  }
  const token = String(output ?? '').trim();
  if (token === '') throw missingCredential('Credential command returned no token');
  return token;
}

/**
 * Resolve the credential for a registry system.
 *
 * Explicit `auth.type` values fail closed with AUTH_MISSING/AUTH_FAILED; there
 * is no anonymous fallback. `auto` checks the OS credential store first and
 * only then CORPCTL_<ID>_TOKEN.
 */
export function resolveCredential(
  system,
  { env = process.env, run = execFileSync, platform = process.platform, home = homedir(), store } = {},
) {
  if (!system || typeof system !== 'object' || typeof system.id !== 'string' || system.id === '') {
    throw usageError('System definition with an id is required');
  }
  const auth = system.auth && typeof system.auth === 'object' ? system.auth : { type: 'auto' };
  const type = auth.type ?? 'auto';
  const scheme = auth.scheme ?? auth.header ?? 'Bearer';
  const credentialStore = store ?? createCredentialStore({ platform, run, home });

  let token;
  let mode;

  switch (type) {
    case 'auto': {
      token = safeStoreGet(credentialStore, system.id);
      if (token !== null) {
        mode = 'keychain';
        break;
      }
      token = readEnvToken(env, auth.env ?? envTokenName(system.id));
      if (token === null) {
        throw missingCredential(`No credential found for system "${system.id}"`);
      }
      mode = 'env';
      break;
    }
    case 'keychain': {
      token = safeStoreGet(credentialStore, system.id);
      if (token === null) {
        throw missingCredential(`No credential found for system "${system.id}"`);
      }
      mode = 'keychain';
      break;
    }
    case 'env': {
      token = readEnvToken(env, auth.env ?? envTokenName(system.id));
      if (token === null) {
        throw missingCredential(`No credential found for system "${system.id}"`);
      }
      mode = 'env';
      break;
    }
    case 'exec': {
      token = readExecToken(auth, run);
      mode = 'exec';
      break;
    }
    case 'login': {
      // A login credential is a bare value written by `corpctl auth login`.
      // Resolution only reads the OS store; the login command is run by the
      // CLI at login time, never here.
      token = safeStoreGet(credentialStore, system.id);
      if (token === null) {
        throw missingCredential(
          `No stored login credential for system "${system.id}"; run corpctl auth login ${system.id}`,
        );
      }
      // An OIDC blob left behind after switching auth.type would otherwise be
      // sent verbatim as a Bearer token.
      if (parseStoredCredential(token) !== null) {
        throw failedCredential(
          `Stored credential for system "${system.id}" is an OIDC credential but auth.type is "login"; run corpctl auth login ${system.id} to replace it`,
        );
      }
      mode = 'keychain';
      break;
    }
    case 'oidc': {
      // OIDC credentials are JSON blobs whose access token is the credential.
      // An expired blob still resolves: the CLI decides when to refresh.
      const raw = safeStoreGet(credentialStore, system.id);
      const stored = parseStoredCredential(raw);
      if (stored === null) {
        throw missingCredential(
          raw === null
            ? `No stored OIDC credential for system "${system.id}"; run corpctl auth login ${system.id}`
            : `Stored credential for system "${system.id}" is not an OIDC credential; run corpctl auth login ${system.id}`,
        );
      }
      token = stored.accessToken;
      mode = 'keychain';
      break;
    }
    case 'file':
      throw new CorpctlError('AUTH_UNSUPPORTED', 'File credentials are not supported', {
        exitCode: EXIT_CODES.USAGE,
      });
    default:
      throw new CorpctlError('AUTH_UNSUPPORTED', 'Unsupported authentication type', {
        exitCode: EXIT_CODES.USAGE,
      });
  }

  const header = pickHeader(scheme, token);
  return { token, mode, headerName: header.headerName, headerValue: header.headerValue };
}
