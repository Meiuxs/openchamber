import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { useCodeGraphStore } from './useCodeGraphStore';
import { dispatchCodeGraphRuntimeEvent } from '../lib/codegraph/events';
import type { CodeGraphRuntimeEvent } from '../lib/codegraph/events';
import type { CodeGraphRuntimePayload, CodeGraphStatus } from '../lib/codegraph/types';

const status: CodeGraphStatus = {
  directory: '/project',
  resolution: { kind: 'empty', base: '/project', eligible: false },
  phase: 'idle',
  decision: null,
  error: null,
  health: null,
  healthProbing: false,
};

const payload: CodeGraphRuntimePayload = {
  runtime: {
    found: true,
    source: 'managed',
    version: '1.6.7',
    minVersion: '1.6.3',
    recommendedVersion: '1.6.7',
    outdated: false,
    node: { binary: '/n', version: '24.19.0', source: 'host', supported: true },
    registry: { url: 'https://mirror/', source: 'policy', required: true },
  },
  install: {
    state: 'installing',
    jobId: 'job-1',
    version: '1.6.7',
    startedAt: 1,
    finishedAt: null,
    error: null,
    lines: [],
  },
  npm: { found: true, command: 'npm' },
  managed: { activeVersion: '1.6.7', versions: [{ version: '1.6.7', sizeBytes: 10 }] },
  policy: { enterpriseMode: true, installAllowed: true, reason: null },
};

const calls: Array<{ url: string; init?: RequestInit }> = [];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  calls.length = 0;
  useCodeGraphStore.setState({
    statusByDirectory: {},
    runtime: null,
    install: null,
    npm: null,
    managed: null,
    policy: null,
  });
  // SAFETY: the stub accepts what the store passes and answers a Response; the rest of the fetch surface is unused here.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('code graph store', () => {
  test('merges a runtime event into the store', () => {
    useCodeGraphStore.getState().applyRuntimeEvent(payload);

    const state = useCodeGraphStore.getState();
    expect(state.runtime?.version).toBe('1.6.7');
    expect(state.install?.state).toBe('installing');
    expect(state.npm?.found).toBe(true);
    expect(state.managed?.activeVersion).toBe('1.6.7');
    expect(state.policy?.installAllowed).toBe(true);
  });

  test('dispatches only the runtime envelope', () => {
    const emitted: CodeGraphRuntimePayload[] = [];
    const emit = (event: CodeGraphRuntimeEvent) => emitted.push(event.payload);

    expect(dispatchCodeGraphRuntimeEvent({ type: 'openchamber:codegraph-status', properties: {} }, emit)).toBe(false);
    expect(dispatchCodeGraphRuntimeEvent({ type: 'openchamber:codegraph-runtime', properties: payload }, emit)).toBe(true);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.runtime.found).toBe(true);
  });

  test('posts reindex with the explicit root', async () => {
    // SAFETY: the stub accepts what the store passes and answers a Response; the rest of the fetch surface is unused here.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify(status), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    await useCodeGraphStore.getState().reindex('/project', '/project/api');

    expect(calls[0]?.url).toContain('/api/codegraph/reindex');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ directory: '/project', root: '/project/api' });
  });

  test('posts cleanup with an explicit confirmation', async () => {
    await useCodeGraphStore.getState().cleanup('/project', '/project/api');

    expect(calls[0]?.url).toContain('/api/codegraph/cleanup');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ directory: '/project', root: '/project/api', confirm: true });
  });

  test('posts an install and then refreshes the runtime payload', async () => {
    await useCodeGraphStore.getState().startInstall('1.6.7');

    expect(calls[0]?.url).toContain('/api/codegraph/install');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ version: '1.6.7' });
    expect(calls[1]?.url).toContain('/api/codegraph/runtime');
  });

  test('posts a cancel', async () => {
    await useCodeGraphStore.getState().cancelInstall();

    expect(calls[0]?.url).toContain('/api/codegraph/install/cancel');
  });

  test('keeps the status fields the server adds', () => {
    useCodeGraphStore.getState().applyStatus({ ...status, healthProbing: true });

    expect(useCodeGraphStore.getState().statusByDirectory['/project']?.healthProbing).toBe(true);
  });

  test('records a failed action instead of leaving a rejection', async () => {
    // SAFETY: the stub returns a failed Response; the store only reads status.
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 400, headers: { 'content-type': 'application/json' } })) as typeof fetch;

    await useCodeGraphStore.getState().reindex('/project', '/project');

    expect(useCodeGraphStore.getState().actionError).toContain('nope');
    expect(useCodeGraphStore.getState().actionError).toContain('400');
  });

  test('refreshes cached project status when the runtime changes', async () => {
    useCodeGraphStore.setState({ statusByDirectory: { '/project': status } });
    const requested: string[] = [];
    // SAFETY: the stub distinguishes status responses from the runtime payload.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      const body = url.includes('/status') ? { ...status, phase: 'ready' } : payload;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    useCodeGraphStore.getState().applyRuntimeEvent(payload);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(requested.some((url) => url.includes('/api/codegraph/status'))).toBe(true);
    expect(useCodeGraphStore.getState().statusByDirectory['/project']?.phase).toBe('ready');
  });
});
