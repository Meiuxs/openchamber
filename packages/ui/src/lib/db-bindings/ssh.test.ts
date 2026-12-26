import { describe, expect, test } from 'bun:test';

import {
  parseSshProbePayload,
  probeBindingSsh,
  probeSharedSsh,
} from './ssh';
import { bindingInputOf, DEFAULT_SSH_KEY_PATH, sharedInputOf, sshInputOf, type DbBindingSpec } from './dsn';
import { requestDbOptions, requestDbRuntime, requestDbRuntimeInstall, saveDbOptionsRequest, parseDbOptionsPayload } from './api';

const specWith = (changes: Partial<DbBindingSpec> = {}): DbBindingSpec => ({
  id: null,
  alias: 'orders',
  engine: 'postgresql',
  host: 'db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  password: '',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: false,
  hasSshPassword: false,
  hasSshPassphrase: false,
  ...changes,
});

const requestOf = (capture: Array<{ url: string; method: string; body: string }>) =>
  async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    capture.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: String(init?.body ?? ''),
    });
    return Response.json({ ok: true });
  };

describe('SSH form payload', () => {
  test('key auth fills the default key path when blank and omits blank secrets', () => {
    const ssh = sshInputOf({
      host: ' jump.local ',
      port: 2222,
      user: ' ops ',
      auth: 'key',
      keyPath: ' ',
      password: 'ignored',
      passphrase: '',
      proxyJump: '',
    });
    expect(ssh).toEqual({
      host: 'jump.local',
      port: 2222,
      user: 'ops',
      auth: 'key',
      keyPath: DEFAULT_SSH_KEY_PATH,
    });
  });

  test('password auth keeps a new secret and drops a blank one', () => {
    const withSecret = sshInputOf({ host: 'jump', port: 22, user: 'ops', auth: 'password', password: 'fresh' });
    expect(withSecret).toMatchObject({ auth: 'password', password: 'fresh' });
    const blankSecret = sshInputOf({ host: 'jump', port: 22, user: 'ops', auth: 'password', password: '' });
    expect(blankSecret).toEqual({ host: 'jump', port: 22, user: 'ops', auth: 'password' });
    expect('password' in (blankSecret ?? {})).toBe(false);
  });

  test('bindingInputOf sends ssh null when disabled and the ssh object when enabled', () => {
    expect(bindingInputOf(specWith()).ssh).toBeNull();
    const enabled = bindingInputOf(specWith({
      ssh: { host: 'jump', port: 22, user: 'ops', auth: 'key', keyPath: '' },
    }));
    expect(enabled.ssh).toEqual({ host: 'jump', port: 22, user: 'ops', auth: 'key', keyPath: DEFAULT_SSH_KEY_PATH });
    const shared = sharedInputOf(specWith({
      ssh: { host: 'jump', port: 22, user: 'ops', auth: 'agent' },
    }), ['p1']);
    expect(shared.ssh).toEqual({ host: 'jump', port: 22, user: 'ops', auth: 'agent' });
  });
});

describe('SSH probe client', () => {
  test('parses success and failure payloads with layer and checks', () => {
    const ok = parseSshProbePayload(200, {
      ok: true,
      detail: 'tunnel ok',
      layer: 'db',
      checks: [{ name: 'key', ok: true, detail: 'default key' }],
    });
    expect(ok).toEqual({ ok: true, detail: 'tunnel ok', layer: 'db', checks: [{ name: 'key', ok: true, detail: 'default key' }] });

    const failed = parseSshProbePayload(400, {
      ok: false,
      kind: 'connection',
      error: 'SSH host unreachable',
      layer: 'ssh',
      checks: [{ name: 'tcp', ok: false, code: 'ECONNREFUSED' }],
    });
    expect(failed).toMatchObject({
      ok: false,
      kind: 'connection',
      error: 'SSH host unreachable',
      layer: 'ssh',
      checks: [{ name: 'tcp', ok: false, code: 'ECONNREFUSED' }],
    });

    expect(parseSshProbePayload(500, { error: 'boom' })).toMatchObject({ ok: false, error: 'boom' });
    expect(parseSshProbePayload(502, null)).toMatchObject({ ok: false, error: 'HTTP 502' });
  });

  test('project and shared probes send POST to their own route', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = requestOf(calls);
    const project = await probeBindingSsh(fetchImpl, { directory: '/work/api', bindingId: 'dbh_abc' });
    expect(project).toEqual({ ok: true });
    const shared = await probeSharedSsh(fetchImpl, 'orders');
    expect(shared).toEqual({ ok: true });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST /api/db/v2/bindings/dbh_abc/ssh-probe',
      'POST /api/db/v2/shared/orders/ssh-probe',
    ]);
  });
});

describe('database options and runtime client', () => {
  test('options round-trip includes secretStorage and reports save errors', async () => {
    expect(parseDbOptionsPayload({ ok: true, options: { defaultMaxRows: 20, exportDir: '', announceAccessPolicy: true } }))
      .toEqual({ options: { defaultMaxRows: 20, exportDir: '', announceAccessPolicy: true }, secretStorage: 'file' });
    expect(parseDbOptionsPayload({ ok: false, error: 'bad' })).toBeNull();

    const calls: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: String(init?.body ?? '') });
      if (init?.method === 'PUT') return Response.json({ ok: false, error: 'directory not writable' }, { status: 400 });
      return Response.json({ ok: true, options: { defaultMaxRows: 200, exportDir: '', announceAccessPolicy: true }, secretStorage: 'system' });
    };
    expect(await requestDbOptions(fetchImpl)).toEqual({
      options: { defaultMaxRows: 200, exportDir: '', announceAccessPolicy: true },
      secretStorage: 'system',
    });
    const saved = await saveDbOptionsRequest(fetchImpl, { defaultMaxRows: 5, exportDir: '/x', announceAccessPolicy: false });
    expect(saved).toEqual({ ok: false, error: 'directory not writable' });
    expect(calls[1]?.method).toBe('PUT');
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({ defaultMaxRows: 5, exportDir: '/x', announceAccessPolicy: false });
  });

  test('runtime install sends the mirror registry only when requested', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const state = { phase: 'idle', version: '2.2.0' } as const;
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: String(init?.body ?? '') });
      return Response.json({ ok: true, state });
    };
    expect(await requestDbRuntime(fetchImpl)).toEqual(state);
    expect(await requestDbRuntimeInstall(fetchImpl)).toEqual({ ok: true, state });
    expect(await requestDbRuntimeInstall(fetchImpl, { registry: 'npmmirror' })).toEqual({ ok: true, state });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/db/v2/runtime',
      'POST /api/db/v2/runtime/install',
      'POST /api/db/v2/runtime/install',
    ]);
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({});
    expect(JSON.parse(calls[2]?.body ?? '{}')).toEqual({ registry: 'npmmirror' });
  });
});
