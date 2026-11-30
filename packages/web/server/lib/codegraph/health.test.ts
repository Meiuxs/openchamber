import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { directorySize, probeIndexHealth } from './health.js';
import type { HealthRun } from './health.js';

const tempDirs: string[] = [];

const makeTempDir = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-health-'));
  tempDirs.push(directory);
  return directory;
};

const writeFile = (root: string, relativePath: string, bytes: number) => {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.alloc(bytes));
};

const answer = (stdout: string, code = 0): Awaited<ReturnType<HealthRun>> => ({ code, stdout, stderr: code === 0 ? '' : 'boom' });

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('probeIndexHealth', () => {
  it('asks the CLI for status with the root as a positional argument', async () => {
    const root = makeTempDir();
    const calls: Array<{ args: string[]; root: string }> = [];

    await probeIndexHealth({
      root,
      run: async (args, cwd) => {
        calls.push({ args, root: cwd });
        return answer(JSON.stringify({ initialized: true }));
      },
    });

    expect(calls).toEqual([{ args: ['status', '--json', root], root }]);
  });

  it('parses the counts and the last index time', async () => {
    const root = makeTempDir();
    const health = await probeIndexHealth({
      root,
      now: () => 1_000,
      run: async () => answer(JSON.stringify({
        initialized: true,
        version: '1.6.7',
        fileCount: 3,
        nodeCount: 10,
        edgeCount: 4,
        lastIndexed: '2026-11-30T10:00:00.000Z',
      })),
    });

    expect(health).toMatchObject({
      probedAt: 1_000,
      initialized: true,
      indexVersion: '1.6.7',
      fileCount: 3,
      nodeCount: 10,
      edgeCount: 4,
      lastIndexed: '2026-11-30T10:00:00.000Z',
      stale: null,
      skippedFiles: [],
    });
  });

  it('reports staleness only when the CLI says so', async () => {
    const root = makeTempDir();
    const health = await probeIndexHealth({
      root,
      run: async () => answer(JSON.stringify({ initialized: true, stale: true, skippedFiles: ['huge.ts'] })),
    });

    expect(health).toMatchObject({ stale: true, skippedFiles: ['huge.ts'] });
  });

  it('reads staleness and the build version from the index object the CLI emits', async () => {
    const root = makeTempDir();
    const health = await probeIndexHealth({
      root,
      run: async () => answer(JSON.stringify({
        initialized: true,
        version: '1.6.7',
        index: { builtWithVersion: '1.6.5', reindexRecommended: true, state: 'ready' },
      })),
    });

    expect(health).toMatchObject({ indexVersion: '1.6.5', stale: true });
  });

  it('returns null for a failed command instead of claiming the index is absent', async () => {
    const root = makeTempDir();
    expect(await probeIndexHealth({
      root,
      run: async () => answer(JSON.stringify({ initialized: true }), 1),
    })).toBeNull();
  });

  it('returns null for output that is not JSON', async () => {
    const root = makeTempDir();
    expect(await probeIndexHealth({ root, run: async () => answer('not json') })).toBeNull();
  });

  it('returns null when the probe times out', async () => {
    const root = makeTempDir();
    expect(await probeIndexHealth({
      root,
      timeoutMs: 5,
      run: () => new Promise(() => {}),
    })).toBeNull();
  });

  it('sums the size of the .codegraph directory', async () => {
    const root = makeTempDir();
    writeFile(root, '.codegraph/index.db', 100);
    writeFile(root, '.codegraph/index.db-wal', 50);

    const health = await probeIndexHealth({ root, run: async () => answer(JSON.stringify({ initialized: true })) });

    expect(health?.sizeBytes).toBe(150);
  });
});

describe('directorySize', () => {
  it('adds up nested files', async () => {
    const root = makeTempDir();
    writeFile(root, 'a.db', 10);
    writeFile(root, 'nested/b.db', 20);

    expect(await directorySize(root)).toBe(30);
  });

  it('returns null for a directory that cannot be read', async () => {
    expect(await directorySize(path.join(os.tmpdir(), 'codegraph-missing-directory'))).toBeNull();
  });

  it('returns null once the entry budget is exceeded', async () => {
    const root = makeTempDir();
    writeFile(root, 'a.db', 10);
    writeFile(root, 'b.db', 10);
    writeFile(root, 'c.db', 10);

    expect(await directorySize(root, { maxEntries: 2 })).toBeNull();
    expect(await directorySize(root, { maxEntries: 10 })).toBe(30);
  });
});
