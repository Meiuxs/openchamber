import { describe, expect, it } from 'vitest';

import { stashFileCounts } from './git-stash-files.js';

describe('stash file counts on Git 2.20', () => {
  it('counts tracked and untracked names without --include-untracked', async () => {
    const calls: string[][] = [];
    const read = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'stash') return 'a.txt\nb.txt\n';
      if (args[0] === 'ls-tree') return 'b.txt\nnew.txt\n';
      return '';
    };

    await expect(stashFileCounts(read, ['stash@{0}'])).resolves.toEqual({ 'stash@{0}': 3 });
    expect(calls).toEqual([
      ['stash', 'show', '--name-only', 'stash@{0}'],
      ['ls-tree', '-r', '--name-only', 'stash@{0}^3'],
    ]);
    expect(calls.flat().join(' ')).not.toContain('--include-untracked');
  });

  it('deduplicates refs and skips empty entries', async () => {
    const calls: string[][] = [];
    const read = async (args: string[]) => {
      calls.push(args);
      return 'a.txt\n';
    };

    const counts = await stashFileCounts(read, ['stash@{0}', 'stash@{0}', ' ', null, 0, 'stash@{1}']);

    expect(counts).toEqual({ 'stash@{0}': 1, 'stash@{1}': 1 });
    expect(calls.filter((args) => args[0] === 'stash')).toHaveLength(2);
  });

  it('keeps tracked files when a stash has no untracked tree', async () => {
    const read = async (args: string[]) => {
      if (args[0] === 'ls-tree') throw new Error('fatal: not a tree object');
      return 'tracked.txt\n';
    };

    await expect(stashFileCounts(read, ['stash@{0}'])).resolves.toEqual({ 'stash@{0}': 1 });
  });
});
