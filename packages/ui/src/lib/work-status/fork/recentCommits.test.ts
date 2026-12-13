import { describe, expect, test } from 'bun:test';

import type { GitLogEntry } from '@/lib/api/types';
import { readRecentCommits } from './recentCommits';

const entry = (hash: string): GitLogEntry => ({
  hash,
  date: '2026-12-01T10:00:00Z',
  message: `Commit ${hash}`,
  refs: '',
  body: '',
  author_name: 'Ada',
  author_email: 'ada@example.test',
  filesChanged: 1,
  insertions: 1,
  deletions: 0,
  parents: [],
});

describe('reading recent commits', () => {
  test('asks the reader for the limit and returns its entries', async () => {
    const limits: number[] = [];
    const entries = await readRecentCommits('/repo/commits-a', 'main', 5, false, async (_directory, limit) => {
      limits.push(limit);
      return [entry('a'), entry('b')];
    });
    expect(limits).toEqual([5]);
    expect(entries.map((item) => item.hash)).toEqual(['a', 'b']);
  });

  test('reuses a fresh read and forces a new one after a Git hint', async () => {
    let reads = 0;
    const reader = async () => {
      reads += 1;
      return [entry('c')];
    };
    await readRecentCommits('/repo/commits-b', 'main', 5, false, reader);
    await readRecentCommits('/repo/commits-b', 'main', 5, false, reader);
    expect(reads).toBe(1);

    await readRecentCommits('/repo/commits-b', 'main', 5, true, reader);
    expect(reads).toBe(2);
  });

  test('keys the cache by branch', async () => {
    let reads = 0;
    const reader = async () => {
      reads += 1;
      return [entry(`hash-${reads}`)];
    };
    await readRecentCommits('/repo/commits-c', 'main', 5, false, reader);
    const otherBranch = await readRecentCommits('/repo/commits-c', 'feature', 5, false, reader);
    expect(reads).toBe(2);
    expect(otherBranch.map((item) => item.hash)).toEqual(['hash-2']);
  });

  test('does not cache a failed read', async () => {
    const failing = async () => {
      throw new Error('git log failed');
    };
    await expect(readRecentCommits('/repo/commits-d', 'main', 5, false, failing))
      .rejects.toThrow('git log failed');
    const entries = await readRecentCommits('/repo/commits-d', 'main', 5, false, async () => [entry('e')]);
    expect(entries.map((item) => item.hash)).toEqual(['e']);
  });
});
