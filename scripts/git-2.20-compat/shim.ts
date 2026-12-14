#!/usr/bin/env bun
// A Git 2.20 stand-in for a machine whose own Git is newer. It rejects the
// options and subcommands the intranet Git does not have, echoes
// `--path-format=absolute` the way Git before 2.31 does, and then runs the real
// Git binary named by OPENCHAMBER_LEGACY_GIT_REAL.
//
// Built and used by `scripts/git-2.20-compat/run.mjs`; not part of the app.

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const realGit = process.env.OPENCHAMBER_LEGACY_GIT_REAL;
if (!realGit) {
  process.stderr.write('OPENCHAMBER_LEGACY_GIT_REAL is not set\n');
  process.exit(127);
}

const args = process.argv.slice(2);
if (process.env.OPENCHAMBER_LEGACY_GIT_LOG) {
  appendFileSync(process.env.OPENCHAMBER_LEGACY_GIT_LOG, `${process.cwd()}\t${args.join(' ')}\n`);
}

if (args[0] === '--version' || args[0] === 'version') {
  process.stdout.write('git version 2.20.1\n');
  process.exit(0);
}

const findCommand = (argv) => {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-C' || arg === '-c') {
      index += 1;
      continue;
    }
    if (!arg.startsWith('-')) return arg;
  }
  return '';
};
const command = findCommand(args);
const UNSUPPORTED = new Set([
  '--end-of-options',
  '--pathspec-from-file',
  '--pathspec-file-nul',
  '--diff-merges',
  '--show-scope',
  '--no-object-names',
  '--no-write-fetch-head',
  '--show-object-format',
  '--atomic',
]);

const unknown = (option) => {
  process.stderr.write(`error: unknown option \`${option.replace(/^--/, '')}'\n`);
  process.exit(129);
};

for (const arg of [...args]) {
  if (arg === '--path-format=absolute') {
    if (command !== 'rev-parse') unknown(arg);
    process.stdout.write('--path-format=absolute\n');
    args.splice(args.indexOf(arg), 1);
    continue;
  }
  const name = arg.split('=')[0] ?? arg;
  if (UNSUPPORTED.has(name)) unknown(name);
  if (name === '--include-untracked' && command === 'stash' && args.includes('show')) unknown(name);
}

if (command === 'restore' || command === 'switch') {
  process.stderr.write(`git: '${command}' is not a git command. See 'git --help'.\n`);
  process.exit(1);
}

if (command === 'rev-parse' && args.includes('REBASE_HEAD')) {
  process.exit(1);
}

const result = spawnSync(realGit, args, { stdio: 'inherit', env: process.env });
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(127);
}
process.exit(result.status ?? 1);
