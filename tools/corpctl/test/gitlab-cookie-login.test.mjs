import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.resolve(TEST_DIR, '../examples/gitlab-cookie-login.mjs');
const BIN = path.resolve(TEST_DIR, '../bin/corpctl.mjs');
const execFileAsync = promisify(execFile);

const PRE_SESSION = 'pre-session';
const SESSION = 'session-logged-in';
const GOOD_PASSWORD = 'correct horse battery staple';

const SIGN_IN_FORM =
  '<form action="/users/sign_in" method="post">' +
  '<input type="hidden" name="authenticity_token" value="__TOKEN__">' +
  '<input name="user[login]"><input name="user[password]" type="password">' +
  '</form>';

function readBody(request) {
  return new Promise((resolve) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
  });
}

/**
 * A deliberately small GitLab stand-in: the sign-in form, CSRF check, optional
 * 2FA step, and `/api/v4/user` guarded by the session cookie.
 */
function expectedTotp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function startGitLab({ requireOtp = false, otpSecret = '', expireFirstApiCall = false, forbidApi = false } = {}) {
  const seen = [];
  let generation = 0;
  let activeSession = null;
  let apiCalls = 0;

  const completeLogin = (response) => {
    generation += 1;
    activeSession = generation === 1 ? SESSION : `${SESSION}-${generation}`;
    response.writeHead(302, {
      location: '/',
      'set-cookie': `_gitlab_session=${activeSession}; Path=/; HttpOnly`,
    });
    response.end();
  };
  const server = createServer(async (request, response) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(request.url, origin);

    if (request.method === 'GET' && url.pathname === '/users/sign_in') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': `_gitlab_session=${PRE_SESSION}; Path=/; HttpOnly`,
      });
      response.end(SIGN_IN_FORM.replace('__TOKEN__', 'token-1'));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/users/sign_in') {
      const form = new URLSearchParams(await readBody(request));
      seen.push({ form, cookie: request.headers.cookie ?? '' });

      if (form.get('user[otp_attempt]') !== null) {
        const expected = otpSecret ? expectedTotp(otpSecret) : '123456';
        if (form.get('user[otp_attempt]') !== expected) {
          response.writeHead(200, { 'content-type': 'text/html' });
          response.end('<p>Invalid two-factor code</p>');
          return;
        }
        completeLogin(response);
        return;
      }

      if (form.get('user[password]') !== GOOD_PASSWORD) {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end('<p>Invalid Login or password.</p>');
        return;
      }

      if (requireOtp) {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(
          '<form action="/users/sign_in" method="post">' +
            '<input type="hidden" name="authenticity_token" value="token-2">' +
            '<input name="user[otp_attempt]"></form>',
        );
        return;
      }

      completeLogin(response);
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/v4/projects') {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: '401 Unauthorized' }));
      return;
    }

    if (request.method === 'POST' && /^\/api\/v4\/projects\/\d+$/.test(url.pathname)) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: '401 Unauthorized' }));
      return;
    }

    if (url.pathname === '/api/v4/user') {
      apiCalls += 1;
      if (forbidApi) {
        response.writeHead(403, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: '403 Forbidden' }));
        return;
      }
      if (expireFirstApiCall && apiCalls === 1) activeSession = null;
      if (activeSession === null || !String(request.headers.cookie ?? '').includes(`_gitlab_session=${activeSession}`)) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: '401 Unauthorized' }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: 7, username: 'svc_corpctl' }));
      return;
    }

    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ message: '404 Not Found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function helperEnv(origin, overrides = {}) {
  return {
    ...process.env,
    GITLAB_BASE_URL: origin,
    GITLAB_USERNAME: 'svc_corpctl',
    GITLAB_PASSWORD: GOOD_PASSWORD,
    GITLAB_PASSWORD_FILE: '',
    GITLAB_OTP: '',
    GITLAB_TOTP_SECRET: '',
    ...overrides,
  };
}

