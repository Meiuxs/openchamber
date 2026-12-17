import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCli as runCliDirect } from '../src/cli.mjs';
import { VERSION } from '../src/version.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.resolve(TEST_DIR, '../bin/corpctl.mjs');
const FIXTURE = path.resolve(TEST_DIR, 'fixtures/registry.json');
const TOKEN = 'test-token';

function makeSandbox(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'corpctl-cli-'));
  const sandbox = {
    root,
    home: path.join(root, 'home'),
    appData: path.join(root, 'appdata'),
    localAppData: path.join(root, 'localappdata'),
    config: path.join(root, 'config'),
    registryPath: path.join(root, 'registry.json'),
    auditPath: path.join(root, 'audit.jsonl'),
  };
  for (const dir of [sandbox.home, sandbox.appData, sandbox.localAppData, sandbox.config]) {
    mkdirSync(dir, { recursive: true });
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return sandbox;
}

function sandboxEnv(sandbox, extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('CORPCTL_')) env[key] = value;
  }
  Object.assign(env, {
    HOME: sandbox.home,
    USERPROFILE: sandbox.home,
    APPDATA: sandbox.appData,
    LOCALAPPDATA: sandbox.localAppData,
    CORPCTL_REGISTRY: sandbox.registryPath,
    CORPCTL_AUDIT_FILE: sandbox.auditPath,
    CORPCTL_CONFIG_DIR: sandbox.config,
  });
  if (process.platform === 'win32') {
    // A PowerShell 7 module path breaks Windows PowerShell 5.1 DPAPI cmdlets.
    env.PSModulePath = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules';
  }
  Object.assign(env, extra);
  return env;
}

function writeRegistry(sandbox, baseUrl, replacements = {}) {
  let template = readFileSync(FIXTURE, 'utf8').split('__BASE_URL__').join(baseUrl);
  // Replacement values are escaped so Windows paths stay valid JSON strings.
  for (const [key, value] of Object.entries(replacements)) {
    template = template.split(key).join(JSON.stringify(String(value)).slice(1, -1));
  }
  writeFileSync(sandbox.registryPath, template, 'utf8');
}

/** Write a one-system registry for local-only auth status tests. */
function writeLocalRegistry(sandbox, id, auth) {
  const registry = {
    version: 1,
    systems: [
      {
        id,
        name: id,
        mode: 'http',
        baseUrl: 'https://example.test/api',
        auth,
        scopes: ['read:item'],
        resources: { item: { path: '/items', scope: 'read:item' } },
      },
    ],
  };
  writeFileSync(sandbox.registryPath, JSON.stringify(registry), 'utf8');
}

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('error', () => {});
      res.on('error', () => {});
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const request = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        requests.push(request);
        try {
          handler(request, res);
        } catch {
          res.statusCode = 500;
          res.end('handler error');
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        requests,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * OIDC device-flow double: discovery, device authorization and token
 * endpoints, with the API handler at the end of the same server. Tokens in
 * the device/refresh queues are returned in order; `{pending:true}` keeps the
 * device flow polling.
 */
function startOidcServer({
  deviceTokens,
  refreshTokens = [],
  refreshStatus = 200,
  api = null,
  verification = null,
}) {
  let deviceIndex = 0;
  let refreshIndex = 0;

  return startServer((request, res) => {
    const origin = `http://${request.headers.host}`;
    res.setHeader('content-type', 'application/json');

    if (request.method === 'GET' && request.url === '/.well-known/openid-configuration') {
      res.end(
        JSON.stringify({
          device_authorization_endpoint: `${origin}/device`,
          token_endpoint: `${origin}/token`,
        }),
      );
      return;
    }

    if (request.method === 'POST' && request.url === '/device') {
      res.end(
        JSON.stringify({
          device_code: 'DEVICE-CODE',
          user_code: 'ABCD-EFGH',
          verification_uri: verification ?? `${origin}/verify`,
          ...(verification === null
            ? { verification_uri_complete: `${origin}/verify?code=ABCD-EFGH` }
            : {}),
          expires_in: 600,
          interval: 0,
        }),
      );
      return;
    }

    if (request.method === 'POST' && request.url === '/token') {
      const form = new URLSearchParams(request.body);
      if (form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        const next = deviceTokens[Math.min(deviceIndex, deviceTokens.length - 1)];
        deviceIndex += 1;
        if (next && next.pending) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'authorization_pending' }));
          return;
        }
        res.end(JSON.stringify(next));
        return;
      }
      if (form.get('grant_type') === 'refresh_token') {
        if (refreshStatus >= 400) {
          res.statusCode = refreshStatus;
          res.end(JSON.stringify({ error: 'server_error' }));
          return;
        }
        const next = refreshTokens[Math.min(refreshIndex, refreshTokens.length - 1)];
        refreshIndex += 1;
        res.end(JSON.stringify(next));
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
      return;
    }

    if (api) {
      api(request, res);
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
}

function tokenRequests(srv, grantType) {
  return srv.requests.filter((request) => {
    if (request.url !== '/token') return false;
    return new URLSearchParams(request.body).get('grant_type') === grantType;
  });
}

function apiRequests(srv, prefix = '/api/items') {
  return srv.requests.filter((request) => request.url.startsWith(prefix));
}

function runCli(args, { env, input = '' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env,
      cwd: path.resolve(TEST_DIR, '..'),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

function parseEnvelope(result) {
  return JSON.parse(result.stdout.trim());
}

function auditEvents(sandbox) {
  const text = readFileSync(sandbox.auditPath, 'utf8').trim();
  if (text === '') return [];
  return text.split('\n').map((line) => JSON.parse(line));
}

function assertNoToken(value) {
  const rendered = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!rendered.includes(TOKEN), 'the token must never be rendered');
}

test('global health works without a registry and a system read exits 0', async (t) => {
  const sandbox = makeSandbox(t);

  const health = await runCli(['health'], { env: sandboxEnv(sandbox) });
  assert.equal(health.code, 0, health.stderr);
  assertNoToken(health.stdout);
  const healthy = parseEnvelope(health);
  assert.equal(healthy.ok, true);
  assert.equal(healthy.data.cliVersion, VERSION);
  assert.equal(healthy.data.registry.path, sandbox.registryPath);
  assert.equal(healthy.data.registry.ok, false);
  assert.equal(healthy.data.registry.systems, 0);
  assert.ok(Array.isArray(healthy.data.registry.errors));
  assert.equal(healthy.data.audit.path, sandbox.auditPath);
  assert.equal(typeof healthy.data.audit.writable, 'boolean');
  assert.equal(healthy.data.node, process.version);

  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [{ id: 'i1', name: 'One' }] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);

    const described = await runCli(['mock', 'describe'], { env: sandboxEnv(sandbox) });
    assert.equal(described.code, 0, described.stderr);
    const description = parseEnvelope(described);
    assert.equal(description.ok, true);
    assert.equal(description.data.system.id, 'mock');
    assert.deepEqual(
      description.data.resources.map((entry) => entry.name),
      ['item'],
    );

    const read = await runCli(['mock', 'item', 'list', '--limit', '5'], {
      env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }),
    });
    assert.equal(read.code, 0, read.stderr);
    const listing = parseEnvelope(read);
    assert.equal(listing.ok, true);
    assert.equal(listing.data.items.length, 1);
    assert.equal(listing.data.items[0].id, 'i1');
    assert.equal(srv.requests.length, 1);
    assert.equal(srv.requests[0].method, 'GET');
    assert.match(srv.requests[0].url, /^\/api\/items/);
    assert.equal(new URL(srv.requests[0].url, srv.baseUrl).searchParams.get('limit'), '5');
  } finally {
    await srv.close();
  }
});

