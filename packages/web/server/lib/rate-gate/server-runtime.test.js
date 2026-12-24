import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createRateGateFailoverCallbacks } from '../fork/runtime.js';
import { createLimitFailover } from '../limit-failover/wiring.js';
import { accountKeyFromSecret } from './policy.js';
import { createServerRateGateRuntime } from './server-runtime.js';

const POLICY = { requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] };

const emptyAuthSources = {
  readProviders: async () => [],
  readCredentialEntries: async () => [],
  readCredentialMap: async () => ({}),
};

const createRuntime = (instanceDir = '/tmp/rate-gate-server-test', authSources = {}) => createServerRateGateRuntime({
  instanceDir,
  readSettings: async () => ({}),
  readPolicy: () => POLICY,
  authorizeRequest: () => true,
  isPluginSupported: async () => true,
  authSources: { ...emptyAuthSources, ...authSources },
  broadcast: () => {},
});

const acquireBody = (providerID, overrides = {}) => ({
  providerID,
  modelID: 'm',
  kind: 'primary',
  sessionID: 's1',
  ...overrides,
});

const directories = [];
const savedEnv = new Map();
const setEnv = (name, value) => {
  if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
  process.env[name] = value;
};

afterEach(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnv.clear();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('server rate gate account resolution', () => {
  it('resolves the credential by the integration ID reported for the provider', async () => {
    const runtime = createRuntime('/tmp/rate-gate-server-test', {
      readProviders: async () => [{ id: 'opencode-go', integrationID: 'opencode' }],
      readCredentialEntries: async () => [{
        id: 'cred-console',
        integrationID: 'opencode',
        label: 'Console',
        active: true,
        value: { type: 'oauth', access: 'console-access', refresh: 'console-refresh', expires: 0 },
      }],
    });
    await expect(runtime.acquire(acquireBody('opencode-go', { url: 'http://gw.corp/v1/chat' })))
      .resolves.toMatchObject({ action: 'pass', gated: true, accountKey: 'credential:cred-console' });
  });

  it('resolves {env:...} and {file:...} templates in provider apiKey and baseURL', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-gate-server-'));
    directories.push(directory);
    const keyFile = path.join(directory, 'key.txt');
    const baseUrlFile = path.join(directory, 'base-url.txt');
    const configFile = path.join(directory, 'opencode.json');
    fs.writeFileSync(keyFile, 'file-key\n', 'utf8');
    fs.writeFileSync(baseUrlFile, 'http://gw.corp/v1\n', 'utf8');
    fs.writeFileSync(configFile, JSON.stringify({
      provider: {
        'rate-gate-env': {
          options: {
            apiKey: '{env:RATE_GATE_TEST_KEY}',
            baseURL: '{env:RATE_GATE_TEST_URL}',
          },
        },
        'rate-gate-file': {
          options: {
            apiKey: `{file:${keyFile}}`,
            baseURL: `{file:${baseUrlFile}}`,
          },
        },
      },
    }), 'utf8');
    setEnv('OPENCODE_CONFIG', configFile);
    setEnv('RATE_GATE_TEST_KEY', 'env-key');
    setEnv('RATE_GATE_TEST_URL', 'http://gw.corp/v1');

    const runtime = createRuntime(directory);
    await expect(runtime.acquire(acquireBody('rate-gate-env')))
      .resolves.toMatchObject({
        action: 'pass',
        gated: true,
        accountKey: `key:${accountKeyFromSecret('env-key')}`,
      });
    await expect(runtime.acquire(acquireBody('rate-gate-file', { sessionID: 's2' })))
      .resolves.toMatchObject({
        action: 'pass',
        gated: true,
        accountKey: `key:${accountKeyFromSecret('file-key')}`,
      });
  });

  it('uses the switched credential on a failover retry instead of the cached old account', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-gate-server-'));
    directories.push(directory);
    let active = 'cred-a';
    const entries = () => [
      { id: 'cred-a', integrationID: 'intranet', active: active === 'cred-a', label: 'A', value: { type: 'oauth', access: 'access-a', refresh: 'refresh' } },
      { id: 'cred-b', integrationID: 'intranet', active: active === 'cred-b', label: 'B', value: { type: 'oauth', access: 'access-b', refresh: 'refresh' } },
    ];
    const runtime = createRuntime(directory, { readCredentialEntries: async () => entries() });
    const request = (sessionID) => acquireBody('intranet', { sessionID, url: 'http://gw.corp/v1/chat' });

    await expect(runtime.acquire(request('s1'))).resolves.toMatchObject({ action: 'pass', accountKey: 'credential:cred-a' });
    await runtime.report({
      providerID: 'intranet',
      sessionID: 's1',
      accountKey: 'credential:cred-a',
      url: 'http://gw.corp/v1/chat',
      status: 429,
      retryAfterMs: 300_000,
    });
    await expect(runtime.acquire(request('s2'))).resolves.toMatchObject({ action: 'wait', accountKey: 'credential:cred-a' });

    // The failover moved the session to B, but the resolver's 10s cache still
    // holds A. The move has to invalidate it and aim the carry at B.
    active = 'cred-b';
    await runtime.noteFailoverMove({
      sessionID: 's2',
      kind: 'account',
      providerID: 'intranet',
      credentialID: 'cred-b',
      resetAt: Date.now() + 300_000,
    });
    await expect(runtime.acquire(request('s2'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-b',
      owner: true,
    });
    const status = await runtime.status();
    expect(status.accounts.find((account) => account.key === 'credential:cred-b')).toMatchObject({
      owner: { sessionId: 's2' },
    });
    expect(status.accounts.find((account) => account.key === 'credential:cred-a').limitedUntil)
      .toBeGreaterThan(Date.now());
  });

  it('runs failover requests on the borrowed Console account and reports against it', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-gate-server-'));
    directories.push(directory);
    let active = 'cred-a';
    const entries = () => [
      { id: 'cred-a', integrationID: 'opencode', active: active === 'cred-a', label: 'A', value: { type: 'oauth', access: 'access-a', refresh: 'refresh' } },
      { id: 'cred-b', integrationID: 'opencode', active: active === 'cred-b', label: 'B', value: { type: 'oauth', access: 'access-b', refresh: 'refresh' } },
    ];
    const runtime = createRuntime(directory, {
      readProviders: async () => [{ id: 'opencode-go', integrationID: 'opencode' }],
      readCredentialEntries: async () => entries(),
    });
    const request = (sessionID) => acquireBody('opencode-go', { sessionID, url: 'http://gw.corp/v1/chat' });

    await expect(runtime.acquire(request('s1'))).resolves.toMatchObject({ action: 'pass', accountKey: 'credential:cred-a' });
    await runtime.report({
      providerID: 'opencode-go',
      sessionID: 's1',
      accountKey: 'credential:cred-a',
      url: 'http://gw.corp/v1/chat',
      status: 429,
      retryAfterMs: 300_000,
    });
    await expect(runtime.acquire(request('s2'))).resolves.toMatchObject({ action: 'wait', accountKey: 'credential:cred-a' });

    // A Console borrow leaves A active in OpenCode; the request itself goes
    // out as B and must be gated, carried and reported as B.
    await runtime.noteFailoverMove({
      sessionID: 's2',
      kind: 'account',
      providerID: 'opencode-go',
      credentialID: 'cred-b',
      borrowed: true,
      resetAt: Date.now() + 300_000,
    });
    await expect(runtime.acquire(request('s2'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-b',
      owner: true,
    });
    await runtime.report({
      providerID: 'opencode-go',
      sessionID: 's2',
      accountKey: 'credential:cred-b',
      url: 'http://gw.corp/v1/chat',
      status: 200,
      remaining: 7,
      resetAt: Date.now() + 600_000,
    });
    const status = await runtime.status();
    const borrowed = status.accounts.find((account) => account.key === 'credential:cred-b');
    const primary = status.accounts.find((account) => account.key === 'credential:cred-a');
    expect(borrowed).toMatchObject({ authoritative: true, remaining: 7, owner: { sessionId: 's2' } });
    expect(primary).toMatchObject({ authoritative: false, remaining: 0 });
    expect(primary.limitedUntil).toBeGreaterThan(Date.now());

    runtime.invalidateAccount('opencode-go');
    await expect(runtime.acquire(request('s3'))).resolves.toMatchObject({
      action: 'wait',
      accountKey: 'credential:cred-a',
    });
  });

  it('releases the borrowed account owner and waiters when a Console borrow switches accounts or ends', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-gate-server-'));
    directories.push(directory);
    const entries = () => [
      { id: 'cred-a', integrationID: 'opencode', active: true, label: 'A', value: { type: 'oauth', access: 'access-a', refresh: 'refresh' } },
      { id: 'cred-b', integrationID: 'opencode', active: false, label: 'B', value: { type: 'oauth', access: 'access-b', refresh: 'refresh' } },
      { id: 'cred-c', integrationID: 'opencode', active: false, label: 'C', value: { type: 'oauth', access: 'access-c', refresh: 'refresh' } },
    ];
    const runtime = createRuntime(directory, {
      readProviders: async () => [{ id: 'opencode-go', integrationID: 'opencode' }],
      readCredentialEntries: async () => entries(),
    });
    const request = (sessionID) => acquireBody('opencode-go', { sessionID, url: 'http://gw.corp/v1/chat' });
    const moveTo = (credentialID) => runtime.noteFailoverMove({
      sessionID: 's1',
      kind: 'account',
      providerID: 'opencode-go',
      credentialID,
      borrowed: true,
      resetAt: Date.now() + 300_000,
    });

    await expect(runtime.acquire(request('s1'))).resolves.toMatchObject({ action: 'pass', accountKey: 'credential:cred-a' });
    moveTo('cred-b');
    await expect(runtime.acquire(request('s1'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-b',
      owner: true,
    });
    await expect(runtime.acquire(request('s2'))).resolves.toMatchObject({
      action: 'wait',
      accountKey: 'credential:cred-b',
    });

    moveTo('cred-c');
    await expect(runtime.acquire(request('s1'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-c',
      owner: true,
    });
    let status = await runtime.status();
    expect(status.accounts.find((account) => account.key === 'credential:cred-b')).toMatchObject({ owner: null, waiting: [] });
    expect(status.accounts.find((account) => account.key === 'credential:cred-c')).toMatchObject({ owner: { sessionId: 's1' } });

    await runtime.heartbeat({ sessionID: 's1', providerID: 'opencode-go' });
    status = await runtime.status();
    expect(status.accounts.find((account) => account.key === 'credential:cred-b')).toMatchObject({ owner: null, waiting: [] });
    expect(status.accounts.find((account) => account.key === 'credential:cred-c')).toMatchObject({ owner: { sessionId: 's1' } });

    runtime.invalidateAccount('opencode-go');
    status = await runtime.status();
    expect(status.accounts.find((account) => account.key === 'credential:cred-c')).toMatchObject({ owner: null, waiting: [] });
    await expect(runtime.acquire(request('s3'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-a',
    });
  });

  it('releases the source owner and carries priority when limit failover settles a move', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-gate-wiring-'));
    directories.push(directory);
    let active = 'cred-a';
    const entries = () => [
      { id: 'cred-a', integrationID: 'intranet', active: active === 'cred-a', label: 'A', value: { type: 'oauth', access: 'access-a', refresh: 'refresh' } },
      { id: 'cred-b', integrationID: 'intranet', active: active === 'cred-b', label: 'B', value: { type: 'oauth', access: 'access-b', refresh: 'refresh' } },
    ];
    let gate = null;
    const failover = createLimitFailover({
      fsPromises: fs.promises,
      path,
      instanceDir: directory,
      readSettings: async () => ({ accountSwitchProviders: ['intranet'] }),
      authorizeRequest: () => true,
      broadcastUiEvent: () => {},
      openCodeClient: () => ({
        session: {
          get: async () => ({}),
          synthetic: async () => undefined,
        },
      }),
      ...createRateGateFailoverCallbacks(() => gate),
    });
    gate = createServerRateGateRuntime({
      instanceDir: directory,
      readSettings: async () => ({}),
      readPolicy: () => POLICY,
      authorizeRequest: () => true,
      isPluginSupported: async () => true,
      authSources: {
        readProviders: async () => [{ id: 'intranet', integrationID: 'intranet' }],
        readCredentialEntries: async () => entries(),
        readCredentialMap: async () => ({}),
      },
      broadcast: () => {},
    });
    const request = (sessionID) => acquireBody('intranet', { sessionID, url: 'http://gw.corp/v1/chat' });
    await expect(gate.acquire(request('s1'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-a',
      owner: true,
    });

    const decision = await failover.decide({
      sessionID: 's1',
      providerID: 'intranet',
      modelID: 'm',
      error: { type: 'provider.quota', message: 'limit', body: null },
      proposed: { retry: false },
      credentials: [{ id: 'cred-a', label: 'A' }, { id: 'cred-b', label: 'B' }],
      activeCredentialID: 'cred-a',
    });
    expect(decision).toMatchObject({ action: 'use-credential', credentialID: 'cred-b' });
    active = 'cred-b';
    expect(failover.settle(decision.ticket, true)).toBe(true);

    await expect(gate.acquire(request('s1'))).resolves.toMatchObject({
      action: 'pass',
      accountKey: 'credential:cred-b',
      owner: true,
    });
    const status = await gate.status();
    expect(status.accounts.find((account) => account.key === 'credential:cred-a')).toMatchObject({ owner: null });
    expect(status.accounts.find((account) => account.key === 'credential:cred-b')).toMatchObject({ owner: { sessionId: 's1' } });
  });
});
