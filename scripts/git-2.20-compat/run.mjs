#!/usr/bin/env node
// Runs the Git 2.20 checks on a machine whose own Git is newer: builds the
// shim in a temporary folder, points GIT_BINARY at it, and runs the scenarios
// against throwaway repositories. Exit code 1 names the check that failed.
//
// Usage: node scripts/git-2.20-compat/run.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBunExecutable } from '../lib/bun-executable.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const bun = resolveBunExecutable();
const temp = mkdtempSync(path.join(os.tmpdir(), 'openchamber-git-220-'));
let exitCode = 1;

try {
  const shim = path.join(temp, process.platform === 'win32' ? 'git.exe' : 'git');
  const build = spawnSync(bun, ['build', '--compile', path.join(HERE, 'shim.ts'), '--outfile', shim], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (build.status !== 0) {
    exitCode = build.status ?? 1;
  } else {
    const realGit = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    const emptyConfig = path.join(temp, 'empty.gitconfig');
    writeFileSync(emptyConfig, '');
    const scenarioRoot = path.join(temp, 'scenario');
    mkdirSync(scenarioRoot);

    const result = spawnSync(bun, ['--conditions=openchamber-source', path.join(HERE, 'scenarios.ts')], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        GIT_BINARY: shim,
        OPENCHAMBER_LEGACY_GIT_REAL: realGit,
        SCENARIO_ROOT: scenarioRoot,
        GIT_CONFIG_GLOBAL: emptyConfig,
        GIT_CONFIG_NOSYSTEM: '1',
      },
    });
    exitCode = result.status ?? 1;
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}

process.exitCode = exitCode;