test('write without --confirm exits 6 and never reaches upstream', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"id":"created-1"}');
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' })],
      { env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }) },
    );

    assert.equal(result.code, 6, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'CONFIRMATION_REQUIRED');
    assertNoToken(result.stdout);
    assertNoToken(result.stderr);
    assert.equal(srv.requests.length, 0, 'an unconfirmed write must not reach upstream');

    const failed = auditEvents(sandbox).find(
      (event) => event.verb === 'create' && event.result === 'failure',
    );
    assert.ok(failed, 'expected a failed create audit event');
    assert.match(failed.idempotencyKey, /^[0-9a-f]{64}$/);
    assert.equal(failed.dryRun, false);
  } finally {
    await srv.close();
  }
});

test('confirmed write exits 0 and the audit log records the idempotency key', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'created-1' }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' }), '--confirm'],
      {
        env: sandboxEnv(sandbox, {
          CORPCTL_MOCK_TOKEN: TOKEN,
          CORPCTL_ACTOR: 'alice',
          CORPCTL_SESSION: 'session-1',
        }),
      },
    );

    assert.equal(result.code, 0, result.stderr);
    assertNoToken(result.stdout);
    const body = parseEnvelope(result);
    assert.equal(body.ok, true);
    assert.equal(body.data.id, 'created-1');
    assert.match(body.data.idempotencyKey, /^[0-9a-f]{64}$/);

    assert.equal(srv.requests.length, 1);
    const [request] = srv.requests;
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/api/items');
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers['idempotency-key'], body.data.idempotencyKey);

    const events = auditEvents(sandbox);
    const written = events.find((event) => event.verb === 'create' && event.result === 'success');
    assert.ok(written, 'expected a successful create audit event');
    assert.equal(written.idempotencyKey, body.data.idempotencyKey);
    assert.equal(written.dryRun, false);
    assert.equal(written.system, 'mock');
    assert.equal(written.resource, 'item');
    assert.equal(written.actor, 'alice');
    assert.equal(written.session, 'session-1');
    assertNoToken(readFileSync(sandbox.auditPath, 'utf8'));
  } finally {
    await srv.close();
  }
});

test('idempotency keys separate targets and ignore body key order', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    if (request.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'created-1' }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN, CORPCTL_ACTOR: 'alice' });

    const first = parseEnvelope(
      await runCli(['mock', 'item', 'delete', '--id', 'a-1', '--confirm'], { env }),
    );
    const second = parseEnvelope(
      await runCli(['mock', 'item', 'delete', '--id', 'a-2', '--confirm'], { env }),
    );
    assert.notEqual(
      first.data.idempotencyKey,
      second.data.idempotencyKey,
      'different targets must not share an idempotency key',
    );

    const ordered = parseEnvelope(
      await runCli(['mock', 'item', 'create', '--data', '{"a":1,"b":2}', '--confirm'], { env }),
    );
    const reordered = parseEnvelope(
      await runCli(['mock', 'item', 'create', '--data', '{"b":2,"a":1}', '--confirm'], { env }),
    );
    assert.equal(
      ordered.data.idempotencyKey,
      reordered.data.idempotencyKey,
      'body key order must not change the idempotency key',
    );
  } finally {
    await srv.close();
  }
});

