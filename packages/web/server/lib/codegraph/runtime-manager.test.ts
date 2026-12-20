import { describe, expect, it } from 'vitest';

import { createCodeGraphRuntimeManager } from './runtime-manager.js';
import type { CodeGraphRuntimeManagerDeps } from './runtime-manager.js';
import type { CodeGraphRuntime } from './provider.js';
import type { NodeRuntime } from './contracts.js';

const runtime: CodeGraphRuntime = {
  nodeBinary: '/usr/bin/node',
  cliPath: '/opt/codegraph/cli.js',
  source: 'managed',
  installRoot: '/opt/codegraph',
};

const hostNode: NodeRuntime = { binary: '/usr/bin/node', version: '24.19.0', source: 'host', supported: true };

const registry = { url: 'https://registry.example/', source: 'policy' as const, required: true };

const managerFor = (overrides: {
  resolve?: () => CodeGraphRuntime | null;
  now?: () => number;
  ttlMs?: number;
  probeVersion?: () => Promise<string | null>;
} = {}) => {
  let probes = 0;
  const deps: CodeGraphRuntimeManagerDeps = {
    resolve: overrides.resolve ?? (() => runtime),
    resolveNode: () => hostNode,
    probeVersion: overrides.probeVersion ?? (async () => {
      probes += 1;
      return '1.6.0';
    }),
    registry: () => registry,
  };
  if (overrides.now) deps.now = overrides.now;
  if (overrides.ttlMs !== undefined) deps.ttlMs = overrides.ttlMs;
  const manager = createCodeGraphRuntimeManager(deps);
  return { manager, probes: () => probes };
};

describe('createCodeGraphRuntimeManager', () => {
  it('describes the resolved runtime, its version and node', async () => {
    const { manager } = managerFor();

    expect(await manager.refresh()).toEqual({
      found: true,
      source: 'managed',
      version: '1.6.0',
      minVersion: '1.6.3',
      recommendedVersion: '1.6.7',
      outdated: true,
      node: hostNode,
      registry,
    });
    expect(manager.runtime()).toMatchObject({ cliPath: runtime.cliPath, nodeBinary: '/usr/bin/node' });
  });

  it('exposes the resolved CLI before the version probe finishes', async () => {
    let release = () => {};
    const { manager } = managerFor({
      probeVersion: () => new Promise<string | null>((resolveProbe) => {
        release = () => resolveProbe('1.6.7');
      }),
    });

    const pending = manager.refresh();
    expect(manager.runtime()).toMatchObject({ cliPath: runtime.cliPath, nodeBinary: '/usr/bin/node' });
    release();
    await pending;
  });

  it('does not probe again inside the ttl', async () => {
    let now = 1_000;
    const { manager, probes } = managerFor({ now: () => now, ttlMs: 60_000 });

    await manager.refresh();
    now += 30_000;
    await manager.refresh();

    expect(probes()).toBe(1);
  });

  it('expires the default cache after thirty seconds', async () => {
    let now = 1_000;
    const { manager, probes } = managerFor({ now: () => now });

    await manager.refresh();
    now += 29_000;
    await manager.refresh();
    expect(probes()).toBe(1);
    now += 2_000;
    await manager.refresh();

    expect(probes()).toBe(2);
  });

  it('probes again after invalidate', async () => {
    const { manager, probes } = managerFor();

    await manager.refresh();
    manager.invalidate();
    await manager.refresh();

    expect(probes()).toBe(2);
  });

  it('keeps found true and version null when the version probe fails', async () => {
    const { manager } = managerFor({ probeVersion: async () => { throw new Error('boom'); } });

    expect(await manager.refresh()).toMatchObject({ found: true, version: null, outdated: false });
  });

  it('reports no runtime without losing the node information', async () => {
    const manager = createCodeGraphRuntimeManager({
      resolve: () => null,
      resolveNode: () => hostNode,
      probeVersion: async () => null,
      registry: () => registry,
    });

    expect(await manager.refresh()).toMatchObject({ found: false, source: null, version: null, node: hostNode });
    expect(manager.runtime()).toBeNull();
  });

  it('reports the configured install version as the recommended one', async () => {
    const manager = createCodeGraphRuntimeManager({
      resolve: () => runtime,
      resolveNode: () => hostNode,
      probeVersion: async () => '1.6.6',
      registry: () => registry,
      recommendedVersion: () => '1.6.6',
    });

    expect(await manager.refresh()).toMatchObject({ recommendedVersion: '1.6.6' });
  });

  it('reports a user MCP conflict and notifies when it appears', async () => {
    let conflict = false;
    const manager = createCodeGraphRuntimeManager({
      resolve: () => runtime,
      resolveNode: () => hostNode,
      probeVersion: async () => '1.6.7',
      registry: () => registry,
      userMcpConflict: async () => conflict,
    });
    let notifications = 0;
    const first = await manager.refresh();
    expect(first.userMcpConflict).toBeUndefined();
    manager.subscribe(() => { notifications += 1; });

    conflict = true;
    manager.invalidate();
    expect((await manager.refresh()).userMcpConflict).toBe(true);
    expect(notifications).toBe(1);
  });

  it('notifies subscribers only when the runtime meaningfully changes', async () => {
    let resolved: CodeGraphRuntime | null = null;
    const manager = createCodeGraphRuntimeManager({
      resolve: () => resolved,
      resolveNode: () => hostNode,
      probeVersion: async () => '1.6.7',
      registry: () => registry,
    });
    let notifications = 0;
    await manager.refresh();
    manager.subscribe(() => { notifications += 1; });

    resolved = runtime;
    manager.invalidate();
    await manager.refresh();
    manager.invalidate();
    await manager.refresh();

    expect(notifications).toBe(1);
  });
});
