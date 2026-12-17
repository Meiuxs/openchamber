import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeGraphService } from './service.js';
import type { CodeGraphResolution, CodeGraphRuntimeInfo, CodeGraphIndexHealth } from './contracts.js';
import type { CodeGraphRuntimeManager } from './runtime-manager.js';
import type { CodeGraphRuntime } from './provider.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const project = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-service-'));
  temporaryDirectories.push(directory);
  return directory;
};

const emptyResolution = async (directory: string): Promise<CodeGraphResolution> => ({ kind: 'empty', base: directory, eligible: false });

const real = (target: string) => realpathSync.native(target);

const markIndexed = async (root: string) => {
  await fs.mkdir(path.join(root, '.codegraph'), { recursive: true });
  await fs.writeFile(path.join(root, '.codegraph', 'codegraph.db'), '');
};

const indexedResolution = (root: string) => async (): Promise<CodeGraphResolution> => ({ kind: 'indexed', root, viaSubScan: false });

const runtimeInfo: CodeGraphRuntimeInfo = {
  found: true,
  source: 'managed',
  version: '1.6.7',
  minVersion: '1.6.3',
  recommendedVersion: '1.6.7',
  outdated: false,
  node: { binary: '/n', version: '24.19.0', source: 'host', supported: true },
  registry: { url: null, source: 'default', required: false },
};

const runtime: CodeGraphRuntime = { nodeBinary: '/n', cliPath: '/p/cli.js', source: 'managed', installRoot: '/p' };

const fakeManager = (info: CodeGraphRuntimeInfo | null = runtimeInfo): CodeGraphRuntimeManager => ({
  current: () => info ?? runtimeInfo,
  runtime: () => (info ? runtime : null),
  refresh: async () => info ?? { ...runtimeInfo, found: false, source: null, version: null, outdated: false },
  invalidate: () => {},
  subscribe: () => () => {},
});

const health = (overrides: Partial<CodeGraphIndexHealth> = {}): CodeGraphIndexHealth => ({
  probedAt: 1_000,
  initialized: true,
  indexVersion: '1.6.7',
  stale: false,
  fileCount: 4,
  nodeCount: 20,
  edgeCount: 8,
  lastIndexed: '2026-11-30T10:00:00.000Z',
  skippedFiles: [],
  sizeBytes: 1024,
  ...overrides,
});

type DeferredRun = { promise: Promise<{ code: number | null; stderr: string }>; release: () => void };

const deferredRun = (): DeferredRun => {
  let release = () => {};
  const promise = new Promise<{ code: number | null; stderr: string }>((resolveRun) => {
    release = () => resolveRun({ code: 0, stderr: '' });
  });
  return { promise, release: () => release() };
};

