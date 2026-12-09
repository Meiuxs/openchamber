import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 as winPath } from 'node:path';
import test from 'node:test';

import { createCredentialStore, describeCredential, pickHeader, resolveCredential } from '../src/credentials.mjs';
import { serializeStoredCredential } from '../src/auth-providers.mjs';
import { CorpctlError, EXIT_CODES } from '../src/errors.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'corpctl-cred-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Build the error `execFileSync` throws for a non-zero child exit. */
function toolError(status, { stdout = '', stderr = '', message = 'command failed' } = {}) {
  const error = new Error(message);
  error.status = status;
  error.stdout = stdout;
  error.stderr = stderr;
  return error;
}

test('auto prefers the OS store, then the environment, and fails closed', () => {
  const store = { get: () => 'from-keychain' };
  const fromStore = resolveCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    { env: { CORPCTL_CMDB_TOKEN: 'env' }, store },
  );
  assert.equal(fromStore.mode, 'keychain');
  assert.equal(fromStore.token, 'from-keychain');

  const fromEnv = resolveCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    { env: { CORPCTL_CMDB_TOKEN: 'env' }, store: { get: () => null } },
  );
  assert.equal(fromEnv.mode, 'env');
  assert.equal(fromEnv.token, 'env');

  assert.throws(
    () => resolveCredential({ id: 'cmdb', auth: { type: 'auto' } }, { env: {}, store: { get: () => null } }),
    (error) => error.code === 'AUTH_MISSING' && error.exitCode === 3,
  );
  assert.throws(
    () => resolveCredential({ id: 'cmdb', auth: { type: 'env', env: 'MISSING' } }, { env: {} }),
    (error) => error.code === 'AUTH_MISSING' && error.exitCode === 3,
  );
  assert.throws(
    () => resolveCredential({ id: 'cmdb', auth: { type: 'keychain' } }, { store: { get: () => null } }),
    (error) => error.code === 'AUTH_MISSING' && error.exitCode === 3,
  );
});

test('schemes produce the right header', () => {
  assert.deepEqual(pickHeader('Bearer', 't'), { headerName: 'Authorization', headerValue: 'Bearer t' });
  assert.deepEqual(pickHeader('PRIVATE-TOKEN', 't'), { headerName: 'PRIVATE-TOKEN', headerValue: 't' });
  assert.equal(pickHeader('Basic', 'dTpw').headerValue, 'Basic dTpw');
  assert.deepEqual(pickHeader('basic', 'dTpw'), { headerName: 'Authorization', headerValue: 'Basic dTpw' });
  assert.deepEqual(pickHeader('Cookie', 'SESSION=abc; csrftoken=xyz'), {
    headerName: 'Cookie',
    headerValue: 'SESSION=abc; csrftoken=xyz',
  });

  const credential = resolveCredential(
    { id: 'cmdb', auth: { type: 'env', scheme: 'PRIVATE-TOKEN' } },
    { env: { CORPCTL_CMDB_TOKEN: 't' } },
  );
  assert.equal(credential.headerName, 'PRIVATE-TOKEN');
  assert.equal(credential.headerValue, 't');
});

test('auth.header selects the authentication scheme', () => {
  const privateToken = resolveCredential(
    { id: 'gitlab', auth: { type: 'env', header: 'PRIVATE-TOKEN' } },
    { env: { CORPCTL_GITLAB_TOKEN: 't' } },
  );
  assert.equal(privateToken.headerName, 'PRIVATE-TOKEN');
  assert.equal(privateToken.headerValue, 't');

  const basic = resolveCredential(
    { id: 'cmdb', auth: { type: 'env', header: 'Basic' } },
    { env: { CORPCTL_CMDB_TOKEN: 'dTpw' } },
  );
  assert.equal(basic.headerName, 'Authorization');
  assert.equal(basic.headerValue, 'Basic dTpw');

  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'env', header: 'Digest' } },
        { env: { CORPCTL_CMDB_TOKEN: 't' } },
      ),
    (error) => error.code === 'AUTH_SCHEME_INVALID' && error.exitCode === 2,
  );
});