/** Spawn the CLI: its login helper runs synchronously inside that child, so the
 * mock GitLab in this process must stay on a free event loop. */
function runCliChild(argv, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function runHelper(env) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [HELPER], { env, timeout: 20000 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

test('the helper signs in and prints only the session cookie', async () => {
  const gitlab = await startGitLab();
  try {
    const result = await runHelper(helperEnv(gitlab.origin));

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), `_gitlab_session=${SESSION}`);
    assert.ok(!result.stdout.includes(GOOD_PASSWORD));
    assert.ok(!result.stderr.includes(GOOD_PASSWORD));
    assert.equal(gitlab.seen.length, 1);
    assert.equal(gitlab.seen[0].form.get('user[login]'), 'svc_corpctl');
    assert.match(gitlab.seen[0].cookie, new RegExp(`_gitlab_session=${PRE_SESSION}`));
  } finally {
    await gitlab.close();
  }
});

test('a rejected password exits 3 and prints nothing on stdout', async () => {
  const gitlab = await startGitLab();
  try {
    const result = await runHelper(helperEnv(gitlab.origin, { GITLAB_PASSWORD: 'wrong-password' }));

    assert.equal(result.code, 3);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /rejected/i);
    assert.ok(!result.stderr.includes('wrong-password'));
  } finally {
    await gitlab.close();
  }
});

test('a 2FA account needs GITLAB_OTP and succeeds with the current code', async () => {
  const gitlab = await startGitLab({ requireOtp: true });
  try {
    const missing = await runHelper(helperEnv(gitlab.origin));
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /GITLAB_OTP/);

    const accepted = await runHelper(helperEnv(gitlab.origin, { GITLAB_OTP: '123456' }));
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.equal(accepted.stdout.trim(), `_gitlab_session=${SESSION}`);
    assert.equal(gitlab.seen.at(-1).form.get('user[otp_attempt]'), '123456');
  } finally {
    await gitlab.close();
  }
});

test('GITLAB_TOTP_SECRET generates the 2FA code unattended', async () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  const gitlab = await startGitLab({ requireOtp: true, otpSecret: secret });
  try {
    const result = await runHelper(helperEnv(gitlab.origin, { GITLAB_TOTP_SECRET: secret }));

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), `_gitlab_session=${SESSION}`);
    assert.equal(gitlab.seen.at(-1).form.get('user[otp_attempt]'), expectedTotp(secret));
  } finally {
    await gitlab.close();
  }
});

