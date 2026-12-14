import assert from 'node:assert/strict';
import test from 'node:test';

import { findGitCompatViolations } from './check-git-compat.mjs';

const at = (file) => `packages/web/server/lib/${file}`;

test('a host Git call that needs Git 2.21+ fails unless its file records the fallback', () => {
  assert.deepEqual(findGitCompatViolations([
    { file: at('git/new-feature.ts'), source: "runGitCommand(cwd, ['fetch', '--atomic', '--', remote, refspec]);" },
  ]), [
    { file: at('git/new-feature.ts'), token: 'fetch --atomic', since: '2.31', found: 1, allowed: 0 },
  ]);
});

test('a recorded call site passes at its count and fails when it grows', () => {
  const fetch = (remote) => `runGitCommand(cwd, ['fetch', '--no-write-fetch-head', '--', ${remote}, refspec]);`;
  const recorded = { file: at('git/refresh-remote-ref.ts'), source: `${fetch('remote')}\n${fetch('other')}` };
  assert.deepEqual(findGitCompatViolations([recorded]), []);
  assert.deepEqual(findGitCompatViolations([
    { ...recorded, source: `${recorded.source}\n${fetch('third')}` },
  ]), [
    { file: at('git/refresh-remote-ref.ts'), token: '--no-write-fetch-head', since: '2.29', found: 3, allowed: 2 },
  ]);
});

test('a stash file listing that needs Git 2.32 fails while pushing untracked files does not', () => {
  assert.deepEqual(findGitCompatViolations([
    { file: at('git/new-feature.ts'), source: "await git.raw(['stash', 'show', '--include-untracked', '--name-only', ref]);" },
  ]), [
    { file: at('git/new-feature.ts'), token: 'stash show --include-untracked', since: '2.32', found: 1, allowed: 0 },
  ]);
  assert.deepEqual(findGitCompatViolations([
    { file: at('git/new-feature.ts'), source: "await git.raw(['stash', 'push', '--include-untracked', '-m', message]);" },
  ]), []);
});

test('tests, test support, spaces and the compatibility layer are outside the check', () => {
  assert.deepEqual(findGitCompatViolations([
    { file: at('git/new-feature.test.js'), source: "git(['switch', '-c', 'topic']);" },
    { file: at('git/test-support/stand.ts'), source: "git(['restore', '--staged', '--', path]);" },
    { file: at('spaces/code-in.ts'), source: "g(['add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul']);" },
    { file: at('fork/git-compat.ts'), source: "['--show-scope', '--no-object-names', '--no-write-fetch-head'];" },
  ]), []);
});

test('restore and switch are only read where host Git calls live', () => {
  assert.deepEqual(findGitCompatViolations([
    { file: at('account-keys/routes.ts'), source: "handle('/restore', 'post', async () => {});" },
  ]), []);
});

test('the VS Code extension Git callers are scanned with the same limits', () => {
  const restore = "execGit(['restore', '--staged', '--', path], directory);";
  const recorded = { file: 'packages/vscode/src/gitService.ts', source: `${restore}\n${restore}\n${restore}` };
  assert.deepEqual(findGitCompatViolations([recorded]), []);
  assert.deepEqual(findGitCompatViolations([
    { ...recorded, source: `${recorded.source}\n${restore}` },
  ]), [
    { file: 'packages/vscode/src/gitService.ts', token: 'git restore', since: '2.23', found: 4, allowed: 3 },
  ]);
  assert.deepEqual(findGitCompatViolations([
    { file: 'packages/vscode/src/gitPathDiff.ts', source: "run(['switch', '-c', 'topic'], directory);" },
  ]), [
    { file: 'packages/vscode/src/gitPathDiff.ts', token: 'git switch', since: '2.23', found: 1, allowed: 0 },
  ]);
});
