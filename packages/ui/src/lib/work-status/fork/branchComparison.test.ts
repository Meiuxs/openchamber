import { describe, expect, test } from 'bun:test';

import { readBranchComparison, type BranchComparisonInput } from './branchComparison';

const comparison = (base: string | null, ahead: number | null, behind: number | null) => ({ base, ahead, behind });

describe('reading a branch comparison', () => {
  test('passes the requested base to the reader and returns its comparison', async () => {
    const seen: BranchComparisonInput[] = [];
    const value = await readBranchComparison(
      { directory: '/repo/reader-a', branch: 'feature/x', base: 'release/2.0' },
      async (input) => {
        seen.push(input);
        return comparison('release/2.0', 3, 1);
      },
    );
    expect(value).toEqual(comparison('release/2.0', 3, 1));
    expect(seen).toEqual([{ directory: '/repo/reader-a', branch: 'feature/x', base: 'release/2.0' }]);
  });

  test('shares one read between concurrent callers and reuses it while fresh', async () => {
    let reads = 0;
    const reader = async () => {
      reads += 1;
      return comparison('main', 1, 0);
    };
    const input = { directory: '/repo/reader-b', branch: 'feature/x', base: null };
    const [first, second] = await Promise.all([
      readBranchComparison(input, reader),
      readBranchComparison(input, reader),
    ]);
    const third = await readBranchComparison(input, reader);
    expect([first, second, third]).toEqual([
      comparison('main', 1, 0),
      comparison('main', 1, 0),
      comparison('main', 1, 0),
    ]);
    expect(reads).toBe(1);
  });

  test('re-reads a cached comparison when the read is forced', async () => {
    let reads = 0;
    const reader = async () => {
      reads += 1;
      return comparison('main', reads, 0);
    };
    const input = { directory: '/repo/reader-d', branch: 'feature/x', base: null };
    await readBranchComparison(input, reader);
    const refreshed = await readBranchComparison(input, reader, true);
    expect(refreshed).toEqual(comparison('main', 2, 0));
    expect(reads).toBe(2);
  });

  test('does not cache a failed read', async () => {
    let reads = 0;
    const failing = async () => {
      reads += 1;
      throw new Error('comparison failed');
    };
    const input = { directory: '/repo/reader-c', branch: 'feature/x', base: null };
    await expect(readBranchComparison(input, failing)).rejects.toThrow('comparison failed');

    const recovered = await readBranchComparison(input, async () => {
      reads += 1;
      return comparison('main', 2, 0);
    });
    expect(recovered).toEqual(comparison('main', 2, 0));
    expect(reads).toBe(2);
  });
});
