import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  parseLeftRightCount,
  readBranchComparisonRequest,
  resolveBranchComparison,
} from './git-branch-comparison.js';

const repositoryRoot = '/repo';
const directory = '/repo';

const runnerWith = (resolvableRefs: string[], countOutput = '2 3') => async (_cwd: string, args: string[]) => {
  if (args[0] === 'rev-list') return { success: true, stdout: countOutput };
  if (args[0] === 'rev-parse') {
    const ref = String(args[args.length - 1]);
    return resolvableRefs.includes(ref)
      ? { success: true, stdout: 'abc123\n' }
      : { success: false, stdout: '' };
  }
  return { success: false, stdout: '' };
};

const base = (value: string | null) => async () => ({ base: value });

describe('branch comparison with its base', () => {
  test('reads the left count as behind and the right count as ahead', () => {
    expect(parseLeftRightCount('2 3\n')).toEqual({ behind: 2, ahead: 3 });
    expect(parseLeftRightCount('0 0')).toEqual({ behind: 0, ahead: 0 });
    expect(parseLeftRightCount('nope')).toBeNull();
    expect(parseLeftRightCount('-1 2')).toBeNull();
  });

  test('uses the requested base first', async () => {
    const result = await resolveBranchComparison({
      directory,
      branch: 'feature',
      requestedBase: 'origin/develop',
      runGit: runnerWith(['origin/develop', 'origin/main'], '1 4'),
      getBranchBase: base('main'),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(result).toEqual({ base: 'origin/develop', ahead: 4, behind: 1 });
  });

  test('falls back to the recorded parent when no base is requested', async () => {
    const result = await resolveBranchComparison({
      directory,
      branch: 'feature',
      runGit: runnerWith(['release/2.0', 'origin/main'], '0 2'),
      getBranchBase: base('release/2.0'),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(result).toEqual({ base: 'release/2.0', ahead: 2, behind: 0 });
  });

  test('falls back to the default branch and skips the branch itself', async () => {
    const result = await resolveBranchComparison({
      directory,
      branch: 'main',
      runGit: runnerWith(['main', 'origin/main'], '0 0'),
      getBranchBase: base(null),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(result).toEqual({ base: 'origin/main', ahead: 0, behind: 0 });
  });

  test('keeps the base when the count cannot be read', async () => {
    const result = await resolveBranchComparison({
      directory,
      branch: 'feature',
      runGit: async (_cwd, args) => {
        if (args[0] === 'rev-parse') return { success: true, stdout: 'abc123\n' };
        return { success: false, stdout: '' };
      },
      getBranchBase: base('main'),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(result).toEqual({ base: 'main', ahead: null, behind: null });
  });

  test('returns no counts for a detached or unknown directory', async () => {
    const detached = await resolveBranchComparison({
      directory,
      branch: 'HEAD',
      runGit: runnerWith(['main']),
      getBranchBase: base('main'),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(detached).toEqual({ base: null, ahead: null, behind: null });

    const unreadable = await resolveBranchComparison({
      directory,
      branch: 'feature',
      runGit: runnerWith(['main']),
      getBranchBase: base('main'),
      getRepositoryRoot: async () => {
        throw new Error('not a repository');
      },
    });
    expect(unreadable).toEqual({ base: null, ahead: null, behind: null });
  });

  test('rejects an option-like base instead of passing it to git', async () => {
    const result = await resolveBranchComparison({
      directory,
      branch: 'feature',
      requestedBase: '--upload-pack=evil',
      runGit: runnerWith(['main'], '1 1'),
      getBranchBase: base(null),
      getRepositoryRoot: async () => repositoryRoot,
    });
    expect(result).toEqual({ base: 'main', ahead: 1, behind: 1 });
  });
});

describe('the branch comparison request', () => {
  let repository: string;

  const git = (...args: string[]) => execFileSync('git', ['-C', repository, '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  beforeAll(() => {
    repository = mkdtempSync(path.join(tmpdir(), 'openchamber-branch-compare-'));
    execFileSync('git', ['init', repository], { stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', ['-C', repository, 'symbolic-ref', 'HEAD', 'refs/heads/main'], { stdio: ['ignore', 'pipe', 'pipe'] });
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Test');
    writeFileSync(path.join(repository, 'readme.txt'), 'one\n');
    git('add', 'readme.txt');
    git('commit', '-m', 'Initial commit');
    git('checkout', '-b', 'feature');
    writeFileSync(path.join(repository, 'readme.txt'), 'one\ntwo\n');
    git('commit', '-am', 'Feature commit');
  });

  afterAll(() => {
    if (repository) rmSync(repository, { recursive: true, force: true });
  });

  test('compares a real branch with its base', async () => {
    const result = await readBranchComparisonRequest({ directory: repository, branch: 'feature', base: null });
    expect(result).toEqual({ status: 200, body: { base: 'main', ahead: 1, behind: 0 } });
  });

  test('rejects a request without a branch', async () => {
    const result = await readBranchComparisonRequest({ directory: repository, branch: null, base: null });
    expect(result.status).toBe(400);
  });

  test('answers an empty comparison for a directory that is not a repository', async () => {
    const result = await readBranchComparisonRequest({
      directory: path.join(repository, 'missing'),
      branch: 'feature',
      base: null,
    });
    expect(result).toEqual({ status: 200, body: { base: null, ahead: null, behind: null } });
  });
});