test('missing credential exits 3 without contacting upstream', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(['mock', 'item', 'list'], { env: sandboxEnv(sandbox) });

    assert.equal(result.code, 3, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'AUTH_MISSING');
    assertNoToken(result.stdout);
    assertNoToken(result.stderr);
    assert.equal(srv.requests.length, 0, 'a missing credential must not reach upstream');

    // System-level health requires a credential; describe does not (covered above).
    const health = await runCli(['mock', 'health'], { env: sandboxEnv(sandbox) });
    assert.equal(health.code, 3, health.stderr);
    assert.equal(parseEnvelope(health).error.code, 'AUTH_MISSING');
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('auth set/status/delete keeps the token on stdin and out of argv and output', async (t) => {
  const sandbox = makeSandbox(t);
  const env = sandboxEnv(sandbox);
  // `auth status` reports the credential for a registry system.
  writeLocalRegistry(sandbox, 'authsys', { type: 'auto' });

  const set = await runCli(['auth', 'set', 'authsys'], { env, input: `${TOKEN}\n` });
  assert.equal(set.code, 0, set.stderr);
  assertNoToken(set.stdout);
  assertNoToken(set.stderr);
  const setBody = parseEnvelope(set);
  assert.equal(setBody.ok, true);
  assert.equal(setBody.data.present, true);
  assert.equal(typeof setBody.data.backend, 'string');

  if (process.platform === 'win32') {
    const credentialFile = path.join(sandbox.config, 'credentials', 'authsys.dpapi');
    assert.ok(existsSync(credentialFile), 'expected a DPAPI credential file');
    assertNoToken(readFileSync(credentialFile, 'utf8'));
  }

  const status = await runCli(['auth', 'status', 'authsys'], { env });
  assert.equal(status.code, 0, status.stderr);
  const statusBody = parseEnvelope(status);
  assert.deepEqual(
    Object.keys(statusBody.data).sort(),
    ['backend', 'env', 'exec', 'present', 'readable', 'source'],
  );
  assert.equal(statusBody.data.present, true);
  assert.equal(statusBody.data.source, 'keychain');
  assertNoToken(status.stdout);

  const deleted = await runCli(['auth', 'delete', 'authsys'], { env });
  assert.equal(deleted.code, 0, deleted.stderr);
  assert.equal(parseEnvelope(deleted).data.present, false);

  const afterDelete = await runCli(['auth', 'status', 'authsys'], { env });
  assert.equal(afterDelete.code, 0, afterDelete.stderr);
  const afterDeleteBody = parseEnvelope(afterDelete);
  assert.equal(afterDeleteBody.data.present, false);
  assert.equal(afterDeleteBody.data.source, null);

  const empty = await runCli(['auth', 'set', 'authsys'], { env, input: '\n' });
  assert.equal(empty.code, 2, empty.stderr);
  assert.equal(parseEnvelope(empty).error.code, 'USAGE');
});

test('auth status reports an environment credential without touching the OS store', async (t) => {
  const sandbox = makeSandbox(t);
  writeLocalRegistry(sandbox, 'environ', { type: 'env' });

  const result = await runCli(['auth', 'status', 'environ'], {
    env: sandboxEnv(sandbox, { CORPCTL_ENVIRON_TOKEN: TOKEN }),
  });
  assert.equal(result.code, 0, result.stderr);
  const body = parseEnvelope(result);
  assert.equal(body.ok, true);
  assert.equal(body.data.present, true);
  assert.equal(body.data.readable, true);
  assert.equal(body.data.source, 'env');
  assert.equal(body.data.env, true);
  assert.equal(body.data.exec, false);
  assert.equal(typeof body.data.backend, 'string');
  assertNoToken(result.stdout);
  assertNoToken(result.stderr);

  const missing = await runCli(['auth', 'status', 'environ'], { env: sandboxEnv(sandbox) });
  assert.equal(missing.code, 0, missing.stderr);
  const missingBody = parseEnvelope(missing);
  assert.equal(missingBody.data.present, false);
  assert.equal(missingBody.data.readable, false);
  assert.equal(missingBody.data.source, null);
  assert.equal(missingBody.data.env, false);
});

test('auth status reports a configured exec credential without running it', async (t) => {
  const sandbox = makeSandbox(t);
  const marker = path.join(sandbox.root, 'exec-ran');
  const script = 'require("fs").writeFileSync(process.env.CORPCTL_EXEC_MARKER, "ran")';
  writeLocalRegistry(sandbox, 'runner', {
    type: 'exec',
    command: process.execPath,
    args: ['-e', script],
  });

  const result = await runCli(['auth', 'status', 'runner'], {
    env: sandboxEnv(sandbox, { CORPCTL_EXEC_MARKER: marker }),
  });
  assert.equal(result.code, 0, result.stderr);
  const body = parseEnvelope(result);
  assert.equal(body.ok, true);
  assert.equal(body.data.present, true);
  assert.equal(body.data.source, 'exec');
  assert.equal(body.data.exec, true);
  assert.equal(body.data.env, false);
  assert.equal(existsSync(marker), false, 'auth status must not execute the credential command');
  assertNoToken(result.stdout);
  assertNoToken(result.stderr);
});

test('auth status reports SYSTEM_NOT_FOUND for an id absent from the registry', async (t) => {
  const sandbox = makeSandbox(t);
  writeLocalRegistry(sandbox, 'environ', { type: 'env' });

  const result = await runCli(['auth', 'status', 'absentid'], {
    env: sandboxEnv(sandbox, { CORPCTL_ABSENTID_TOKEN: TOKEN }),
  });
  assert.equal(result.code, 4, result.stderr);
  assert.equal(parseEnvelope(result).error.code, 'SYSTEM_NOT_FOUND');
  assertNoToken(result.stdout);
  assertNoToken(result.stderr);
});

test('Cookie scheme sends the stored session string as the Cookie header', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [{ id: 'c1' }] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const cookie = 'SESSION=abc123; csrftoken=xyz';
    const result = await runCli(['cookie', 'item', 'list'], {
      env: sandboxEnv(sandbox, { CORPCTL_COOKIE_TOKEN: cookie }),
    });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(parseEnvelope(result).ok, true);
    assert.equal(srv.requests.length, 1);
    assert.equal(srv.requests[0].headers.cookie, cookie);
    assert.equal(srv.requests[0].headers.authorization, undefined);
    assert.ok(!result.stdout.includes(cookie), 'the cookie value must not be echoed');
  } finally {
    await srv.close();
  }
});

