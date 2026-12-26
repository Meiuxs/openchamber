import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';

import { createApiAuthGate } from '../server-frame/api-auth-gate.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import { isString } from '../shared/guards.js';
import { readDbhubOptions } from './options.js';
import { registerDbV2Routes } from './db-v2-routes.js';
import { saveProjectBinding, saveSharedDefinition } from './service.js';
import {
  DEFAULT_SSH_KEY_PATH,
  buildSshProbeToml,
  classifySshProbeFailure,
  resolveSshProbeConfig,
  probeSshTunnel,
} from './ssh-probe.js';
import { DBHUB_DSN_ENV } from './executor.js';

const dirs: string[] = [];

const tempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterAll(async () => {
  const { rm } = await import('node:fs/promises');
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

test('SSH tunnel failure classification follows the fixed layer order', () => {
  expect(classifySshProbeFailure('connect ECONNREFUSED 127.0.0.1:1')).toBe('db');
  expect(classifySshProbeFailure('connect ECONNREFUSED 127.0.0.1:1 while ssh_handshake failed')).toBe('ssh');
  expect(classifySshProbeFailure('All configured authentication methods failed')).toBe('ssh');
  expect(classifySshProbeFailure('Permission denied (publickey)')).toBe('ssh');
  expect(classifySshProbeFailure('Access denied for user postgres')).toBe('db');
  expect(classifySshProbeFailure('Cannot reach port 1')).toBe('db');
  expect(classifySshProbeFailure('something odd happened')).toBe('unknown');
  expect(classifySshProbeFailure('   ')).toBe('unknown');
});

test('SSH config validation requires host, user and auth-specific secrets', () => {
  expect(resolveSshProbeConfig({ ssh: null })).toMatchObject({ ok: false, kind: 'config' });
  expect(resolveSshProbeConfig({ ssh: { host: '', port: 22, user: 'ops', auth: 'key' } })).toMatchObject({ ok: false, kind: 'config' });
  expect(resolveSshProbeConfig({ ssh: { host: 'jump', port: 22, user: ' ', auth: 'key' } })).toMatchObject({ ok: false, kind: 'config' });
  expect(resolveSshProbeConfig({ ssh: { host: 'jump', port: 0, user: 'ops', auth: 'key' } })).toMatchObject({ ok: false, kind: 'config' });
  expect(resolveSshProbeConfig({ ssh: { host: 'jump', port: 22, user: 'ops', auth: 'password' } })).toMatchObject({ ok: false, kind: 'config' });
  expect(resolveSshProbeConfig({
    ssh: { host: 'jump', port: 22, user: 'ops', auth: 'password' },
    sshPassword: 'secret',
  })).toMatchObject({ ok: true, config: { ssh: { host: 'jump', port: 22, user: 'ops', auth: 'password' } } });
});

test('key auth with an empty keyPath uses the default ~/.ssh/id_ed25519 path', () => {
  const home = path.join(os.tmpdir(), 'oc-home');
  const empty = resolveSshProbeConfig({ ssh: { host: 'jump', port: 22, user: 'ops', auth: 'key' }, homeDir: home });
  expect(empty.ok).toBe(true);
  if (empty.ok) {
    expect(empty.config.usedDefaultKeyPath).toBe(true);
    expect(empty.config.keyPath).toBe(path.join(home, '.ssh', 'id_ed25519'));
    expect(empty.config.ssh.keyPath).toBe(path.join(home, '.ssh', 'id_ed25519'));
  }
  const explicit = resolveSshProbeConfig({
    ssh: { host: 'jump', port: 22, user: 'ops', auth: 'key', keyPath: '~/keys/prod' },
    homeDir: home,
  });
  expect(explicit.ok).toBe(true);
  if (explicit.ok) {
    expect(explicit.config.usedDefaultKeyPath).toBe(false);
    expect(explicit.config.keyPath).toBe(path.join(home, 'keys', 'prod'));
  }
  expect(DEFAULT_SSH_KEY_PATH).toBe('~/.ssh/id_ed25519');
});

test('probe TOML targets 127.0.0.1:1 through SSH and keeps secrets out of the TOML text', () => {
  const built = buildSshProbeToml({
    ssh: { host: 'jump.local', port: 2222, user: 'ops', auth: 'password', keyPath: '/keys/id' },
    sshPassword: 'probePassPlain',
    passphrase: 'probePhrasePlain',
  });
  expect(built.env[DBHUB_DSN_ENV]).toContain('127.0.0.1:1');
  expect(built.toml).toContain('ssh_host = "jump.local"');
  expect(built.toml).toContain('ssh_port = 2222');
  expect(built.toml).toContain('ssh_user = "ops"');
  expect(built.toml).toContain('ssh_password = "${OPENCHAMBER_DB_SSH_PASSWORD}"');
  expect(built.toml).not.toContain('probePassPlain');
  expect(built.toml).not.toContain('probePhrasePlain');
  expect(built.secrets).toContain('probePassPlain');
  expect(built.secrets).toContain('probePhrasePlain');
});

test('the tunnel probe stops before any network or process work on invalid config', async () => {
  const missingKey = path.join(await tempDir('oc-ssh-missing-'), 'missing-key');
  const result = await probeSshTunnel({
    ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: missingKey },
  });
  expect(result.ok).toBe(false);
  expect(result.kind).toBe('config');
  expect(result.checks?.[0]).toMatchObject({ name: 'key', ok: false, code: 'ENOENT' });

  const noAgent = await probeSshTunnel({
    ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'agent' },
    env: {},
    platform: 'linux',
  });
  expect(noAgent.ok).toBe(false);
  expect(noAgent.kind).toBe('config');
  expect(noAgent.checks?.[0]).toMatchObject({ name: 'agent', ok: false, code: 'ENOAGENT' });
});

