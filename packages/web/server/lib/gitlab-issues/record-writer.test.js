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
  run: vi.fn(async () => ({ code: 0, stdout: '.git/info/exclude', stderr: '' })),
  diffSince: vi.fn(async () => 'diff --git a/src/a.ts b/src/a.ts\n'),
  describeChanges: vi.fn(async () => null),
});

describe('createRecordWriter', () => {
  it('reuses the checkout exclude path and the diff until the run changes', async () => {
    const ws = workspace();
    const writeRecord = vi.fn(async () => ({ path: '/record/issue-17.md', written: true }));
    const writer = createRecordWriter({ workspace: ws, writeRecord, warn: vi.fn() });
    const context = { primaryRemote: 'origin' };

    await writer(run(), 'D:/checkout', context);
    await writer(run(), 'D:/checkout', context);

    expect(ws.run).toHaveBeenCalledTimes(1);
    expect(ws.diffSince).toHaveBeenCalledTimes(1);
    expect(writeRecord).toHaveBeenCalledTimes(2);
    expect(writeRecord.mock.calls[1][0].diff).toContain('# GitLab issue #17 review diff');

    await writer(run({ updatedAt: '2026-12-05T09:05:00.000Z' }), 'D:/checkout', context);
    expect(ws.diffSince).toHaveBeenCalledTimes(2);
  });

  it('drops the cached diff once the worktree is gone', async () => {
    const ws = workspace();
    const writeRecord = vi.fn(async () => ({ path: '/record/issue-17.md', written: true }));
    const writer = createRecordWriter({ workspace: ws, writeRecord, warn: vi.fn() });
    const context = { primaryRemote: 'origin' };

    await writer(run(), 'D:/checkout', context);
    await writer(run({ worktreePath: null }), 'D:/checkout', context);
    await writer(run(), 'D:/checkout', context);

    expect(ws.diffSince).toHaveBeenCalledTimes(2);
    expect(writeRecord.mock.calls[1][0].diff).toBeNull();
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

    await writer(first, 'D:/checkout', context);
    for (let offset = 0; offset < MAX_CACHED_REVIEW_DIFFS; offset += 1) {
      const iid = 100 + offset;
      await writer(run({ iid, worktreePath: `D:/worktrees/issue-${iid}` }), 'D:/checkout', context);
    }
    expect(ws.diffSince).toHaveBeenCalledTimes(MAX_CACHED_REVIEW_DIFFS + 1);

    await writer(first, 'D:/checkout', context);
    expect(ws.diffSince).toHaveBeenCalledTimes(MAX_CACHED_REVIEW_DIFFS + 2);
  });
});