test('PRIVATE-TOKEN scheme reaches upstream as its own header', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [{ id: 'p1' }] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(['private', 'item', 'list'], {
      env: sandboxEnv(sandbox, { CORPCTL_PRIVATE_TOKEN: TOKEN }),
    });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(parseEnvelope(result).ok, true);
    assertNoToken(result.stdout);
    assert.equal(srv.requests.length, 1);
    assert.equal(srv.requests[0].headers['private-token'], TOKEN);
    assert.equal(srv.requests[0].headers.authorization, undefined);
  } finally {
    await srv.close();
  }
});

test('unconfirmed write without a credential exits 6 before credential resolution', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"id":"created-1"}');
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' })],
      { env: sandboxEnv(sandbox) },
    );

    assert.equal(result.code, 6, result.stderr);
    assert.equal(parseEnvelope(result).error.code, 'CONFIRMATION_REQUIRED');
    assert.equal(srv.requests.length, 0, 'a precondition failure must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('read-only and scope preconditions beat a missing credential', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"id":"created-1"}');
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);

    const readOnly = await runCli(
      ['private', 'item', 'create', '--data', '{}', '--confirm'],
      { env: sandboxEnv(sandbox) },
    );
    assert.equal(readOnly.code, 3, readOnly.stderr);
    assert.equal(parseEnvelope(readOnly).error.code, 'READ_ONLY');
    assert.equal(srv.requests.length, 0);

    const registry = JSON.parse(
      readFileSync(sandbox.registryPath, 'utf8').replaceAll('__BASE_URL__', srv.baseUrl),
    );
    registry.systems.find((system) => system.id === 'mock').scopes = ['read:item'];
    writeFileSync(sandbox.registryPath, JSON.stringify(registry), 'utf8');

    const forbidden = await runCli(
      ['mock', 'item', 'create', '--data', '{}', '--confirm'],
      { env: sandboxEnv(sandbox) },
    );
    assert.equal(forbidden.code, 3, forbidden.stderr);
    assert.equal(parseEnvelope(forbidden).error.code, 'FORBIDDEN');
    assert.equal(srv.requests.length, 0, 'forbidden writes must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('dry-run previews without a credential and masks the auth header', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' }), '--dry-run'],
      { env: sandboxEnv(sandbox) },
    );

    assert.equal(result.code, 0, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, true);
    assert.equal(body.data.dryRun, true);
    assert.equal(body.data.headers.Authorization, '***');
    assert.match(body.data.idempotencyKey, /^[0-9a-f]{64}$/);
    assertNoToken(result.stdout);
    assertNoToken(result.stderr);
    assert.equal(srv.requests.length, 0, 'a dry run must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('dry-run still enforces read-only and scope without a credential', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['private', 'item', 'create', '--data', '{}', '--dry-run'],
      { env: sandboxEnv(sandbox) },
    );

    assert.equal(result.code, 3, result.stderr);
    assert.equal(parseEnvelope(result).error.code, 'READ_ONLY');
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('dry-run ignores an unwritable audit log and still returns the preview', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    // The audit path is a directory: ensureWritable()/log() would fail.
    mkdirSync(sandbox.auditPath, { recursive: true });
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' }), '--dry-run'],
      { env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }) },
    );

    assert.equal(result.code, 0, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, true);
    assert.equal(body.data.dryRun, true);
    assert.equal(body.data.headers.Authorization, '***');
    assert.equal(typeof body.meta.auditError, 'string');
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('init --force backs up an existing registry before overwriting it', async (t) => {
  const sandbox = makeSandbox(t);
  const custom = JSON.stringify(
    {
      version: 1,
      systems: [
        {
          id: 'custom',
          name: 'Custom System',
          mode: 'http',
          baseUrl: 'https://custom.example.test/api',
          resources: { widget: { path: '/widgets', scope: 'read:widget' } },
          scopes: ['read:widget'],
        },
      ],
    },
    null,
    2,
  );
  writeFileSync(sandbox.registryPath, custom, 'utf8');

  const refused = await runCli(['init'], { env: sandboxEnv(sandbox) });
  assert.equal(refused.code, 2, refused.stderr);
  assert.equal(parseEnvelope(refused).error.code, 'REGISTRY_EXISTS');

  const forced = await runCli(['init', '--force'], { env: sandboxEnv(sandbox) });
  assert.equal(forced.code, 0, forced.stderr);
  const body = parseEnvelope(forced);
  assert.equal(typeof body.meta.backup, 'string');
  assert.ok(body.meta.backup.startsWith(`${sandbox.registryPath}.bak-`));
  assert.equal(readFileSync(body.meta.backup, 'utf8'), custom, 'the backup must preserve the original');

  const template = readFileSync(
    path.resolve(TEST_DIR, '../templates/registry.example.json'),
    'utf8',
  );
  assert.equal(readFileSync(sandbox.registryPath, 'utf8'), template);
});