let server: ReturnType<Application['listen']> | null = null;
let base = '';
let projectDir = '';
let dataDir = '';
let blockerDir = '';

beforeAll(async () => {
  projectDir = await tempDir('oc-ssh-project-');
  dataDir = await tempDir('oc-ssh-data-');
  blockerDir = await tempDir('oc-ssh-blocker-');
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
  const blocker = path.join(blockerDir, 'blocker');
  await writeFile(blocker, 'x');

  const app: Application = express();
  // SAFETY: the gate only invokes the controller methods exercised by these route tests.
  const gate = createApiAuthGate({
    tunnelAuthController: {
      classifyRequestScope: () => 'local',
      requireTunnelSession: (_req: Request, res: Response) => res.status(401).json({ error: 'Unauthorized' }),
    } as never,
    uiAuthController: {
      requireAuth: (req: Request, res: Response, next: NextFunction) => {
        if (req.get('authorization') === 'Bearer test-token') return next();
        return res.status(401).json({ error: 'Unauthorized' });
      },
    } as never,
  });
  app.use('/api', gate);
  registerDbV2Routes(app, {
    resolveOptionalProjectDirectory: async () => ({ directory: projectDir, error: null }),
  });
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = instance.address();
  if (address === null || isString(address)) throw new Error('Test server did not expose a TCP port');
  base = `http://127.0.0.1:${address.port}`;

  await saveProjectBinding({
    directory: projectDir,
    input: {
      alias: 'plain',
      engine: 'postgresql',
      host: 'db.local',
      port: '5432',
      database: 'shop',
      username: 'svc',
      sslMode: '',
      readonly: true,
      dbhubVersion: '2.2.0',
    },
  }).then((saved) => { if (!saved.ok) throw new Error(saved.error); });

  await saveProjectBinding({
    directory: projectDir,
    input: {
      alias: 'tunnelled',
      engine: 'postgresql',
      host: 'db.local',
      port: '5432',
      database: 'shop',
      username: 'svc',
      sslMode: '',
      readonly: true,
      dbhubVersion: '2.2.0',
      ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: path.join(projectDir, 'no-such-key') },
    },
  }).then((saved) => { if (!saved.ok) throw new Error(saved.error); });

  await saveSharedDefinition({
    input: {
      alias: 'shared-ssh',
      engine: 'postgresql',
      host: 'db.local',
      port: '5432',
      database: 'shop',
      username: 'svc',
      sslMode: '',
      readonly: true,
      dbhubVersion: '2.2.0',
      ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: path.join(projectDir, 'no-such-key') },
    },
  }).then((saved) => { if (!saved.ok) throw new Error(saved.error); });
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  delete process.env.OPENCHAMBER_DATA_DIR;
});

const authHeaders = () => ({
  Authorization: 'Bearer test-token',
  'Content-Type': 'application/json',
});

const post = (url: string) =>
  fetch(`${base}${url}`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({}) });

const stateResponseSchema = z.object({
  bindings: z.array(z.object({ id: z.string(), alias: z.string() })),
});

