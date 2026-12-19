import { describe, expect, it } from 'vitest';

import {
  adaptGitArgs,
  addUntrackedPathsIntentToAdd,
  adaptSpawnArgs,
  capabilitiesOf,
  knownGitCapabilities,
  LEGACY_GIT,
  MODERN_GIT,
  parseGitVersion,
  runGitCompat,
  runGitCompatOrThrow,
} from './git-compat.js';

describe('Git capability detection', () => {
  it('parses the versions Git vendors report', () => {
    expect(parseGitVersion('git version 2.20.1\n')).toEqual([2, 20, 1]);
    expect(parseGitVersion('git version 2.39.3 (Apple Git-145)\n')).toEqual([2, 39, 3]);
    expect(parseGitVersion('git version 2.31.1.windows.1\n')).toEqual([2, 31, 1]);
    expect(parseGitVersion('not a version')).toBeNull();
  });

  it('maps each option to the release that introduced it', () => {
    expect(capabilitiesOf([2, 20, 0])).toEqual(LEGACY_GIT);
    expect(capabilitiesOf([2, 26, 0])).toEqual({
      showScope: true,
      noObjectNames: false,
      noWriteFetchHead: false,
      fetchAtomic: false,
      restoreSwitch: true,
    });
    expect(capabilitiesOf([2, 31, 0])).toEqual(MODERN_GIT);
    expect(capabilitiesOf(null)).toEqual(MODERN_GIT);
  });
});

describe('Git argument adaptation', () => {
  it('drops the options an older Git rejects', () => {
    expect(adaptGitArgs(['config', '--show-scope', '--get', 'user.name'], LEGACY_GIT))
      .toEqual(['config', '--get', 'user.name']);
    expect(adaptGitArgs(['rev-list', '--objects', '--no-object-names', '--stdin'], LEGACY_GIT))
      .toEqual(['rev-list', '--objects', '--stdin']);
    expect(adaptGitArgs(['fetch', '--atomic', '--no-write-fetch-head', '--', 'origin', 'main'], LEGACY_GIT))
      .toEqual(['fetch', '--', 'origin', 'main']);
  });

  it('leaves a modern Git command untouched', () => {
    const args = ['fetch', '--atomic', '--no-write-fetch-head', '--', 'origin', 'main'];
    expect(adaptGitArgs(args, MODERN_GIT)).toEqual(args);
  });

  it('rewrites restore to the older command with the same effect', () => {
    expect(adaptGitArgs(['restore', '--staged', '--', 'a.ts'], LEGACY_GIT))
      .toEqual(['reset', 'HEAD', '--', 'a.ts']);
    expect(adaptGitArgs(['restore', '--worktree', '--', 'a.ts'], LEGACY_GIT))
      .toEqual(['checkout', '--', 'a.ts']);
    expect(adaptGitArgs(['--literal-pathspecs', 'restore', '--', 'a.ts'], LEGACY_GIT))
      .toEqual(['--literal-pathspecs', 'checkout', '--', 'a.ts']);
    expect(adaptGitArgs(['restore', '--staged', '--worktree', '--', 'a.ts'], LEGACY_GIT))
      .toEqual(['checkout', 'HEAD', '--', 'a.ts']);
  });

  it('leaves a restore that has no older equivalent alone', () => {
    expect(adaptGitArgs(['restore', '--source=HEAD~1', '--worktree', '--', 'a.ts'], LEGACY_GIT))
      .toEqual(['restore', '--source=HEAD~1', '--worktree', '--', 'a.ts']);
  });

  it('rewrites switch to checkout', () => {
    expect(adaptGitArgs(['switch', '-c', 'topic'], LEGACY_GIT)).toEqual(['checkout', '-b', 'topic']);
    expect(adaptGitArgs(['switch', '--discard-changes', 'main'], LEGACY_GIT)).toEqual(['checkout', '--force', 'main']);
  });

  it('keeps the options whose meaning cannot be preserved', () => {
    expect(adaptGitArgs(['rev-parse', '--path-format=absolute', '--git-common-dir'], LEGACY_GIT))
      .toContain('--path-format=absolute');
    expect(adaptGitArgs(['rev-parse', '--show-object-format'], LEGACY_GIT))
      .toContain('--show-object-format');
    expect(adaptGitArgs(['rev-parse', '--end-of-options', 'HEAD'], LEGACY_GIT))
      .toContain('--end-of-options');
  });
});

