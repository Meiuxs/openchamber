#!/usr/bin/env node
// Fast post-merge smoke for fork-owned seams. Run after static checks and before
// the full matrix; see .agents/skills/upstream-merge/SKILL.md.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBunExecutable } from './lib/bun-executable.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bun = resolveBunExecutable();
const node = process.execPath;

const uiTests = [
  'src/lib/i18n/messages.test.ts',
  'src/lib/i18n/messages/fork-i18n-loading.test.ts',
  'src/lib/settings/registry.test.ts',
  'src/components/chat/FileMentionAutocomplete.fork.test.tsx',
  'src/components/chat/composer/state/__tests__/useComposerDraft.fork.test.ts',
  'src/components/chat/composer/input/useComposerSubmission.test.tsx',
  'src/components/chat/RateGateWaitingRow.test.tsx',
  'src/components/chat/work-status/fork/ProjectSummaryFork.test.tsx',
  'src/components/views/TerminalView.test.tsx',
  'src/components/views/diffView/useDiffViewTurnNavigation.test.tsx',
  'src/components/sections/database/DatabaseDialogs.test.tsx',
  'src/stores/useRateGateStore.test.ts',
];

const webTests = [
  'server/lib/enterprise-mode.test.js',
  'server/lib/db/bindings.test.ts',
  'server/lib/relay/message-count.test.js',
  'server/lib/fork/git-compat.test.ts',
  'server/lib/fork/git-stash-files.test.ts',
  'server/lib/fork/worktree-location.test.ts',
  'server/lib/skills-catalog/source.test.js',
  'server/lib/skills-catalog/install.test.js',
  'server/lib/skills-catalog/install.test.ts',
  'server/lib/gitlab/resources.test.js',
];

const vscodeTests = [
  'src/bridge-git-special-runtime.test.js',
  'src/bridge-git-generation-model.test.ts',
  'src/skillsCatalog.legacy-git.test.js',
];

const steps = [
  ['UI fork seams and i18n', node, ['../../scripts/run-isolated-tests.mjs', 'src', '--', ...uiTests], path.join(REPO_ROOT, 'packages/ui')],
  ['Web fork seams', bun, ['x', 'vitest', 'run', ...webTests], path.join(REPO_ROOT, 'packages/web')],
  ['VS Code fork seams', bun, ['test', ...vscodeTests], path.join(REPO_ROOT, 'packages/vscode')],
];

const run = (label, command, args, cwd) => {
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

let failed = 0;
for (const [label, command, args, cwd] of steps) {
  if (!run(label, command, args, cwd)) failed += 1;
}

if (failed > 0) {
  console.error(`\n${failed} fork merge smoke step(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll fork merge smoke checks passed.');
}
