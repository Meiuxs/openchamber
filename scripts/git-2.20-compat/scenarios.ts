// End-to-end checks for the Git 2.20 fallbacks, run through the shim built by
// `run.mjs`. Every host Git call goes through GIT_BINARY; repository setup
// uses the real Git binary directly.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  countStashFiles,
  getConflictDetails,
  getStatus,
  getWorktrees,
  isWorktreeDirectoryPinned,
  refreshRemoteRef,
  revertFile,
  runGitCommand,
  setWorktreePinned,
  unstageFiles,
} from '../../packages/web/server/lib/git/service.js';
import { followSessionTaskTitle, setLinkedTaskTitle } from '../../packages/web/server/lib/git/task-title-session.js';
import { createWorktreeRegistry } from '../../packages/web/server/lib/git/worktree-registry.js';
import { readCheckoutState } from '../../packages/web/server/lib/machine-work/move-session.js';
import { readIgnoredProjectFile } from '../../packages/web/server/lib/node-self/project-files.js';

const realGit = process.env.OPENCHAMBER_LEGACY_GIT_REAL;
const root = process.env.SCENARIO_ROOT;
if (!realGit || !root) throw new Error('run this through scripts/git-2.20-compat/run.mjs');

const git = (cwd, args) => {
  const result = spawnSync(realGit, args, { cwd, encoding: 'utf8', env: process.env });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
};
const repository = (directory, branch = 'main') => {
  fs.mkdirSync(directory, { recursive: true });
  git(directory, ['init', '-q']);
  git(directory, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  git(directory, ['config', 'user.email', 't@example.com']);
  git(directory, ['config', 'user.name', 'T']);
  git(directory, ['config', 'commit.gpgsign', 'false']);
  git(directory, ['config', 'core.autocrlf', 'false']);
};

const checks = [];
const check = (name, run) => checks.push({ name, run });

const repo = path.join(root, 'repo');
const linked = path.join(root, 'linked');
const unborn = path.join(root, 'unborn');
const conflict = path.join(root, 'conflict');
const remote = path.join(root, 'remote.git');

check('a checkout reports its branch', async () => {
  repository(repo);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'apps/.env*\n');
  fs.mkdirSync(path.join(repo, 'apps'));
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'init']);
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/task', linked]);
  git(repo, ['worktree', 'add', '-q', '--detach', unborn]);
  git(unborn, ['checkout', '-q', '--orphan', 'unborn']);
  assert.equal((await getStatus(repo)).current, 'main');
  assert.equal((await getStatus(linked)).current, 'feature/task');
});

check('worktrees list includes an unborn one without --show-object-format', async () => {
  const worktrees = await getWorktrees(repo);
  assert(worktrees.some((entry) => entry.name === 'linked' && entry.branch === 'feature/task'));
  const unbornEntry = worktrees.find((entry) => entry.name === 'unborn');
  assert(unbornEntry, 'the unborn worktree is missing');
  assert.equal(unbornEntry.head, '0'.repeat(40));

  let objectFormatCalls = 0;
  const oldGit = async (cwd, args) => {
    if (args[0] === 'worktree' && args[1] === 'list') return new Promise(() => {});
    if (args.includes('--show-object-format')) {
      objectFormatCalls += 1;
      throw new Error('error: unknown option `show-object-format\'');
    }
    const result = await runGitCommand(cwd, args);
    if (!result.success) throw new Error(result.message || result.stderr);
    return result;
  };
  const porcelain = await createWorktreeRegistry(oldGit, { listDeadlineMs: 50 }).readPorcelain(repo);
  assert(objectFormatCalls > 0, 'the record fallback never asked for the object format');
  assert.match(porcelain, /^HEAD 0{40}$/m);
});

check('a pinned linked worktree is recognized without --path-format', async () => {
  await setWorktreePinned(linked, true, 'compat', 1);
  assert.equal(await isWorktreeDirectoryPinned(linked), true);
  assert.equal(await isWorktreeDirectoryPinned(repo), false);
});

check('a session move reads the main checkout from a linked worktree', async () => {
  const state = await readCheckoutState(linked);
  assert.equal(fs.realpathSync.native(state.projectRoot), fs.realpathSync.native(repo));
  assert.equal(state.branch, 'feature/task');
  assert.match(state.commit, /^[0-9a-f]{40}$/);
});

