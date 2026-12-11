#!/usr/bin/env node
// Prints the fork's footprint in files that `upstream/main` owns, and with
// `--check` fails when a change grows that footprint in a file the
// fork-layering inventory does not record.
//
// A path that exists in `upstream/main` can conflict on the next merge; a
// path the fork added cannot. The inventory
// (`.agents/skills/fork-layering/references/upstream-deltas.md`) is where a
// file's disposition is decided: seamed, integration point, type contract,
// upstream modification, or docs/tests. This script keeps the inventory from
// rotting by requiring a line when a change adds real fork code to such a
// file. It never asks for the legacy backlog to be cleaned: only files this
// change touches are inspected.
//
// Usage: node scripts/fork-deltas.mjs [--min <lines>]
//        node scripts/fork-deltas.mjs --check [--base <ref>]

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INVENTORY = '.agents/skills/fork-layering/references/upstream-deltas.md';
const UPSTREAM = 'upstream/main';
const FOOTPRINT_MIN = 10;
const CHANGE_MIN = 5;
const LOW_CONFLICT = /(\.mdx?$|\.(test|spec|vitest)\.|(^|\/)bun\.lock$|(^|\/)changelog\/)/;

const git = (args, allowFailure = false) => {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowFailure) return null;
    throw error;
  }
};

const readBase = (argv) => {
  const index = argv.indexOf('--base');
  if (index !== -1 && argv[index + 1]) return argv[index + 1];
  return git(['merge-base', 'HEAD', 'origin/main']).trim();
};

const readMin = (argv) => {
  const index = argv.indexOf('--min');
  const value = index === -1 ? Number.NaN : Number(argv[index + 1]);
  return Number.isFinite(value) ? value : 0;
};

const numstat = (args) => git(args).split('\n').filter(Boolean).flatMap((line) => {
  const [added, deleted, ...rest] = line.split('\t');
  const file = rest.join('\t');
  if (!file || !Number.isFinite(Number(added)) || !Number.isFinite(Number(deleted))) return [];
  return [{ added: Number(added), deleted: Number(deleted), file }];
});

const upstreamFiles = () => new Set(
  git(['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', UPSTREAM]).split('\n').filter(Boolean),
);

const existsUpstream = (file, files) => files.has(file);

const expandBraces = (token) => {
  const brace = token.match(/\{([^{}]*)\}/);
  if (!brace) return [token];
  return brace[1].split(',').flatMap((part) => expandBraces(token.replace(brace[0], part)));
};

const inventoryTokens = () => {
  let inventory;
  try {
    inventory = readFileSync(path.join(REPO_ROOT, INVENTORY), 'utf8');
  } catch {
    return null;
  }
  return [...inventory.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`]+)`/g)]
    .flatMap((match) => expandBraces(match[1]))
    .map((token) => token.replace(/\/\*\*?$/, '').replace(/\/\*$/, '').replace(/\/$/, ''))
    .filter((token) => token.includes('/') && !token.includes(' '));
};

const isRecorded = (file, tokens) => tokens.some((token) => {
  if (file === token || file.startsWith(`${token}/`)) return true;
  if (token.startsWith('packages/') || token.startsWith('scripts/') || token.startsWith('tools/')) return false;
  return file.endsWith(`/${token}`) || file.includes(`/${token}/`);
});

const listFootprint = (files) => numstat(['-c', 'core.quotePath=false', 'diff', '--numstat', '--no-renames', UPSTREAM])
  .filter((entry) => files.has(entry.file))
  .map((entry) => ({ ...entry, footprint: entry.added + entry.deleted }))
  .filter((entry) => entry.footprint > 0)
  .sort((a, b) => b.footprint - a.footprint);

const printFootprint = (min) => {
  const rows = listFootprint(upstreamFiles()).filter((entry) => entry.footprint >= min);
  for (const { added, deleted, file, footprint } of rows) {
    console.log(`${String(footprint).padStart(6)}  ${String(added).padStart(5)}+ ${String(deleted).padStart(5)}-  ${file}`);
  }
  console.log(`\n${rows.length} upstream-owned file(s) with a fork footprint of at least ${min} line(s).`);
};

const check = (base) => {
  const tokens = inventoryTokens();
  if (tokens === null) {
    console.error(`Missing inventory ${INVENTORY}; see the fork-layering skill.`);
    return 1;
  }
  const files = upstreamFiles();
  const changes = numstat(['-c', 'core.quotePath=false', 'diff', '--numstat', '--no-renames', base]);
  const violations = [];
  for (const change of changes) {
    if (change.added + change.deleted < CHANGE_MIN) continue;
    if (LOW_CONFLICT.test(change.file)) continue;
    if (!existsUpstream(change.file, files)) continue;
    const footprint = numstat(['diff', '--numstat', '--no-renames', UPSTREAM, '--', change.file])
      .reduce((total, entry) => total + entry.added + entry.deleted, 0);
    if (footprint < FOOTPRINT_MIN) continue;
    if (isRecorded(change.file, tokens)) continue;
    violations.push({ file: change.file, change: change.added + change.deleted, footprint });
  }
  if (violations.length === 0) {
    console.log('  No unrecorded growth in upstream-owned files.');
    return 0;
  }
  for (const { file, change, footprint } of violations) {
    console.log(`  ${file}`);
    console.log(`    change +${change} line(s), fork footprint ${footprint} line(s), not in references/upstream-deltas.md`);
  }
  console.log('  Move the fork behavior behind a seam, or record the file and its disposition in the inventory (`fork-layering`).');
  return 1;
};

const main = () => {
  const argv = process.argv.slice(2);
  if (!git(['rev-parse', '--verify', UPSTREAM], true)) {
    console.log(`${UPSTREAM} is not available; fork layering check skipped.`);
    return;
  }
  if (argv.includes('--check')) {
    process.exitCode = check(readBase(argv));
    return;
  }
  printFootprint(readMin(argv));
};

main();