test('a successful write with an unwritable audit log exits 1 with meta.auditError', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    // The adapter gates on ensureWritable() before the request; make the log
    // fail afterwards so the write succeeds but the audit append does not.
    rmSync(sandbox.auditPath, { force: true });
    mkdirSync(sandbox.auditPath, { recursive: true });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'created-1' }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'create', '--data', JSON.stringify({ name: 'Alpha' }), '--confirm'],
      { env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }) },
    );

    assert.equal(result.code, 1, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, true, 'the upstream write succeeded');
    assert.equal(body.data.id, 'created-1');
    assert.equal(typeof body.meta.auditError, 'string');
    assert.match(result.stderr, /audit log could not be written/);
    assert.equal(srv.requests.length, 1);
    assertNoToken(result.stdout);
  } finally {
    await srv.close();
  }
});

test('a successful read with an unwritable audit log keeps exit 0 and reports meta.auditError', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [{ id: 'i1' }] }));
  });
  try {
    mkdirSync(sandbox.auditPath, { recursive: true });
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(['mock', 'item', 'list'], {
      env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }),
    });

    assert.equal(result.code, 0, result.stderr);
    const body = parseEnvelope(result);
    assert.equal(body.ok, true);
    assert.equal(body.data.items.length, 1);
    assert.equal(typeof body.meta.auditError, 'string');
    assert.ok(!result.stderr.includes('audit log could not be written'));
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test('auth login runs the OIDC device flow and later requests use the access token', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({
    deviceTokens: [
      { pending: true },
      {
        access_token: 'OIDC-ACCESS-TOKEN',
        refresh_token: 'OIDC-REFRESH-TOKEN',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    api: (request, res) => {
      res.end(JSON.stringify({ items: [{ id: 'o1', name: 'OIDC Item' }] }));
    },
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);

    const login = await runCli(['auth', 'login', 'oidc'], { env });
    assert.equal(login.code, 0, login.stderr);
    // The code and URI are public; the access token never leaves the store.
    // The complete URI already carries the code, so it is printed instead of
    // the bare verification URI even without --open.
    assert.match(login.stderr, /corpctl: open \S+\/verify\?code=ABCD-EFGH and enter code ABCD-EFGH/);
    assert.ok(!login.stderr.includes('OIDC-ACCESS-TOKEN'), 'stderr must not contain the token');
    assert.ok(!login.stdout.includes('OIDC-ACCESS-TOKEN'), 'stdout must not contain the token');

    const loginBody = parseEnvelope(login);
    assert.equal(loginBody.ok, true);
    assert.equal(loginBody.data.system, 'oidc');
    assert.equal(loginBody.data.mode, 'oidc');
    assert.equal(loginBody.data.present, true);
    assert.equal(typeof loginBody.data.backend, 'string');
    assert.equal(typeof loginBody.data.expiresAt, 'number');

    // Two device polls: one pending, then the token.
    assert.equal(
      tokenRequests(srv, 'urn:ietf:params:oauth:grant-type:device_code').length,
      2,
    );

    const list = await runCli(['oidc', 'item', 'list'], { env });
    assert.equal(list.code, 0, list.stderr);
    assert.equal(parseEnvelope(list).data.items.length, 1);

    const [itemRequest] = apiRequests(srv);
    assert.equal(itemRequest.headers.authorization, 'Bearer OIDC-ACCESS-TOKEN');
    assert.equal(tokenRequests(srv, 'refresh_token').length, 0, 'a fresh token needs no refresh');

    // The audit trail names the login flow, not just the OS store behind it.
    const events = auditEvents(sandbox);
    assert.equal(events.find((event) => event.verb === 'login').authMode, 'oidc');
    assert.equal(events.find((event) => event.verb === 'list').authMode, 'oidc');
  } finally {
    await srv.close();
  }
});

test('an expired OIDC credential is refreshed before the request', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({
    deviceTokens: [
      {
        access_token: 'OLD-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        // Inside the 60 second skew window, so the next request refreshes.
        expires_in: 10,
        token_type: 'Bearer',
      },
    ],
    refreshTokens: [
      {
        access_token: 'NEW-ACCESS-TOKEN',
        refresh_token: 'REFRESH-TWO',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    api: (request, res) => {
      res.end(JSON.stringify({ items: [{ id: 'o2' }] }));
    },
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);

    const login = await runCli(['auth', 'login', 'oidc'], { env });
    assert.equal(login.code, 0, login.stderr);

    const list = await runCli(['oidc', 'item', 'list'], { env });
    assert.equal(list.code, 0, list.stderr);

    const refreshRequests = tokenRequests(srv, 'refresh_token');
    assert.equal(refreshRequests.length, 1);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(refreshRequests[0].body)), {
      grant_type: 'refresh_token',
      refresh_token: 'REFRESH-ONE',
      client_id: 'corpctl-test',
    });

    const [itemRequest] = apiRequests(srv);
    assert.equal(itemRequest.headers.authorization, 'Bearer NEW-ACCESS-TOKEN');
    assert.ok(!list.stdout.includes('OLD-ACCESS-TOKEN'));
  } finally {
    await srv.close();
  }
});