test('exec credential trims stdout and maps failures without leaking tokens', () => {
  const calls = [];
  const credential = resolveCredential(
    { id: 'cmdb', auth: { type: 'exec', command: 'get-token', args: ['--system', 'cmdb'], scheme: 'PRIVATE-TOKEN' } },
    {
      run: (command, args, options) => {
        calls.push({ command, args, options });
        return '  secret\n';
      },
    },
  );
  assert.equal(credential.mode, 'exec');
  assert.equal(credential.token, 'secret');
  assert.equal(credential.headerName, 'PRIVATE-TOKEN');
  assert.equal(credential.headerValue, 'secret');
  assert.deepEqual(calls[0].args, ['--system', 'cmdb']);
  assert.equal(calls[0].options.shell, false);

  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'exec', command: 'x' } },
        {
          run: () => {
            const error = new Error('token is secret');
            error.status = 1;
            throw error;
          },
        },
      ),
    (error) => error.code === 'AUTH_FAILED' && error.exitCode === 3 && !error.message.includes('secret'),
  );
  assert.throws(
    () => resolveCredential({ id: 'cmdb', auth: { type: 'exec', command: 'x' } }, { run: () => '  \n' }),
    (error) => error.code === 'AUTH_MISSING' && error.exitCode === 3,
  );
});

test('windows store uses DPAPI powershell with a sanitized PSModulePath', (t) => {
  const appDir = tempDir(t);
  const pollutedModulePath = 'C:/Program Files/PowerShell/7/Modules';
  const previousModulePath = process.env.PSModulePath;
  const previousSentinel = process.env.CORPCTL_TEST_SENTINEL;
  process.env.PSModulePath = pollutedModulePath;
  process.env.CORPCTL_TEST_SENTINEL = 'keep-me';
  t.after(() => {
    if (previousModulePath === undefined) delete process.env.PSModulePath;
    else process.env.PSModulePath = previousModulePath;
    if (previousSentinel === undefined) delete process.env.CORPCTL_TEST_SENTINEL;
    else process.env.CORPCTL_TEST_SENTINEL = previousSentinel;
  });

  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const expectedModulePath = winPath.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'Modules',
  );

  const calls = [];
  const run = (command, args, options = {}) => {
    calls.push({ command, args, input: options.input, env: options.env });
    if (args.join(' ').includes('ConvertFrom-SecureString')) {
      return `enc:${String(options.input).trim()}`;
    }
    return String(options.input).trim().replace(/^enc:/, '');
  };

  const store = createCredentialStore({ platform: 'win32', appDir, run });
  store.set('cmdb', 'secret');

  assert.match(calls[0].command, /powershell/i);
  assert.ok(!calls[0].args.join(' ').includes('secret'));
  assert.match(calls[0].input, /secret/);
  assert.equal(calls[0].env.PSModulePath, expectedModulePath);
  assert.notEqual(calls[0].env.PSModulePath, pollutedModulePath);
  assert.ok(!calls[0].env.PSModulePath.includes('PowerShell/7'));
  assert.equal(calls[0].env.CORPCTL_TEST_SENTINEL, 'keep-me');

  const file = join(appDir, 'credentials', 'cmdb.dpapi');
  assert.equal(readFileSync(file, 'utf8'), 'enc:secret');
  assert.equal(store.get('cmdb'), 'secret');
  assert.equal(calls[1].env.PSModulePath, expectedModulePath);
  assert.deepEqual(store.status('cmdb'), { present: true, readable: true, backend: 'dpapi' });
  assert.deepEqual(Object.keys(store.status('cmdb')).sort(), ['backend', 'present', 'readable']);

  store.delete('cmdb');
  assert.equal(existsSync(file), false);
  assert.deepEqual(store.status('cmdb'), { present: false, readable: false, backend: 'dpapi' });
});