const getState = async () => {
  const response = await fetch(`${base}/api/db/v2/state`, { headers: authHeaders() });
  return stateResponseSchema.parse(await response.json());
};

test('SSH probe routes sit behind the API auth gate', async () => {
  const anonymous = await fetch(`${base}/api/db/v2/bindings/x/ssh-probe`, { method: 'POST' });
  expect(anonymous.status).toBe(401);
  const anonymousShared = await fetch(`${base}/api/db/v2/shared/x/ssh-probe`, { method: 'POST' });
  expect(anonymousShared.status).toBe(401);
});

test('SSH probe route validates the binding, SSH state and local key before networking', async () => {
  const state = await getState();
  const plain = state.bindings.find((binding) => binding.alias === 'plain');
  const tunnelled = state.bindings.find((binding) => binding.alias === 'tunnelled');
  expect(plain?.id).toBeTruthy();
  expect(tunnelled?.id).toBeTruthy();

  const missing = await post('/api/db/v2/bindings/dbh_missing000/ssh-probe');
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ ok: false, kind: 'config' });

  const noSsh = await post(`/api/db/v2/bindings/${plain?.id}/ssh-probe`);
  expect(noSsh.status).toBe(400);
  expect(await noSsh.json()).toMatchObject({ ok: false, kind: 'config', error: expect.stringContaining('SSH is not enabled') });

  const badKey = await post(`/api/db/v2/bindings/${tunnelled?.id}/ssh-probe`);
  expect(badKey.status).toBe(400);
  const badKeyBody = z.object({
    ok: z.boolean(),
    kind: z.string(),
    error: z.string(),
    checks: z.array(z.object({ name: z.string(), ok: z.boolean(), code: z.string().optional() })),
  }).parse(await badKey.json());
  expect(badKeyBody.ok).toBe(false);
  expect(badKeyBody.kind).toBe('config');
  expect(badKeyBody.error).toContain('not readable');
  expect(badKeyBody.checks[0]).toMatchObject({ name: 'key', ok: false, code: 'ENOENT' });

  const sharedMissing = await post('/api/db/v2/shared/missing-shared/ssh-probe');
  expect(sharedMissing.status).toBe(400);
  expect(await sharedMissing.json()).toMatchObject({ ok: false, kind: 'config', error: expect.stringContaining('does not exist') });

  const sharedBadKey = await post('/api/db/v2/shared/shared-ssh/ssh-probe');
  expect(sharedBadKey.status).toBe(400);
  expect(await sharedBadKey.json()).toMatchObject({ ok: false, kind: 'config', error: expect.stringContaining('not readable') });
});

test('options route reports secret storage and validates export directory writes', async () => {
  const initial = await fetch(`${base}/api/db/v2/options`, { headers: authHeaders() });
  expect(initial.status).toBe(200);
  const optionsResponseSchema = z.object({
    ok: z.boolean(),
    options: z.object({
      defaultMaxRows: z.number(),
      exportDir: z.string(),
      announceAccessPolicy: z.boolean(),
    }),
    secretStorage: z.string(),
  });
  const initialBody = optionsResponseSchema.parse(await initial.json());
  expect(initialBody.ok).toBe(true);
  expect(['system', 'file']).toContain(initialBody.secretStorage);

  const exportDir = path.join(dataDir, 'exports');
  const saved = await fetch(`${base}/api/db/v2/options`, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ defaultMaxRows: 75, exportDir, announceAccessPolicy: false }),
  });
  expect(saved.status).toBe(200);
  const savedBody = optionsResponseSchema.parse(await saved.json());
  expect(savedBody.ok).toBe(true);
  expect(savedBody.options).toEqual({ defaultMaxRows: 75, exportDir, announceAccessPolicy: false });
  expect(savedBody.secretStorage).toBe(initialBody.secretStorage);
  expect((await readDbhubOptions({ ...process.env, OPENCHAMBER_DATA_DIR: dataDir })).defaultMaxRows).toBe(75);

  const refused = await fetch(`${base}/api/db/v2/options`, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ defaultMaxRows: 10, exportDir: path.join(blockerDir, 'blocker', 'sub'), announceAccessPolicy: true }),
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ ok: false });
  expect((await readDbhubOptions({ ...process.env, OPENCHAMBER_DATA_DIR: dataDir })).defaultMaxRows).toBe(75);

  const negative = await fetch(`${base}/api/db/v2/options`, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ defaultMaxRows: -1, exportDir: '', announceAccessPolicy: true }),
  });
  expect(negative.status).toBe(400);
});