test('a 401 is retried once after refreshing the OIDC token', async (t) => {
  const sandbox = makeSandbox(t);
  let calls = 0;
  const srv = await startOidcServer({
    deviceTokens: [
      {
        access_token: 'OLD-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    refreshTokens: [
      {
        access_token: 'NEW-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    api: (request, res) => {
      calls += 1;
      if (calls === 1) {
        res.statusCode = 401;
        res.end('{}');
        return;
      }
      res.end(JSON.stringify({ items: [{ id: 'retried' }] }));
    },
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);

    assert.equal((await runCli(['auth', 'login', 'oidc'], { env })).code, 0);

    const list = await runCli(['oidc', 'item', 'list'], { env });
    assert.equal(list.code, 0, list.stderr);
    assert.equal(parseEnvelope(list).data.items[0].id, 'retried');

    assert.equal(tokenRequests(srv, 'refresh_token').length, 1, 'exactly one refresh');
    const items = apiRequests(srv);
    assert.equal(items.length, 2, 'the request is retried exactly once');
    assert.equal(items[0].headers.authorization, 'Bearer OLD-ACCESS-TOKEN');
    assert.equal(items[1].headers.authorization, 'Bearer NEW-ACCESS-TOKEN');
  } finally {
    await srv.close();
  }
});

test('a 403 is never retried', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({
    deviceTokens: [
      {
        access_token: 'OIDC-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    refreshTokens: [
      {
        access_token: 'NEW-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    api: (request, res) => {
      res.statusCode = 403;
      res.end('{}');
    },
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);
    assert.equal((await runCli(['auth', 'login', 'oidc'], { env })).code, 0);

    const list = await runCli(['oidc', 'item', 'list'], { env });
    assert.equal(list.code, 3, list.stderr);
    assert.equal(parseEnvelope(list).error.code, 'AUTH_FAILED');

    assert.equal(apiRequests(srv).length, 1, 'a 403 must not be retried');
    assert.equal(tokenRequests(srv, 'refresh_token').length, 0);
  } finally {
    await srv.close();
  }
});

test('auth login runs the configured login command and stores its stdout', async (t) => {
  const sandbox = makeSandbox(t);
  const scriptPath = path.join(sandbox.root, 'login-script.mjs');
  writeFileSync(
    scriptPath,
    [
      "process.stderr.write('HELPER-DIAGNOSTIC');",
      "process.stdout.write('LOGIN-TOKEN-VALUE');",
    ].join('\n'),
    'utf8',
  );

  const srv = await startServer((request, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [{ id: 'l1' }] }));
  });
  try {
    writeRegistry(sandbox, srv.baseUrl, {
      __LOGIN_COMMAND__: process.execPath,
      __LOGIN_SCRIPT__: scriptPath,
    });
    const env = sandboxEnv(sandbox);

    const login = await runCli(['auth', 'login', 'logincmd'], { env });
    assert.equal(login.code, 0, login.stderr);
    const loginBody = parseEnvelope(login);
    assert.equal(loginBody.data.system, 'logincmd');
    assert.equal(loginBody.data.mode, 'login');
    assert.equal(loginBody.data.present, true);
    assert.equal(typeof loginBody.data.backend, 'string');
    assert.ok(!login.stdout.includes('LOGIN-TOKEN-VALUE'));
    // A login helper's stderr is captured, never inherited by our terminal.
    assert.ok(!login.stderr.includes('HELPER-DIAGNOSTIC'));

    const list = await runCli(['logincmd', 'item', 'list'], { env });
    assert.equal(list.code, 0, list.stderr);
    assert.equal(parseEnvelope(list).data.items.length, 1);
    assert.equal(srv.requests[0].headers.authorization, 'Bearer LOGIN-TOKEN-VALUE');
  } finally {
    await srv.close();
  }
});