test('macOS store calls security and Linux store calls secret-tool', () => {
  const macCalls = [];
  let macPresent = false;
  const macStore = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: (command, args, options = {}) => {
      macCalls.push({ command, args, input: options.input });
      if (args.includes('add-generic-password')) macPresent = true;
      if (args.includes('delete-generic-password')) macPresent = false;
      if (args.includes('find-generic-password')) {
        if (!macPresent) throw toolError(44, { stderr: 'item not found' });
        return 'secret\n';
      }
      return '';
    },
  });
  macStore.set('cmdb', 'secret');
  assert.equal(macCalls[0].command, 'security');
  assert.ok(macCalls[0].args.includes('add-generic-password'));
  assert.ok(macCalls[0].args.includes('corpctl:cmdb'));
  assert.equal(macStore.get('cmdb'), 'secret');
  assert.deepEqual(macStore.status('cmdb'), { present: true, readable: true, backend: 'keychain' });
  macStore.delete('cmdb');
  assert.ok(macCalls.some((call) => call.args.includes('delete-generic-password')));
  assert.deepEqual(macStore.status('cmdb'), { present: false, readable: false, backend: 'keychain' });

  const linuxCalls = [];
  let linuxPresent = false;
  const linuxStore = createCredentialStore({
    platform: 'linux',
    home: '/home/u',
    run: (command, args, options = {}) => {
      linuxCalls.push({ command, args, input: options.input });
      if (args[0] === 'store') linuxPresent = true;
      if (args[0] === 'clear') linuxPresent = false;
      if (args[0] === 'lookup') {
        if (!linuxPresent) throw toolError(1);
        return 'secret\n';
      }
      return '';
    },
  });
  linuxStore.set('cmdb', 'secret');
  assert.equal(linuxCalls[0].command, 'secret-tool');
  assert.deepEqual(linuxCalls[0].args.slice(0, 2), ['store', '--label']);
  assert.equal(linuxCalls[0].input, 'secret');
  assert.equal(linuxStore.get('cmdb'), 'secret');
  const lookup = linuxCalls.find((call) => call.args[0] === 'lookup');
  assert.deepEqual(lookup.args, ['lookup', 'service', 'corpctl', 'system', 'cmdb']);
  assert.deepEqual(linuxStore.status('cmdb'), { present: true, readable: true, backend: 'secret-service' });
  linuxStore.delete('cmdb');
  const clear = linuxCalls.find((call) => call.args[0] === 'clear');
  assert.deepEqual(clear.args, ['clear', 'service', 'corpctl', 'system', 'cmdb']);
  assert.deepEqual(linuxStore.status('cmdb'), { present: false, readable: false, backend: 'secret-service' });
});

test('macOS stores the token through stdin instead of argv by default', () => {
  const calls = [];
  const store = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: (command, args, options = {}) => {
      calls.push({ command, args, input: options.input });
      return '';
    },
  });

  store.set('cmdb', 'stdin-only-token');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'security');
  assert.ok(calls[0].args.includes('add-generic-password'));
  assert.ok(calls[0].args.includes('-w'));
  assert.equal(calls[0].args[calls[0].args.length - 1], '-w');
  assert.ok(calls[0].args.every((arg) => !String(arg).includes('stdin-only-token')));
  assert.equal(calls[0].input, 'stdin-only-token');
});

test('macOS stdin failure fails closed without an argv fallback', (t) => {
  const previous = process.env.CORPCTL_MACOS_ALLOW_ARGV;
  delete process.env.CORPCTL_MACOS_ALLOW_ARGV;
  t.after(() => {
    if (previous === undefined) delete process.env.CORPCTL_MACOS_ALLOW_ARGV;
    else process.env.CORPCTL_MACOS_ALLOW_ARGV = previous;
  });

  const calls = [];
  const store = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: (command, args, options = {}) => {
      calls.push({ command, args, input: options.input });
      throw new Error('keychain rejected');
    },
  });

  assert.throws(
    () => store.set('cmdb', 'do-not-leak'),
    (error) =>
      error.code === 'AUTH_UNSUPPORTED' &&
      error.exitCode === 2 &&
      !error.message.includes('do-not-leak') &&
      error.message.includes('auth.type') &&
      error.message.includes('env') &&
      error.message.includes('exec'),
  );
  assert.equal(calls.length, 1);
  assert.ok(!calls.some((call) => call.args.includes('do-not-leak')));
});

test('macOS argv storage requires CORPCTL_MACOS_ALLOW_ARGV=1', (t) => {
  const previous = process.env.CORPCTL_MACOS_ALLOW_ARGV;
  process.env.CORPCTL_MACOS_ALLOW_ARGV = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.CORPCTL_MACOS_ALLOW_ARGV;
    else process.env.CORPCTL_MACOS_ALLOW_ARGV = previous;
  });

  const calls = [];
  const store = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: (command, args, options = {}) => {
      calls.push({ command, args, input: options.input });
      return '';
    },
  });

  store.set('cmdb', 'opt-in-token');

  assert.equal(calls.length, 1);
  const index = calls[0].args.indexOf('-w');
  assert.notEqual(index, -1);
  assert.equal(calls[0].args[index + 1], 'opt-in-token');
  assert.equal(calls[0].input, undefined);
});