describe('createCodeGraphService', () => {
  it('persists a skipped decision and reports it in status', async () => {
    const directory = await project();
    const storePath = path.join(directory, 'codegraph-decisions.json');
    const service = createCodeGraphService({
      storePath,
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });

    await service.setDecision(directory, 'skipped');

    expect(await service.status(directory)).toMatchObject({ decision: 'skipped', phase: 'idle', runtime: runtimeInfo });
    const written = JSON.parse(await fs.readFile(storePath, 'utf8'));
    expect(Object.values(written.projects)).toEqual([
      expect.objectContaining({ decision: 'skipped' }),
    ]);
  });

  it('returns status before the health probe finishes and reports it afterwards', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    const deferred = (() => {
      let releaseHealth = (_value: CodeGraphIndexHealth | null) => {};
      const promise = new Promise<CodeGraphIndexHealth | null>((resolveHealth) => {
        releaseHealth = resolveHealth;
      });
      return { promise, release: (value: CodeGraphIndexHealth | null) => releaseHealth(value) };
    })();
    const onChange = vi.fn();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: indexedResolution(root),
      probeHealth: () => deferred.promise,
      onChange,
    });

    const first = await service.status(directory);
    expect(first).toMatchObject({ health: null, healthProbing: true, runtime: runtimeInfo });

    deferred.release(health());
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
    expect(await service.status(directory)).toMatchObject({ health: health(), healthProbing: false });
  });

  it('keeps the last health reading when a later probe fails', async () => {
    const directory = await project();
    let now = 1_000;
    let fail = false;
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: indexedResolution(path.join(directory, 'api')),
      probeHealth: async () => (fail ? null : health()),
      now: () => now,
      healthTtlMs: 1_000,
    });

    await service.status(directory);
    await vi.waitFor(async () => {
      expect((await service.status(directory)).healthProbing).toBe(false);
    });

    now += 5_000;
    fail = true;
    await service.status(directory);
    await vi.waitFor(async () => {
      expect((await service.status(directory)).healthProbing).toBe(false);
    });

    expect((await service.status(directory)).health).toEqual(health());
  });

  it('does not report a failed health probe as a missing index', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: indexedResolution(path.join(directory, 'api')),
      probeHealth: async () => null,
    });

    await service.status(directory);
    await vi.waitFor(async () => {
      expect((await service.status(directory)).healthProbing).toBe(false);
    });

    const status = await service.status(directory);
    expect(status.health).toBeNull();
    expect(status.resolution).toMatchObject({ kind: 'indexed' });
  });

  it('marks the phase failed with the process error tail when indexing fails', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: null, stderr: 'boom: kernel missing' }),
      resolve: emptyResolution,
    });

    const status = await service.index(directory, [directory]);

    expect(status.phase).toBe('failed');
    expect(status.error).toContain('boom');
  });

  it('runs init per target with telemetry disabled', async () => {
    const directory = await project();
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: emptyResolution,
    });

    const status = await service.index(directory, [path.join(directory, 'api'), path.join(directory, 'web')]);

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenNthCalledWith(1, ['init', path.join(directory, 'api'), '--yes'], expect.objectContaining({
      cwd: path.join(directory, 'api'),
      env: expect.objectContaining({ DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' }),
    }));
    expect(status.phase).toBe('ready');
    expect(status.decision).toBe('indexed');
  });

  it('does not start a second run while one is in flight', async () => {
    const directory = await project();
    const deferred = deferredRun();
    const run = vi.fn(() => deferred.promise);
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: emptyResolution,
    });

    const first = service.index(directory, [directory]);
    const second = service.index(directory, [directory]);
    await Promise.resolve();
    deferred.release();
    await Promise.all([first, second]);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fails fast when no CodeGraph CLI was found', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: null,
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });

    const status = await service.index(directory, [directory]);

    expect(status.phase).toBe('failed');
    expect(status.error).toMatch(/CLI/i);
    expect(status.runtime).toBeNull();
  });

  it('reindexes an already indexed root', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: indexedResolution(root),
    });

    const status = await service.reindex(directory, root);

    expect(run).toHaveBeenCalledWith(['index', real(root)], expect.objectContaining({ cwd: real(root) }));
    expect(status.phase).toBe('ready');
  });

  it('initializes a candidate root that was not indexed yet', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: async () => ({
        kind: 'candidates',
        base: directory,
        candidates: [{ path: root, relativePath: 'api', reason: 'manifest' }],
      }),
    });

    await service.reindex(directory, root);

    expect(run).toHaveBeenCalledWith(['init', path.resolve(root), '--yes'], expect.objectContaining({ cwd: path.resolve(root) }));
  });

  it('refuses to reindex a root that is not part of the project', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });

    await expect(service.reindex(directory, path.join(directory, 'elsewhere'))).rejects.toThrow(/project/i);
  });

  it('reindexes an existing target instead of reporting init as success', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: emptyResolution,
    });

    await service.index(directory, [root]);

    expect(run).toHaveBeenCalledWith(['index', root], expect.objectContaining({ cwd: root }));
  });

  it('cleans an index with uninit and falls back to removing the directory', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    const indexDirectory = path.join(root, '.codegraph');
    await markIndexed(root);
    const run = vi.fn(async () => ({ code: 1, stderr: 'unknown command: uninit' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: indexedResolution(root),
    });

    const status = await service.cleanup(directory, root);

    expect(run).toHaveBeenCalledWith(['uninit', real(root), '--force'], expect.objectContaining({ cwd: real(root) }));
    await expect(fs.stat(indexDirectory)).rejects.toThrow();
    expect(status.phase).toBe('idle');
  });

  it('suppresses auto indexing after cleanup until the user builds the index again', async () => {
    const directory = await project();
    await fs.mkdir(path.join(directory, '.git'), { recursive: true });
    await markIndexed(directory);
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 1, stderr: 'unknown command: uninit' }),
      probeHealth: async () => null,
    });
    await service.setDecision(directory, 'indexed');

    await service.cleanup(directory, directory);

    expect(await service.status(directory)).toMatchObject({ phase: 'idle', decision: 'dismissed', error: null });
  });

  it('clears the decision when cleanup leaves candidate subprojects', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    let cleaned = false;
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => {
        cleaned = true;
        return { code: 0, stderr: '' };
      },
      resolve: async () => {
        if (!cleaned) return { kind: 'indexed', root, viaSubScan: false };
        return { kind: 'candidates', base: directory, candidates: [{ path: root, relativePath: 'api', reason: 'manifest' }] };
      },
    });
    await markIndexed(root);
    await service.setDecision(directory, 'indexed');

    await service.cleanup(directory, root);

    expect(await service.status(directory)).toMatchObject({ decision: null });
  });

  it('refuses to clean a root without a .codegraph directory', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await fs.mkdir(root, { recursive: true });
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: indexedResolution(root),
    });

    await expect(service.cleanup(directory, root)).rejects.toThrow(/index/i);
  });

  it('cleans an index without a CLI by removing the index directory', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: null,
      run: async () => ({ code: 0, stderr: '' }),
      resolve: indexedResolution(root),
    });

    const status = await service.cleanup(directory, root);

    await expect(fs.stat(path.join(root, '.codegraph'))).rejects.toThrow();
    expect(status.phase).toBe('idle');
  });

  it('explains an unsupported Node runtime instead of running the CLI', async () => {
    const directory = await project();
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const unsupported: CodeGraphRuntimeManager = {
      current: () => ({ ...runtimeInfo, node: { binary: '/n', version: '26.0.0', source: 'host', supported: false } }),
      runtime: () => runtime,
      refresh: async () => ({ ...runtimeInfo, node: { binary: '/n', version: '26.0.0', source: 'host', supported: false } }),
      invalidate: () => {},
      subscribe: () => () => {},
    };
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: unsupported,
      run,
      resolve: emptyResolution,
    });

    const status = await service.index(directory, [directory]);

    expect(run).not.toHaveBeenCalled();
    expect(status.phase).toBe('failed');
    expect(status.error).toMatch(/Node\.js 20–24/);
  });

  it('clears a no-cli failure once a runtime appears', async () => {
    const directory = await project();
    let found = false;
    const manager: CodeGraphRuntimeManager = {
      current: () => runtimeInfo,
      runtime: () => (found ? runtime : null),
      refresh: async () => (found ? runtimeInfo : { ...runtimeInfo, found: false, source: null, version: null, outdated: false }),
      invalidate: () => {},
      subscribe: () => () => {},
    };
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: manager,
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });

    expect((await service.index(directory, [directory])).phase).toBe('failed');
    found = true;

    expect(await service.status(directory)).toMatchObject({ phase: 'idle', error: null });
  });

  it('notifies on every state change', async () => {
    const directory = await project();
    const onChange = vi.fn();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
      onChange,
    });

    await service.index(directory, [directory]);

    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