test('auth set rejects login-backed systems and auth login rejects other auth types', async (t) => {
  const sandbox = makeSandbox(t);
  // The server is never contacted by the rejected commands.
  const srv = await startServer((request, res) => {
    res.statusCode = 500;
    res.end('{}');
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);

    for (const system of ['oidc', 'logincmd']) {
      const set = await runCli(['auth', 'set', system], { env, input: `${TOKEN}\n` });
      assert.equal(set.code, 2, set.stderr);
      const body = parseEnvelope(set);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'USAGE');
      assert.match(body.error.message, /corpctl auth login/);
      assertNoToken(set.stdout);
      assertNoToken(set.stderr);
    }

    const unsupported = await runCli(['auth', 'login', 'mock'], { env });
    assert.equal(unsupported.code, 2, unsupported.stderr);
    const unsupportedBody = parseEnvelope(unsupported);
    assert.equal(unsupportedBody.error.code, 'USAGE');
    assert.match(unsupportedBody.error.message, /corpctl auth set/);

    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('an extra argument after auth login is not echoed into the error envelope', async (t) => {
  const sandbox = makeSandbox(t);
  const env = sandboxEnv(sandbox);

  const result = await runCli(['auth', 'login', 'logincmd', 'SUPER-SECRET-TOKEN'], { env });
  assert.equal(result.code, 2, result.stderr);
  const body = parseEnvelope(result);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'USAGE');
  assert.ok(!result.stdout.includes('SUPER-SECRET-TOKEN'), 'stdout must not echo the argument');
  assert.ok(!result.stderr.includes('SUPER-SECRET-TOKEN'), 'stderr must not echo the argument');
});

test('a 401 on a login-command system exits 3 without re-running the helper', async (t) => {
  const sandbox = makeSandbox(t);
  const markerPath = path.join(sandbox.root, 'login-runs.log');
  const scriptPath = path.join(sandbox.root, 'login-script.mjs');
  writeFileSync(
    scriptPath,
    [
      "import { appendFileSync } from 'node:fs';",
      `appendFileSync(${JSON.stringify(markerPath)}, 'x');`,
      "process.stdout.write('LOGIN-TOKEN-VALUE');",
    ].join('\n'),
    'utf8',
  );

  const srv = await startServer((request, res) => {
    res.statusCode = 401;
    res.end('{}');
  });
  try {
    writeRegistry(sandbox, srv.baseUrl, {
      __LOGIN_COMMAND__: process.execPath,
      __LOGIN_SCRIPT__: scriptPath,
    });
    const env = sandboxEnv(sandbox);

    assert.equal((await runCli(['auth', 'login', 'logincmd'], { env })).code, 0);

    const list = await runCli(['logincmd', 'item', 'list'], { env });
    assert.equal(list.code, 3, list.stderr);
    assert.equal(parseEnvelope(list).error.code, 'AUTH_FAILED');

    // Re-running a login command can be interactive and slow, so a 401 must
    // fail fast instead of invoking it a second time.
    assert.equal(readFileSync(markerPath, 'utf8').length, 1, 'the helper runs exactly once');
    assert.equal(apiRequests(srv).length, 1, 'the request is not retried');
  } finally {
    await srv.close();
  }
});

test('create is not retried after a 401, to avoid duplicating the record', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({
    deviceTokens: [
      {
        access_token: 'OIDC-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    refreshTokens: [
      {
        access_token: 'NEW-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        expires_in: 3600,
        token_type: 'Bearer',
      },
    ],
    api: (request, res) => {
      res.statusCode = 401;
      res.end('{}');
    },
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);
    assert.equal((await runCli(['auth', 'login', 'oidc'], { env })).code, 0);

    const created = await runCli(
      ['oidc', 'writeItem', 'create', '--data', '{"name":"x"}', '--confirm'],
      { env },
    );
    assert.equal(created.code, 3, created.stderr);
    assert.equal(parseEnvelope(created).error.code, 'AUTH_FAILED');

    const posts = apiRequests(srv).filter((request) => request.method === 'POST');
    assert.equal(posts.length, 1, 'a POST that may have been applied is never replayed');
    assert.equal(tokenRequests(srv, 'refresh_token').length, 0);
  } finally {
    await srv.close();
  }
});

test('a failing refresh keeps its upstream exit code instead of asking for a new login', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({
    deviceTokens: [
      {
        access_token: 'OLD-ACCESS-TOKEN',
        refresh_token: 'REFRESH-ONE',
        // Expires inside the skew window, so the next request refreshes.
        expires_in: 10,
        token_type: 'Bearer',
      },
    ],
    refreshStatus: 503,
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const env = sandboxEnv(sandbox);
    assert.equal((await runCli(['auth', 'login', 'oidc'], { env })).code, 0);

    const list = await runCli(['oidc', 'item', 'list'], { env });
    // A 5xx from the IdP is retryable upstream trouble, not a bad credential.
    assert.equal(list.code, 5, list.stderr);
    const body = parseEnvelope(list);
    assert.equal(body.error.code, 'UPSTREAM_ERROR');
    assert.ok(!body.error.message.includes('auth login'), 'must not tell the user to log in again');
  } finally {
    await srv.close();
  }
});

test('auth probe checks OIDC discovery without a device code or credential', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({ deviceTokens: [{}] });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(['auth', 'probe', 'oidc'], { env: sandboxEnv(sandbox) });
    assert.equal(result.code, 0, result.stderr);

    const body = parseEnvelope(result);
    assert.equal(body.ok, true);
    assert.equal(body.data.mode, 'oidc');
    assert.equal(body.data.deviceAuthorizationEndpoint, `${srv.baseUrl}/device`);
    assert.equal(body.data.tokenEndpoint, `${srv.baseUrl}/token`);

    // Discovery only: no device authorization, no token request, no store read.
    assert.equal(srv.requests.length, 1);
    assert.equal(srv.requests[0].url, '/.well-known/openid-configuration');
  } finally {
    await srv.close();
  }
});

