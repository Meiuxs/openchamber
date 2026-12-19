#!/usr/bin/env node
// Deterministic Git 2.20 and GitLab intranet regression gate for upstream merges.
// See ../references/git-gitlab-intranet-checklist.md for the manual checklist and
// known Windows baseline failures.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBunExecutable } from '../../../../scripts/lib/bun-executable.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const bun = resolveBunExecutable();
const node = process.execPath;
const windows = process.platform === 'win32';

const run = (label, command, args, cwd = REPO_ROOT) => {
  console.log(`\n== ${label}`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (result.error) {
    console.error(`FAIL ${label}: ${result.error.message}`);
    return false;
  }
  if (result.status !== 0) {
    console.error(`FAIL ${label} (exit ${result.status ?? 'signal'})`);
    return false;
  }
  return true;
};

const corpctlTests = readdirSync(path.join(REPO_ROOT, 'tools/corpctl/test'))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => path.join('test', name));

const steps = [
  ['Git 2.20 static scan', node, ['scripts/check-git-compat.mjs']],
  ['Git 2.20 scenarios', node, ['scripts/git-2.20-compat/run.mjs']],
  ['Web fork/GitLab tools', bun, [
    'x', 'vitest', 'run',
    'server/lib/fork/git-compat.test.ts',
    'server/lib/fork/git-stash-files.test.ts',
    'server/lib/skills-catalog/install.test.js',
    'server/lib/guests/service-env.test.js',
    'server/lib/gitlab',
    'server/lib/gitlab-issues',
    'server/lib/enterprise-mode.test.js',
  ], path.join(REPO_ROOT, 'packages/web')],
  ['VS Code legacy Git skills catalog', bun, ['test', 'src/skillsCatalog.legacy-git.test.js'], path.join(REPO_ROOT, 'packages/vscode')],
  ['corpctl intranet CLI', node, ['--test', ...corpctlTests], path.join(REPO_ROOT, 'tools/corpctl')],
  ['Docs fork sections in sync', node, ['scripts/docs/sync-fork-sections.mjs', '--check']],
  ['Docs validation', node, ['scripts/docs/validate-docs.mjs']],
];

let failed = 0;
for (const [label, command, args, cwd] of steps) {
  if (!run(label, command, args, cwd)) failed += 1;
}

if (failed > 0) {
  console.error(`\n${failed} intranet regression step(s) failed${windows ? ' on Windows' : ''}.`);
  process.exitCode = 1;
} else {
  console.log('\nAll Git 2.20 and GitLab intranet regression steps passed.');
}