test('missing configuration exits 2 with a message naming the variable', async () => {
  const result = await runHelper({ ...process.env, GITLAB_BASE_URL: '', GITLAB_USERNAME: '', GITLAB_PASSWORD: '' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /GITLAB_BASE_URL/);
});

test('corpctl auth login stores the cookie and later requests send it', async (t) => {
  const gitlab = await startGitLab();
  const root = mkdtempSync(path.join(os.tmpdir(), 'corpctl-gitlab-cookie-'));
  t.after(async () => {
    await gitlab.close();
    rmSync(root, { recursive: true, force: true });
  });

  for (const dir of ['home', 'appdata', 'localappdata', 'config']) mkdirSync(path.join(root, dir), { recursive: true });
  const registryPath = path.join(root, 'registry.json');
  const auditPath = path.join(root, 'audit.jsonl');
  writeFileSync(
    registryPath,
    JSON.stringify({
      version: 1,
      systems: [
        {
          id: 'gitlab-cookie',
          name: 'GitLab',
          mode: 'http',
          baseUrl: `${gitlab.origin}/api/v4`,
          auth: { type: 'login', scheme: 'Cookie', login: { command: process.execPath, args: [HELPER], timeoutMs: 30000 } },
          allowInsecure: true,
          allowLoopback: true,
          healthPath: '/user',
          scopes: ['read:project'],
          resources: {
            project: { path: '/projects', itemPath: '/projects/{id}', idField: 'id', scope: 'read:project', readOnly: true },
          },
        },
      ],
    }),
    'utf8',
  );

  const env = {
    ...process.env,
    HOME: path.join(root, 'home'),
    USERPROFILE: path.join(root, 'home'),
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    CORPCTL_REGISTRY: registryPath,
    CORPCTL_AUDIT_FILE: auditPath,
    CORPCTL_CONFIG_DIR: path.join(root, 'config'),
    GITLAB_BASE_URL: gitlab.origin,
    GITLAB_USERNAME: 'svc_corpctl',
    GITLAB_PASSWORD: GOOD_PASSWORD,
  };
  if (process.platform === 'win32') {
    env.PSModulePath = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules';
  }

  const login = await runCliChild(['auth', 'login', 'gitlab-cookie'], env);
  assert.equal(login.code, 0, login.stderr || login.stdout);
  assert.equal(JSON.parse(login.stdout).data.mode, 'login');

  const health = await runCliChild(['gitlab-cookie', 'health'], env);
  assert.equal(health.code, 0, health.stderr || health.stdout);
  assert.equal(JSON.parse(health.stdout).ok, true);

  const events = readFileSync(auditPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(events.find((event) => event.verb === 'login').authMode, 'login');
  assert.equal(events.find((event) => event.verb === 'health').result, 'success');
});

function gitlabSandbox(t, gitlab, { renewOnUnauthorized = false, writable = false, updateMethod = '' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'corpctl-gitlab-renew-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['home', 'appdata', 'localappdata', 'config']) mkdirSync(path.join(root, dir), { recursive: true });

  const scope = writable ? 'write:project' : 'read:project';
  const login = { command: process.execPath, args: [HELPER], timeoutMs: 30000 };
  if (renewOnUnauthorized) login.renewOnUnauthorized = true;

  const registryPath = path.join(root, 'registry.json');
  writeFileSync(
    registryPath,
    JSON.stringify({
      version: 1,
      systems: [
        {
          id: 'gitlab-cookie',
          name: 'GitLab',
          mode: 'http',
          baseUrl: `${gitlab.origin}/api/v4`,
          auth: { type: 'login', scheme: 'Cookie', login },
          allowInsecure: true,
          allowLoopback: true,
          healthPath: '/user',
          scopes: ['read:project', 'write:project'],
          resources: {
            project: {
              path: '/projects',
              itemPath: '/projects/{id}',
              idField: 'id',
              scope,
              readOnly: !writable,
              ...(updateMethod ? { updateMethod } : {}),
            },
          },
        },
      ],
    }),
    'utf8',
  );

  const env = {
    ...process.env,
    HOME: path.join(root, 'home'),
    USERPROFILE: path.join(root, 'home'),
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    CORPCTL_REGISTRY: registryPath,
    CORPCTL_AUDIT_FILE: path.join(root, 'audit.jsonl'),
    CORPCTL_CONFIG_DIR: path.join(root, 'config'),
    GITLAB_BASE_URL: gitlab.origin,
    GITLAB_USERNAME: 'svc_corpctl',
    GITLAB_PASSWORD: GOOD_PASSWORD,
    GITLAB_OTP: '',
    GITLAB_TOTP_SECRET: '',
  };
  if (process.platform === 'win32') {
    env.PSModulePath = 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules';
  }
  return { root, env };
}

test('renewOnUnauthorized re-runs the login helper after a 401', async (t) => {
  const gitlab = await startGitLab({ expireFirstApiCall: true });
  const { env } = gitlabSandbox(t, gitlab, { renewOnUnauthorized: true });
  t.after(() => gitlab.close());

  const login = await runCliChild(['auth', 'login', 'gitlab-cookie'], env);
  assert.equal(login.code, 0, login.stderr || login.stdout);

  const health = await runCliChild(['gitlab-cookie', 'health'], env);
  assert.equal(health.code, 0, health.stderr || health.stdout);
  assert.equal(JSON.parse(health.stdout).ok, true);
  // One sign-in for auth login, one for the renewal triggered by the 401.
  assert.equal(gitlab.seen.length, 2);
});

test('without the flag a 401 is reported instead of re-running the helper', async (t) => {
  const gitlab = await startGitLab({ expireFirstApiCall: true });
  const { env } = gitlabSandbox(t, gitlab);
  t.after(() => gitlab.close());

  assert.equal((await runCliChild(['auth', 'login', 'gitlab-cookie'], env)).code, 0);

  const health = await runCliChild(['gitlab-cookie', 'health'], env);
  assert.equal(health.code, 3, health.stderr || health.stdout);
  assert.equal(gitlab.seen.length, 1);
});

test('create is never retried after a 401, even with renewal enabled', async (t) => {
  const gitlab = await startGitLab();
  const { env } = gitlabSandbox(t, gitlab, { renewOnUnauthorized: true, writable: true });
  t.after(() => gitlab.close());

  assert.equal((await runCliChild(['auth', 'login', 'gitlab-cookie'], env)).code, 0);

  const created = await runCliChild(
    ['gitlab-cookie', 'project', 'create', '--data', '{"name":"demo"}', '--confirm'],
    env,
  );
  assert.equal(created.code, 3, created.stderr || created.stdout);
  // The helper ran once at login and must not run again for a POST.
  assert.equal(gitlab.seen.length, 1);
});

test('an update that uses POST is not retried after a 401', async (t) => {
  const gitlab = await startGitLab();
  const { env } = gitlabSandbox(t, gitlab, {
    renewOnUnauthorized: true,
    writable: true,
    updateMethod: 'POST',
  });
  t.after(() => gitlab.close());

  assert.equal((await runCliChild(['auth', 'login', 'gitlab-cookie'], env)).code, 0);

  const updated = await runCliChild(
    ['gitlab-cookie', 'project', 'update', '--id', '1', '--data', '{"name":"demo"}', '--confirm'],
    env,
  );
  assert.equal(updated.code, 3, updated.stderr || updated.stdout);
  assert.equal(gitlab.seen.length, 1);
});

test('a 403 is not a renewal signal', async (t) => {
  const gitlab = await startGitLab({ forbidApi: true });
  const { env } = gitlabSandbox(t, gitlab, { renewOnUnauthorized: true });
  t.after(() => gitlab.close());

  assert.equal((await runCliChild(['auth', 'login', 'gitlab-cookie'], env)).code, 0);

  const health = await runCliChild(['gitlab-cookie', 'health'], env);
  assert.equal(health.code, 3, health.stderr || health.stdout);
  assert.equal(gitlab.seen.length, 1);
});

test('a failed renewal exits 3 and leaves the stored credential in place', async (t) => {
  const gitlab = await startGitLab({ expireFirstApiCall: true });
  const { env } = gitlabSandbox(t, gitlab, { renewOnUnauthorized: true });
  t.after(() => gitlab.close());

  assert.equal((await runCliChild(['auth', 'login', 'gitlab-cookie'], env)).code, 0);

  // The stored cookie is now stale, and the helper this time gets a wrong
  // password: the renewal must fail without erasing what is already stored.
  const failed = await runCliChild(
    ['gitlab-cookie', 'health'],
    { ...env, GITLAB_PASSWORD: 'wrong-password' },
  );
  assert.equal(failed.code, 3, failed.stderr || failed.stdout);

  const status = await runCliChild(['auth', 'status', 'gitlab-cookie'], env);
  assert.equal(status.code, 0, status.stderr || status.stdout);
  assert.equal(JSON.parse(status.stdout).data.present, true);

  // With the real password the next call renews normally.
  const health = await runCliChild(['gitlab-cookie', 'health'], env);
  assert.equal(health.code, 0, health.stderr || health.stdout);
});