test('windows reports unreadable DPAPI blobs instead of treating them as absent', (t) => {
  const appDir = tempDir(t);
  mkdirSync(join(appDir, 'credentials'), { recursive: true });
  const file = join(appDir, 'credentials', 'cmdb.dpapi');
  writeFileSync(file, 'not-a-dpapi-blob');

  const store = createCredentialStore({
    platform: 'win32',
    appDir,
    run: () => {
      throw new Error('decrypt failed');
    },
  });

  assert.deepEqual(store.status('cmdb'), { present: true, readable: false, backend: 'dpapi' });
  assert.throws(() => store.get('cmdb'), (error) => error.code === 'AUTH_FAILED' && error.exitCode === 3);

  const missing = createCredentialStore({ platform: 'win32', appDir, run: () => '' });
  assert.equal(missing.get('absent'), null);
  assert.deepEqual(missing.status('absent'), { present: false, readable: false, backend: 'dpapi' });
});

test('auto surfaces a corrupt Windows credential instead of falling back to env', (t) => {
  const appDir = tempDir(t);
  mkdirSync(join(appDir, 'credentials'), { recursive: true });
  writeFileSync(join(appDir, 'credentials', 'cmdb.dpapi'), 'corrupt');

  const store = createCredentialStore({
    platform: 'win32',
    appDir,
    run: () => {
      throw new Error('decrypt failed');
    },
  });

  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'auto' } },
        { env: { CORPCTL_CMDB_TOKEN: 'env-token' }, store },
      ),
    (error) =>
      error.code === 'AUTH_FAILED' &&
      error.exitCode === 3 &&
      !error.message.includes('env-token'),
  );
});

test('macOS treats only errSecItemNotFound as absent and fails closed otherwise', () => {
  const envToken = 'env-token';

  const absentStore = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: () => {
      throw toolError(44, { stderr: 'The specified item could not be found in the keychain.' });
    },
  });
  assert.equal(absentStore.get('cmdb'), null);
  assert.deepEqual(absentStore.status('cmdb'), {
    present: false,
    readable: false,
    backend: 'keychain',
  });
  const fromEnv = resolveCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    { env: { CORPCTL_CMDB_TOKEN: envToken }, store: absentStore },
  );
  assert.equal(fromEnv.mode, 'env');

  const lockedStore = createCredentialStore({
    platform: 'darwin',
    home: '/Users/u',
    run: () => {
      throw toolError(51, { stderr: 'The user name or passphrase you entered is not correct.' });
    },
  });
  assert.throws(
    () => lockedStore.get('cmdb'),
    (error) =>
      error.code === 'AUTH_FAILED' &&
      error.exitCode === 3 &&
      !error.message.includes(envToken),
  );
  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'auto' } },
        { env: { CORPCTL_CMDB_TOKEN: envToken }, store: lockedStore },
      ),
    (error) => error.code === 'AUTH_FAILED' && error.exitCode === 3,
  );
});

test('Linux treats only an empty exit-1 lookup as absent and fails closed otherwise', () => {
  const envToken = 'env-token';

  const absentStore = createCredentialStore({
    platform: 'linux',
    home: '/home/u',
    run: () => {
      throw toolError(1);
    },
  });
  assert.equal(absentStore.get('cmdb'), null);
  const fromEnv = resolveCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    { env: { CORPCTL_CMDB_TOKEN: envToken }, store: absentStore },
  );
  assert.equal(fromEnv.mode, 'env');

  const unavailableStore = createCredentialStore({
    platform: 'linux',
    home: '/home/u',
    run: () => {
      throw toolError(1, { stderr: 'Failed to connect to the secret service' });
    },
  });
  assert.throws(
    () => unavailableStore.get('cmdb'),
    (error) =>
      error.code === 'AUTH_FAILED' &&
      error.exitCode === 3 &&
      !error.message.includes(envToken),
  );
  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'auto' } },
        { env: { CORPCTL_CMDB_TOKEN: envToken }, store: unavailableStore },
      ),
    (error) => error.code === 'AUTH_FAILED' && error.exitCode === 3,
  );

  const unexpectedStore = createCredentialStore({
    platform: 'linux',
    home: '/home/u',
    run: () => {
      throw toolError(2, { stdout: 'unexpected output' });
    },
  });
  assert.throws(
    () => unexpectedStore.get('cmdb'),
    (error) => error.code === 'AUTH_FAILED' && error.exitCode === 3,
  );
});

