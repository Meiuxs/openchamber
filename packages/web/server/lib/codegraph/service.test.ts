import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeGraphService } from './service.js';
import { codeGraphRootLockPath } from './locks.js';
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

const indexedResolution = (root: string) => async (): Promise<CodeGraphResolution> => ({
  kind: 'indexed',
  root,
  viaSubScan: false,
  source: 'direct',
});

const candidatesResolution = (base: string, roots: string[]) => async (): Promise<CodeGraphResolution> => ({
  kind: 'candidates',
  base,
  candidates: roots.map((root) => ({ path: root, relativePath: path.relative(base, root), reason: 'manifest' as const })),
});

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
    const api = path.join(directory, 'api');
    const web = path.join(directory, 'web');
    await fs.mkdir(api, { recursive: true });
    await fs.mkdir(web, { recursive: true });
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: candidatesResolution(directory, [api, web]),
    });

    const status = await service.index(directory, [api, web]);

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenNthCalledWith(1, ['init', real(api), '--yes'], expect.objectContaining({
      cwd: real(api),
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

  it('syncs an already indexed root incrementally before considering a rebuild', async () => {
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

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(['sync', real(root), '--quiet'], expect.objectContaining({ cwd: real(root) }));
    expect(status.phase).toBe('ready');
  });

  it('falls back to a backed-up rebuild when incremental sync fails', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const run = vi.fn(async (args: string[]) => (args[0] === 'sync' ? { code: 1, stderr: '' } : { code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: indexedResolution(root),
      stopDaemon: async () => 'stopped',
    });

    const status = await service.reindex(directory, root);

    expect(run).toHaveBeenNthCalledWith(1, ['sync', real(root), '--quiet'], expect.objectContaining({ cwd: real(root) }));
    expect(run).toHaveBeenNthCalledWith(2, ['init', real(root), '--yes'], expect.objectContaining({ cwd: real(root) }));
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

  it('rebuilds an existing target with a backup and init instead of destructive index', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    await fs.writeFile(path.join(root, '.codegraph', 'codegraph.db'), 'old');
    const stopDaemon = vi.fn(async () => 'stopped');
    const run = vi.fn(async (args: string[], options: { cwd: string }) => {
      if (args[0] === 'init') {
        await fs.mkdir(path.join(options.cwd, '.codegraph'), { recursive: true });
        await fs.writeFile(path.join(options.cwd, '.codegraph', 'codegraph.db'), 'new');
      }
      return { code: 0, stderr: '' };
    });
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: candidatesResolution(directory, [root]),
      stopDaemon,
    });

    const status = await service.index(directory, [root]);

    expect(stopDaemon).toHaveBeenCalledWith(real(root));
    expect(run).toHaveBeenCalledWith(['init', real(root), '--yes'], expect.objectContaining({ cwd: real(root) }));
    expect(await fs.readFile(path.join(root, '.codegraph', 'codegraph.db'), 'utf8')).toBe('new');
    const entries = await fs.readdir(root);
    expect(entries.filter((name) => name.startsWith('.codegraph-openchamber-backup-'))).toEqual([]);
    expect(status.phase).toBe('ready');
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
        if (!cleaned) return { kind: 'indexed', root, viaSubScan: false, source: 'direct' };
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

  it('echoes the caller directory spelling while storing decisions under the canonical path', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });
    const requested = process.platform === 'win32' ? directory.replace(/\\/g, '/') : `${directory}${path.sep}.`;

    const status = await service.status(requested);
    await service.setDecision(requested, 'skipped');

    expect(status.directory).toBe(requested);
    expect((await service.status(directory)).decision).toBe('skipped');
  });

  it('restores the previous index when a rebuild fails', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    const indexDirectory = path.join(root, '.codegraph');
    await markIndexed(root);
    await fs.writeFile(path.join(indexDirectory, 'codegraph.db'), 'old');
    const run = vi.fn(async (args: string[], options: { cwd: string }) => {
      if (args[0] === 'init') {
        await fs.mkdir(path.join(options.cwd, '.codegraph'), { recursive: true });
        await fs.writeFile(path.join(options.cwd, '.codegraph', 'codegraph.db'), 'partial');
      }
      return { code: 1, stderr: 'build killed midway' };
    });
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: candidatesResolution(directory, [root]),
      stopDaemon: async () => 'stopped',
    });

    const status = await service.index(directory, [root]);

    expect(status.phase).toBe('failed');
    expect(status.error).toContain('build killed midway');
    expect(await fs.readFile(path.join(indexDirectory, 'codegraph.db'), 'utf8')).toBe('old');
    await expect(fs.stat(path.join(indexDirectory, '.openchamber-incomplete'))).rejects.toThrow();
    expect((await fs.readdir(root)).filter((name) => name.startsWith('.codegraph-openchamber-backup-'))).toEqual([]);
  });

  it('removes a brand-new partial data directory when the first build fails', async () => {
    const directory = await project();
    const run = vi.fn(async (_args: string[], options: { cwd: string }) => {
      await fs.mkdir(path.join(options.cwd, '.codegraph'), { recursive: true });
      await fs.writeFile(path.join(options.cwd, '.codegraph', 'codegraph.db'), 'partial');
      return { code: null, stderr: 'CodeGraph CLI timed out after 600000 ms' };
    });
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: emptyResolution,
      stopDaemon: async () => 'no-daemon',
    });

    const status = await service.index(directory, [directory]);

    expect(status.phase).toBe('failed');
    expect(status.error).toContain('timed out');
    await expect(fs.stat(path.join(directory, '.codegraph'))).rejects.toThrow();
  });

  it('rejects concurrent operations on the same root from another directory', async () => {
    const directory = await project();
    const otherDirectory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const deferred = deferredRun();
    const run = vi.fn(() => deferred.promise);
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: indexedResolution(root),
      stopDaemon: async () => 'no-daemon',
    });

    const first = service.reindex(directory, root);
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalled();
    });
    await expect(service.reindex(otherDirectory, root)).rejects.toThrow(/already running/i);
    deferred.release();
    await first;

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reclaims a stale cross-process lock', async () => {
    const directory = await project();
    const lockDirectory = path.join(directory, 'locks');
    const root = real(directory);
    const lockPath = codeGraphRootLockPath(lockDirectory, root);
    await fs.mkdir(lockDirectory, { recursive: true });
    await fs.writeFile(lockPath, JSON.stringify({
      pid: process.pid,
      root,
      createdAt: Date.now() - 31 * 60_000,
    }));
    const run = vi.fn(async () => ({ code: 0, stderr: '' }));
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run,
      resolve: emptyResolution,
      lockDirectory,
      stopDaemon: async () => 'no-daemon',
    });

    const status = await service.index(directory, [directory]);

    expect(status.phase).toBe('ready');
    expect(run).toHaveBeenCalledTimes(1);
    await expect(fs.stat(lockPath)).rejects.toThrow();
  });

  it('keeps a user skipped decision when a background index finishes', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
      stopDaemon: async () => 'no-daemon',
    });
    await service.setDecision(directory, 'skipped');

    const status = await service.index(directory, [directory]);

    expect(status.phase).toBe('ready');
    expect(status.decision).toBe('skipped');
  });

  it('honors CODEGRAPH_DIR when cleaning up an index', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    const customDataDirectory = path.join(root, '.codegraph-win');
    await fs.mkdir(customDataDirectory, { recursive: true });
    await fs.writeFile(path.join(customDataDirectory, 'codegraph.db'), '');
    const previous = process.env.CODEGRAPH_DIR;
    process.env.CODEGRAPH_DIR = '.codegraph-win';
    try {
      const service = createCodeGraphService({
        storePath: path.join(directory, 'decisions.json'),
        runtime: null,
        run: async () => ({ code: 0, stderr: '' }),
        resolve: indexedResolution(root),
      });

      await service.cleanup(directory, root);

      await expect(fs.stat(customDataDirectory)).rejects.toThrow();
    } finally {
      if (previous === undefined) delete process.env.CODEGRAPH_DIR;
      else process.env.CODEGRAPH_DIR = previous;
    }
  });

  it('stops the project daemon before removing the index during cleanup', async () => {
    const directory = await project();
    const root = path.join(directory, 'api');
    await markIndexed(root);
    const stopDaemon = vi.fn(async () => 'stopped');
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: fakeManager(),
      run: async (_args: string[], options: { cwd: string }) => {
        await fs.rm(path.join(options.cwd, '.codegraph'), { recursive: true, force: true });
        return { code: 0, stderr: '' };
      },
      resolve: indexedResolution(root),
      stopDaemon,
    });

    await service.cleanup(directory, root);

    expect(stopDaemon).toHaveBeenCalledWith(real(root));
    await expect(fs.stat(path.join(root, '.codegraph'))).rejects.toThrow();
  });
});
