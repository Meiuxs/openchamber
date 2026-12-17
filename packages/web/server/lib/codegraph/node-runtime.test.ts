import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveNodeRuntime } from './node-runtime.js';
import type { NodeRuntimeInput } from './node-runtime.js';

const base = {
  execPath: '/usr/bin/node',
  env: {},
  platform: 'linux',
  isBun: false,
  isElectron: false,
  codegraphRoots: [],
  probeVersion: () => '24.19.0',
} satisfies NodeRuntimeInput;

describe('resolveNodeRuntime', () => {
  it('uses a supported host Node directly', () => {
    expect(resolveNodeRuntime(base)).toEqual({
      binary: '/usr/bin/node',
      version: '24.19.0',
      source: 'host',
      supported: true,
    });
  });

  it('falls back to a Node shipped beside CodeGraph when the host is too new', () => {
    const bundled = path.join('/opt/codegraph', 'current', 'node');
    const versions = new Map([
      ['/usr/bin/node', '26.1.0'],
      [bundled, '22.14.0'],
    ]);
    expect(resolveNodeRuntime({
      ...base,
      codegraphRoots: ['/opt/codegraph'],
      probeVersion: (binary) => versions.get(binary) ?? null,
    })).toEqual({
      binary: bundled,
      version: '22.14.0',
      source: 'codegraph-bundled',
      supported: true,
    });
  });

  it('finds the Node shipped inside the npm platform package', () => {
    const prefix = '/opt/cg/versions/1.6.7';
    const bundled = path.join(prefix, 'node_modules', '@colbymchenry', 'codegraph', 'node_modules', '@colbymchenry', 'codegraph-linux-x64', 'node');
    const versions = new Map([
      ['/usr/bin/node', '26.1.0'],
      [bundled, '22.14.0'],
    ]);
    expect(resolveNodeRuntime({
      ...base,
      codegraphRoots: [prefix],
      probeVersion: (binary) => versions.get(binary) ?? null,
    })).toEqual({
      binary: bundled,
      version: '22.14.0',
      source: 'codegraph-bundled',
      supported: true,
    });
  });

  it('runs the host Electron binary as Node when Electron probes itself', () => {
    const seen: Array<{ binary: string; env: NodeJS.ProcessEnv }> = [];
    resolveNodeRuntime({
      ...base,
      isElectron: true,
      probeVersion: (binary, env) => {
        seen.push({ binary, env });
        return '24.0.0';
      },
    });

    expect(seen[0]?.binary).toBe('/usr/bin/node');
    expect(seen[0]?.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('never hands bun to CodeGraph', () => {
    const seen: string[] = [];
    expect(resolveNodeRuntime({
      ...base,
      execPath: '/home/user/.bun/bin/bun',
      isBun: true,
      probeVersion: (binary) => {
        seen.push(binary);
        return '24.19.0';
      },
    })).toEqual({ binary: 'node', version: '24.19.0', source: 'host-node', supported: true });
    expect(seen).toContain('node');
  });

  it('keeps an unsupported host when CodeGraph ships no Node of its own', () => {
    expect(resolveNodeRuntime({ ...base, probeVersion: () => '26.1.0' })).toEqual({
      binary: '/usr/bin/node',
      version: '26.1.0',
      source: 'host',
      supported: false,
    });
  });

  it('honours an explicit node override', () => {
    expect(resolveNodeRuntime({
      ...base,
      env: { OPENCHAMBER_NODE_BINARY: ' /opt/node22/bin/node ' },
      probeVersion: (binary) => (binary === '/opt/node22/bin/node' ? '22.14.0' : null),
    })).toEqual({ binary: '/opt/node22/bin/node', version: '22.14.0', source: 'override', supported: true });
  });
});