test('login resolves the stored bare value without running a command', () => {
  const credential = resolveCredential(
    { id: 'cmdb', auth: { type: 'login' } },
    {
      env: {},
      store: { get: () => 'stored-login-token' },
      run: () => {
        throw new Error('login resolution must not execute a command');
      },
    },
  );

  assert.equal(credential.mode, 'keychain');
  assert.equal(credential.token, 'stored-login-token');
  assert.equal(credential.headerName, 'Authorization');
  assert.equal(credential.headerValue, 'Bearer stored-login-token');

  const cookie = resolveCredential(
    { id: 'cmdb', auth: { type: 'login', scheme: 'Cookie' } },
    { env: {}, store: { get: () => 'SESSION=abc' } },
  );
  assert.equal(cookie.headerName, 'Cookie');
  assert.equal(cookie.headerValue, 'SESSION=abc');
});

test('login reports AUTH_MISSING with the documented message', () => {
  assert.throws(
    () =>
      resolveCredential(
        { id: 'cmdb', auth: { type: 'login' } },
        { env: { CORPCTL_CMDB_TOKEN: 'env-token' }, store: { get: () => null } },
      ),
    (error) =>
      error.code === 'AUTH_MISSING' &&
      error.exitCode === 3 &&
      error.message ===
        'No stored login credential for system "cmdb"; run corpctl auth login cmdb' &&
      !error.message.includes('env-token'),
  );
});

test('oidc resolves the access token from the stored credential, including expired data', () => {
  const stored = serializeStoredCredential({
    accessToken: 'oidc-access-token',
    refreshToken: 'oidc-refresh-token',
    // Long expired: resolution must still yield the token; the CLI decides
    // whether to refresh.
    expiresAt: 1,
  });

  const credential = resolveCredential(
    { id: 'cmdb', auth: { type: 'oidc' } },
    { env: {}, store: { get: () => stored } },
  );
  assert.equal(credential.mode, 'keychain');
  assert.equal(credential.token, 'oidc-access-token');
  assert.equal(credential.headerName, 'Authorization');
  assert.equal(credential.headerValue, 'Bearer oidc-access-token');
});

test('oidc reports AUTH_MISSING when the stored value is absent or not an OIDC credential', () => {
  const badValues = [
    null,
    '',
    'not-json',
    JSON.stringify({ refreshToken: 'only-refresh' }),
    JSON.stringify({ expires_at: 123 }),
    JSON.stringify({ access_token: '' }),
  ];

  for (const raw of badValues) {
    assert.throws(
      () =>
        resolveCredential(
          { id: 'cmdb', auth: { type: 'oidc' } },
          { env: { CORPCTL_CMDB_TOKEN: 'env-token' }, store: { get: () => raw } },
        ),
      (error) =>
        error.code === 'AUTH_MISSING' &&
        error.exitCode === 3 &&
        // An absent value and a value of the wrong shape report differently,
        // but both tell the operator how to rebuild the credential.
        /^No stored OIDC credential for system "cmdb"; run corpctl auth login cmdb$|^Stored credential for system "cmdb" is not an OIDC credential; run corpctl auth login cmdb$/.test(
          error.message,
        ) &&
        !error.message.includes('env-token'),
      `expected AUTH_MISSING for stored value ${JSON.stringify(raw)}`,
    );
  }
});