check('an ignored project file is read with a relative common directory', async () => {
  fs.writeFileSync(path.join(repo, 'apps', '.env'), 'TOKEN=1');
  const file = await readIgnoredProjectFile(repo, 'apps/.env', runGitCommand);
  assert.equal(file?.content.toString('utf8'), 'TOKEN=1');
});

check('a linked worktree title follows its session', async () => {
  await setLinkedTaskTitle(linked, { title: 'Compat task', by: 'agent', session: 'ses_compat' });
  const followed = await followSessionTaskTitle(linked, 'ses_compat', 'Renamed task');
  assert.equal(followed?.title, 'Renamed task');
});

check('a remote base ref refreshes without --no-write-fetch-head', async () => {
  git(path.dirname(remote), ['init', '--bare', '-q', path.basename(remote)]);
  git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', 'origin', 'main']);
  git(repo, ['update-ref', '-d', 'refs/remotes/origin/main']);
  const refreshed = await refreshRemoteRef(repo, 'origin/main', { force: true });
  assert.equal(refreshed.updated, true);
  assert.equal(refreshed.oid, git(repo, ['rev-parse', 'main']));
});

check('a stopped rebase is read without REBASE_HEAD', async () => {
  repository(conflict);
  fs.writeFileSync(path.join(conflict, 'file.txt'), 'base\n');
  git(conflict, ['add', '.']);
  git(conflict, ['commit', '-q', '-m', 'base']);
  git(conflict, ['checkout', '-q', '-b', 'side']);
  fs.writeFileSync(path.join(conflict, 'file.txt'), 'side\n');
  git(conflict, ['commit', '-q', '-am', 'side']);
  git(conflict, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(conflict, 'file.txt'), 'main\n');
  git(conflict, ['commit', '-q', '-am', 'main']);
  const rebase = spawnSync(realGit, ['rebase', 'side'], { cwd: conflict, encoding: 'utf8', env: process.env });
  assert.notEqual(rebase.status, 0, 'the rebase should stop on a conflict');
  const details = await getConflictDetails(conflict);
  assert.match(details.headInfo, /^REBASE_HEAD: [0-9a-f]{40}/);
});

check('unstaging and reverting a file work without git restore', async () => {
  const checkout = path.join(root, 'restore');
  repository(checkout);
  const file = path.join(checkout, 'file.txt');
  fs.writeFileSync(file, 'base\n');
  git(checkout, ['add', '.']);
  git(checkout, ['commit', '-q', '-m', 'base']);

  fs.writeFileSync(file, 'staged\n');
  git(checkout, ['add', 'file.txt']);
  await unstageFiles(checkout, ['file.txt']);
  assert.equal(git(checkout, ['diff', '--cached', '--name-only']), '');
  assert.equal(fs.readFileSync(file, 'utf8'), 'staged\n');

  fs.writeFileSync(file, 'changed\n');
  await revertFile(checkout, 'file.txt');
  assert.equal(fs.readFileSync(file, 'utf8'), 'base\n');
});

check('stash file counts include untracked files without --include-untracked', async () => {
  const checkout = path.join(root, 'stash');
  repository(checkout);
  const tracked = path.join(checkout, 'tracked.txt');
  fs.writeFileSync(tracked, 'base\n');
  git(checkout, ['add', '.']);
  git(checkout, ['commit', '-q', '-m', 'base']);

  fs.writeFileSync(tracked, 'changed\n');
  fs.writeFileSync(path.join(checkout, 'untracked.txt'), 'new\n');
  git(checkout, ['stash', 'push', '-q', '-u', '-m', 'tracked and untracked']);
  assert.equal((await countStashFiles(checkout, ['stash@{0}']))['stash@{0}'], 2);

  fs.writeFileSync(tracked, 'changed again\n');
  git(checkout, ['stash', 'push', '-q', '-m', 'tracked only']);
  assert.equal((await countStashFiles(checkout, ['stash@{0}']))['stash@{0}'], 1);
});

let failed = 0;
for (const { name, run } of checks) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}\n  ${error instanceof Error ? error.stack : String(error)}`);
  }
}
console.log(`${checks.length - failed} of ${checks.length} Git 2.20 checks passed`);
process.exit(failed === 0 ? 0 : 1);
