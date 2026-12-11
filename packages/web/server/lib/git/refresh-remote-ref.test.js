import { describe, expect, it } from 'vitest';

import { createRemoteRefRefresher } from './refresh-remote-ref.js';

const refresherWith = (runGitCommand) => {
  let oid = 'a'.repeat(40);
  const calls = [];
  const refresher = createRemoteRefRefresher({
    createRepositoryGitContext: async () => ({
      repoRoot: '/repo',
      git: {
        getRemotes: async () => [{ name: 'origin' }],
        raw: async (args) => {
          if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return '.git\n';
          if (args[0] === 'rev-parse') return oid;
          throw new Error(`unexpected git call: ${args.join(' ')}`);
        },
      },
    }),
    runGitCommand: async (cwd, args) => {
      calls.push(args);
      if (args[0] === 'check-ref-format') return { success: true };
      const result = await runGitCommand(cwd, args);
      if (result.success) oid = 'b'.repeat(40);
      return result;
    },
  });
  return { refresher, calls };
};

describe('remote base ref refresh', () => {
  it('updates the remote base ref after one fetch', async () => {
    const { refresher, calls } = refresherWith(async () => ({ success: true }));

    await expect(refresher('/repo', 'origin/main', { force: true })).resolves.toEqual({ updated: true, oid: 'b'.repeat(40) });
    expect(calls.filter((args) => args[0] === 'fetch')).toHaveLength(1);
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['fetch', '--no-tags']);
  });

  it('keeps the previous commit when the fetch fails', async () => {
    const { refresher, calls } = refresherWith(async () => ({ success: false }));

    await expect(refresher('/repo', 'origin/main', { force: true })).resolves.toEqual({ updated: false, oid: 'a'.repeat(40) });
    expect(calls.filter((args) => args[0] === 'fetch')).toHaveLength(1);
  });
});
