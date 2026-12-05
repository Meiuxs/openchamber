import { describe, expect, it, vi } from 'vitest';
import { createRecordWriter, MAX_CACHED_REVIEW_DIFFS } from './record-writer.js';

const run = (overrides = {}) => ({
  origin: 'https://gitlab.example.com',
  projectId: 42,
  iid: 17,
  projectPath: 'group/repo',
  targetBranch: 'main',
  kind: 'bug',
  phase: 'verifying',
  worktreePath: 'D:/worktrees/issue-17',
  updatedAt: '2026-12-05T09:00:00.000Z',
  ...overrides,
});

const workspace = () => ({
  diffSince: vi.fn(async () => 'diff --git a/src/a.ts b/src/a.ts\n'),
  describeChanges: vi.fn(async () => null),
});

describe('createRecordWriter', () => {
  it('reuses the rendered diff until the run changes', async () => {
    const ws = workspace();
    const writeRecord = vi.fn(async () => ({ path: '/record/issue-17.md', written: true }));
    const writer = createRecordWriter({ workspace: ws, writeRecord, warn: vi.fn() });
    const context = { primaryRemote: 'origin' };

    await writer(run(), context, 'D:/artifacts');
    await writer(run(), context, 'D:/artifacts');

    expect(ws.diffSince).toHaveBeenCalledTimes(1);
    expect(writeRecord).toHaveBeenCalledTimes(2);
    expect(writeRecord.mock.calls[1][0]).toMatchObject({ artifactRoot: 'D:/artifacts' });
    expect(writeRecord.mock.calls[1][0].diff).toContain('# GitLab issue #17 review diff');

    await writer(run({ updatedAt: '2026-12-05T09:05:00.000Z' }), context, 'D:/artifacts');
    expect(ws.diffSince).toHaveBeenCalledTimes(2);
  });

  it('drops the cached diff once the worktree is gone', async () => {
    const ws = workspace();
    const writeRecord = vi.fn(async () => ({ path: '/record/issue-17.md', written: true }));
    const writer = createRecordWriter({ workspace: ws, writeRecord, warn: vi.fn() });
    const context = { primaryRemote: 'origin' };

    await writer(run(), context, 'D:/artifacts');
    await writer(run({ worktreePath: null }), context, 'D:/artifacts');
    await writer(run(), context, 'D:/artifacts');

    expect(ws.diffSince).toHaveBeenCalledTimes(2);
    expect(writeRecord.mock.calls[1][0].diff).toBeNull();
  });

  it('writes the note without a diff when no project context is available', async () => {
    const ws = workspace();
    const writeRecord = vi.fn(async () => ({ path: '/record/issue-17.md', written: true }));
    const writer = createRecordWriter({ workspace: ws, writeRecord, warn: vi.fn() });

    await writer(run(), undefined, 'D:/artifacts');

    expect(ws.diffSince).not.toHaveBeenCalled();
    expect(writeRecord.mock.calls[0][0]).toMatchObject({ artifactRoot: 'D:/artifacts', diff: null });
  });

  it('bounds the diff cache and recaptures an evicted run', async () => {
    const ws = workspace();
    const writer = createRecordWriter({
      workspace: ws,
      writeRecord: vi.fn(async () => ({ path: '/record/issue.md', written: true })),
      warn: vi.fn(),
    });
    const context = { primaryRemote: 'origin' };
    const first = run();

    await writer(first, context, 'D:/artifacts');
    for (let offset = 0; offset < MAX_CACHED_REVIEW_DIFFS; offset += 1) {
      const iid = 100 + offset;
      await writer(run({ iid, worktreePath: `D:/worktrees/issue-${iid}` }), context, 'D:/artifacts');
    }
    expect(ws.diffSince).toHaveBeenCalledTimes(MAX_CACHED_REVIEW_DIFFS + 1);

    await writer(first, context, 'D:/artifacts');
    expect(ws.diffSince).toHaveBeenCalledTimes(MAX_CACHED_REVIEW_DIFFS + 2);
  });
});