test('describeCredential reports login and oidc state without exposing tokens', () => {
  const login = describeCredential(
    { id: 'cmdb', auth: { type: 'login', command: 'should-not-run' } },
    {
      env: { CORPCTL_CMDB_TOKEN: 'env-token' },
      backend: 'keychain',
      store: {
        status: () => ({ present: true, readable: true }),
        get: () => 'super-secret-login-token',
      },
    },
  );
  assert.deepEqual(login, {
    present: true,
    readable: true,
    backend: 'keychain',
    source: 'keychain',
    env: false,
    exec: false,
    login: true,
  });
  assert.ok(!JSON.stringify(login).includes('super-secret-login-token'));

  const oidc = describeCredential(
    { id: 'cmdb', auth: { type: 'oidc' } },
    {
      env: {},
      backend: 'keychain',
      store: {
        status: () => ({ present: true, readable: true }),
        get: () =>
          serializeStoredCredential({ accessToken: 'super-secret-oidc-token', expiresAt: 12345 }),
      },
    },
  );
  assert.deepEqual(oidc, {
    present: true,
    readable: true,
    backend: 'keychain',
    source: 'keychain',
    env: false,
    exec: false,
    login: false,
    expiresAt: 12345,
  });
  assert.ok(!JSON.stringify(oidc).includes('super-secret-oidc-token'));

  const oidcWithoutExpiry = describeCredential(
    { id: 'cmdb', auth: { type: 'oidc' } },
    {
      env: {},
      backend: 'dpapi',
      store: {
        status: () => ({ present: true, readable: true }),
        get: () => serializeStoredCredential({ accessToken: 'token-without-expiry' }),
      },
    },
  );
  assert.equal(oidcWithoutExpiry.expiresAt, null);

  const missing = describeCredential(
    { id: 'cmdb', auth: { type: 'oidc' } },
    { env: {}, backend: 'dpapi', store: { get: () => null } },
  );
  assert.deepEqual(missing, {
    present: false,
    readable: false,
    backend: 'dpapi',
    source: null,
    env: false,
    exec: false,
    login: false,
    expiresAt: null,
  });
  assert.ok(!('token' in missing));
});

test('describeCredential reports an unreadable oidc credential without inventing a token', () => {
  const report = describeCredential(
    { id: 'cmdb', auth: { type: 'oidc' } },
    {
      env: {},
      backend: 'keychain',
      store: {
        status: () => ({ present: true, readable: false }),
        get: () => 'corrupt-value',
      },
    },
  );
  assert.deepEqual(report, {
    present: true,
    readable: false,
    backend: 'keychain',
    source: null,
    env: false,
    exec: false,
    login: false,
    // The stored value exists but cannot be interpreted as an OIDC credential.
    kindMismatch: true,
    expiresAt: null,
  });

  // A corrupt store that throws on read is still reported from `status`;
  // describe must not escalate an unreadable credential into a hard failure.
  let thrown = false;
  const throwing = describeCredential(
    { id: 'cmdb', auth: { type: 'login' } },
    {
      env: {},
      backend: 'dpapi',
      store: {
        status: () => ({ present: true, readable: false }),
        get: () => {
          thrown = true;
          throw new CorpctlError('AUTH_FAILED', 'decrypt failed', {
            exitCode: EXIT_CODES.AUTH,
          });
        },
      },
    },
  );
  assert.equal(thrown, true);
  assert.deepEqual(throwing, {
    present: true,
    readable: false,
    backend: 'dpapi',
    source: null,
    env: false,
    exec: false,
    login: true,
  });
});

test('describeCredential reports env/exec without touching the OS store or executing', () => {
  const envToken = 'env-token';

  const envReport = describeCredential(
    { id: 'cmdb', auth: { type: 'env' } },
    {
      env: { CORPCTL_CMDB_TOKEN: envToken },
      store: {
        status: () => {
          throw new Error('an env credential must not touch the OS store');
        },
        backend: 'keychain',
      },
    },
  );
  assert.deepEqual(envReport, {
    present: true,
    readable: true,
    backend: 'keychain',
    source: 'env',
    env: true,
    exec: false,
  });

  const execReport = describeCredential(
    { id: 'cmdb', auth: { type: 'exec', command: 'get-token' } },
    {
      env: {},
      store: {
        status: () => {
          throw new Error('an exec credential must not touch the OS store');
        },
        backend: 'keychain',
      },
    },
  );
  assert.deepEqual(execReport, {
    present: true,
    readable: true,
    backend: 'keychain',
    source: 'exec',
    env: false,
    exec: true,
  });

  const keychainReport = describeCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    {
      env: { CORPCTL_CMDB_TOKEN: envToken },
      store: { status: () => ({ present: true, readable: true }), backend: 'keychain' },
    },
  );
  assert.equal(keychainReport.source, 'keychain');
  assert.equal(keychainReport.present, true);

  const emptyReport = describeCredential(
    { id: 'cmdb', auth: { type: 'auto' } },
    {
      env: {},
      store: { status: () => ({ present: false, readable: false }), backend: 'secret-service' },
    },
  );
  assert.deepEqual(emptyReport, {
    present: false,
    readable: false,
    backend: 'secret-service',
    source: null,
    env: false,
    exec: false,
  });
});