test('auth probe reports a login command without executing it', async (t) => {
  const sandbox = makeSandbox(t);
  const marker = path.join(sandbox.root, 'probe-ran');
  writeLocalRegistry(sandbox, 'logincmd', {
    type: 'login',
    login: {
      command: process.execPath,
      args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`],
    },
  });

  const result = await runCli(['auth', 'probe', 'logincmd'], { env: sandboxEnv(sandbox) });
  assert.equal(result.code, 0, result.stderr);
  const body = parseEnvelope(result);
  assert.equal(body.data.mode, 'login');
  assert.equal(body.data.command, process.execPath);
  assert.equal(body.data.executable, true);
  assert.equal(existsSync(marker), false, 'probe must not run the login helper');
});

test('auth set rejects a system id that is not in the registry', async (t) => {
  const sandbox = makeSandbox(t);
  writeLocalRegistry(sandbox, 'authsys', { type: 'auto' });

  const result = await runCli(['auth', 'set', 'authsyz'], {
    env: sandboxEnv(sandbox),
    input: `${TOKEN}\n`,
  });
  assert.equal(result.code, 4, result.stderr);
  assert.equal(parseEnvelope(result).error.code, 'SYSTEM_NOT_FOUND');
});

test('auth status and probe audit the credential source, not the "auto" keyword', async (t) => {
  const sandbox = makeSandbox(t);

  writeLocalRegistry(sandbox, 'envsource', { type: 'env', env: 'CORPCTL_ENV_SOURCE_TOKEN' });
  const env = sandboxEnv(sandbox, { CORPCTL_ENV_SOURCE_TOKEN: TOKEN });
  assert.equal((await runCli(['auth', 'status', 'envsource'], { env })).code, 0);
  assert.equal((await runCli(['auth', 'probe', 'envsource'], { env })).code, 0);

  writeLocalRegistry(sandbox, 'autosource', { type: 'auto' });
  assert.equal((await runCli(['auth', 'status', 'autosource'], { env })).code, 0);

  const events = auditEvents(sandbox);
  assert.equal(events.find((event) => event.verb === 'status' && event.system === 'envsource').authMode, 'env');
  assert.equal(events.find((event) => event.verb === 'probe').authMode, 'env');
  // `auto` resolves nothing here, so the audit says "unknown" instead of
  // claiming a source the system may never use.
  assert.equal(events.find((event) => event.system === 'autosource').authMode, null);
});

test('auth login --open opens the complete verification URI', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({ deviceTokens: [{}] });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const opened = [];
    const stdout = { text: '', write(chunk) { this.text += chunk; } };
    const stderr = { text: '', write(chunk) { this.text += chunk; } };

    const code = await runCliDirect(['auth', 'login', 'oidc', '--open'], {
      env: sandboxEnv(sandbox),
      stdout,
      stderr,
      fetchImpl: fetch,
      sleep: async () => {},
      openUrl: async (url) => {
        opened.push(url);
        return true;
      },
    });

    // The token endpoint answers with an empty object, so the flow fails after
    // opening; the opener is the behavior under test.
    assert.equal(code, 5);
    assert.deepEqual(opened, [`${srv.baseUrl}/verify?code=ABCD-EFGH`]);
    assert.match(stderr.text, /verify\?code=ABCD-EFGH/);
  } finally {
    await srv.close();
  }
});

test('auth login refuses a non-http verification URI before opening it', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startOidcServer({ deviceTokens: [{}], verification: 'javascript:alert(1)' });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const opened = [];
    const stdout = { text: '', write(chunk) { this.text += chunk; } };
    const stderr = { text: '', write(chunk) { this.text += chunk; } };

    const code = await runCliDirect(['auth', 'login', 'oidc', '--open'], {
      env: sandboxEnv(sandbox),
      stdout,
      stderr,
      fetchImpl: fetch,
      sleep: async () => {},
      openUrl: async (url) => {
        opened.push(url);
        return true;
      },
    });

    assert.equal(code, 5);
    assert.deepEqual(opened, [], 'an unsafe URI must never reach the browser');
    assert.equal(tokenRequests(srv, 'urn:ietf:params:oauth:grant-type:device_code').length, 0);
  } finally {
    await srv.close();
  }
});

test('system health honors --timeout instead of waiting for the default 30 seconds', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.end('{"status":"ok"}');
    }, 400);
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const stdout = { text: '', write(chunk) { this.text += chunk; } };
    const stderr = { text: '', write(chunk) { this.text += chunk; } };
    const code = await runCliDirect(['mock', 'health', '--timeout', '0.05'], {
      env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }),
      stdout,
      stderr,
    });

    assert.equal(code, 5, stderr.text);
    const body = JSON.parse(stdout.text.trim());
    assert.equal(body.error.code, 'TIMEOUT');
    assert.equal(body.error.retryable, true);
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test('auth probe honors an explicit --timeout for OIDC discovery', async (t) => {
  const sandbox = makeSandbox(t);
  writeRegistry(sandbox, 'https://example.invalid');
  let aborted = false;
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mock did not abort')), 1000);
      init.signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          clearTimeout(timer);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const stderr = { text: '', write(chunk) { this.text += chunk; } };

  const code = await runCliDirect(['auth', 'probe', 'oidc', '--timeout=0.05'], {
    env: sandboxEnv(sandbox),
    stdout,
    stderr,
    fetchImpl,
  });

  assert.equal(code, 5, stderr.text);
  assert.equal(aborted, true, 'the CLI timeout must reach the OIDC provider');
  assert.equal(JSON.parse(stdout.text.trim()).error.code, 'UPSTREAM_ERROR');
});

test('interactive auth set writes a prompt to stderr without echoing the secret', async (t) => {
  const sandbox = makeSandbox(t);
  writeLocalRegistry(sandbox, 'authsys', { type: 'auto' });
  const stdin = {
    isTTY: true,
    async *[Symbol.asyncIterator]() {
      yield `${TOKEN}\n`;
    },
  };
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const stderr = { text: '', write(chunk) { this.text += chunk; } };

  const code = await runCliDirect(['auth', 'set', 'authsys'], {
    env: sandboxEnv(sandbox),
    stdin,
    stdout,
    stderr,
  });

  assert.equal(code, 0, stderr.text);
  assert.match(stderr.text, /reading the token for "authsys" from stdin/);
  assert.ok(!stderr.text.includes(TOKEN));
  assert.ok(!stdout.text.includes(TOKEN));
  assert.equal(JSON.parse(stdout.text.trim()).data.present, true);
});

test('delete --data forwards the JSON body upstream', async (t) => {
  const sandbox = makeSandbox(t);
  const srv = await startServer((request, res) => {
    res.writeHead(204);
    res.end();
  });
  try {
    writeRegistry(sandbox, srv.baseUrl);
    const result = await runCli(
      ['mock', 'item', 'delete', '--id', 'a1', '--data', '{"reason":"stale"}', '--confirm'],
      { env: sandboxEnv(sandbox, { CORPCTL_MOCK_TOKEN: TOKEN }) },
    );

    assert.equal(result.code, 0, result.stderr);
    assert.equal(srv.requests.length, 1);
    const [request] = srv.requests;
    assert.equal(request.method, 'DELETE');
    assert.equal(request.url, '/api/items/a1');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.body), { reason: 'stale' });
    assert.equal(request.headers['idempotency-key'], parseEnvelope(result).data.idempotencyKey);
  } finally {
    await srv.close();
  }
});