describe('Git compatibility retry', () => {
  it('retries once without the rejected option and remembers the Git', async () => {
    const binary = 'git-compat-test-retry';
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return args.includes('--show-scope')
        ? { ok: false, stderr: "error: unknown option `show-scope'" }
        : { ok: true, stderr: '' };
    };

    const result = await runGitCompat(binary, ['config', '--show-scope', '--get', 'user.name'], run, {
      failed: (attempt) => !attempt.ok,
      text: (attempt) => attempt.stderr,
    }, MODERN_GIT);

    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      ['config', '--show-scope', '--get', 'user.name'],
      ['config', '--get', 'user.name'],
    ]);
    expect(knownGitCapabilities(binary)).toEqual(LEGACY_GIT);
    expect(adaptSpawnArgs(binary, ['config', '--show-scope', '--get', 'user.name']))
      .toEqual(['config', '--get', 'user.name']);
  });

  it('does not retry a failure that is not about the option', async () => {
    const binary = 'git-compat-test-other-failure';
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { ok: false, stderr: 'fatal: unable to access remote' };
    };

    const result = await runGitCompat(binary, ['fetch', '--no-write-fetch-head', 'origin'], run, {
      failed: (attempt) => !attempt.ok,
      text: (attempt) => attempt.stderr,
    }, MODERN_GIT);

    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(1);
    expect(knownGitCapabilities(binary)).toBeNull();
  });

  it('keeps a modern Git modern when a missing subcommand fails without changing any argument', async () => {
    const binary = 'git-compat-test-no-lfs';
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { ok: false, stderr: "git: 'lfs' is not a git command. See 'git --help'." };
    };

    const result = await runGitCompat(binary, ['lfs', 'version'], run, {
      failed: (attempt) => !attempt.ok,
      text: (attempt) => attempt.stderr,
    });

    expect(result.ok).toBe(false);
    expect(calls).toEqual([['lfs', 'version']]);
    expect(knownGitCapabilities(binary)).toEqual(MODERN_GIT);
    expect(adaptSpawnArgs(binary, ['fetch', '--atomic', 'origin'])).toEqual(['fetch', '--atomic', 'origin']);
  });

  it('retries a thrown unknown-option failure', async () => {
    const binary = 'git-compat-test-throw';
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      if (args.includes('restore')) throw Object.assign(new Error('git: restore is not a git command'), { stderr: "git: 'restore' is not a git command." });
      return 'checked out';
    };

    await expect(runGitCompatOrThrow(binary, ['restore', '--', 'a.ts'], run, MODERN_GIT))
      .resolves.toBe('checked out');
    expect(calls).toEqual([
      ['restore', '--', 'a.ts'],
      ['checkout', '--', 'a.ts'],
    ]);
  });
});

describe('Git untracked intent-to-add batching', () => {
  it('splits NUL-separated paths into batches without --pathspec-from-file', async () => {
    const calls: string[][] = [];
    const git = {
      raw: async (args: string[]) => {
        calls.push(args);
        return '';
      },
    };
    const paths = Array.from({ length: 129 }, (_, index) => `new-${index}.txt`);
    await addUntrackedPathsIntentToAdd(git, `${paths.join('\0')}\0`);

    expect(calls).toEqual([
      ['add', '--intent-to-add', '--', ...paths.slice(0, 128)],
      ['add', '--intent-to-add', '--', ...paths.slice(128)],
    ]);
    expect(calls.flat()).not.toContain('--pathspec-from-file');
  });

  it('runs no Git command for an empty untracked list', async () => {
    const calls: string[][] = [];
    await addUntrackedPathsIntentToAdd({ raw: async (args: string[]) => { calls.push(args); return ''; } }, '');
    expect(calls).toEqual([]);
  });
});
