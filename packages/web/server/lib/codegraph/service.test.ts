import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeGraphService } from './service.js';
import type { CodeGraphResolution } from './contracts.js';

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
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
    });

    await service.setDecision(directory, 'skipped');

    expect(await service.status(directory)).toMatchObject({ decision: 'skipped', phase: 'idle' });
    const written = JSON.parse(await fs.readFile(storePath, 'utf8'));
    // The store keys on the real path, which differs from the mkdtemp spelling
    // on Windows (8.3 short names, drive-letter case).
    expect(Object.values(written.projects)).toEqual([
      expect.objectContaining({ decision: 'skipped' }),
    ]);
  });

  it('marks the phase failed with the process error tail when indexing fails', async () => {
    const directory = await project();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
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
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      run,
      resolve: emptyResolution,
    });

    const status = await service.index(directory, [path.join(directory, 'api'), path.join(directory, 'web')]);

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenNthCalledWith(1, ['init', path.join(directory, 'api'), '--yes'], expect.objectContaining({
      cwd: path.join(directory, 'api'),
      env: expect.objectContaining({ DO_NOT_TRACK: '1' }),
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
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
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
  });

  it('notifies on every state change', async () => {
    const directory = await project();
    const onChange = vi.fn();
    const service = createCodeGraphService({
      storePath: path.join(directory, 'decisions.json'),
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      run: async () => ({ code: 0, stderr: '' }),
      resolve: emptyResolution,
      onChange,
    });

    await service.index(directory, [directory]);

    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
