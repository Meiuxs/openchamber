#!/usr/bin/env node
// Fails when a host Git CLI invocation requires an option or subcommand that
// the intranet's Git 2.20 does not have. Git 2.20 is the floor named in
// AGENTS.md (UnionTech UOS); a merge that carries upstream code over the fork's
// compatibility changes otherwise reintroduces these silently.
//
// A file listed in `allowed` may keep the token only up to that many
// occurrences, because those call sites retry with an older form or parse the
// option echoed by Git before 2.31. A new occurrence in the same file still
// fails, as does any occurrence in an unlisted file.
//
// Tests, test support, `lib/spaces/`, and the compatibility layer itself are
// out of scope: spaces refuses to run below its own Git 2.29 floor and is
// disabled on the intranet, and `lib/fork/git-compat.ts` is where the tokens
// below are defined and adapted. The VS Code extension runs host Git on the
// same machines, so its Git callers are scanned with the web server.
//
// Usage: node scripts/check-git-compat.mjs [--list]

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['packages/web/server', 'packages/web/bin', 'packages/vscode/src'];
const SOURCE_FILE = /\.(ts|js|mjs|cjs)$/;
const OUT_OF_SCOPE = /(\.(test|spec|vitest|fixture)\.|(^|\/)(__tests__|tests?|test-support|fixtures?)\/|^packages\/web\/server\/lib\/spaces\/|^packages\/web\/server\/lib\/fork\/git-compat\.ts$)/;
const GIT_CALL_PATH = /^(?:packages\/web\/server\/lib\/(?:git|machine-work|node-self|nodes|project-identity|guests|source-control)\/|packages\/vscode\/src\/(?:gitService|gitPathDiff|skillsCatalog|bridge-git-process-runtime)\.ts$)/;

const file = (name) => `packages/web/server/lib/${name}`;

const RULES = [
  { name: '--path-format=absolute', since: '2.31', pattern: /--path-format=absolute/g, allowed: {
    [file('git/status-layout.ts')]: 1,
    [file('git/worktree-type.ts')]: 2,
    [file('git/network-operations.ts')]: 1,
    [file('git/ignored-paths.ts')]: 2,
  } },
  { name: '--end-of-options', since: '2.24', pattern: /--end-of-options/g, allowed: {} },
  { name: '--pathspec-from-file', since: '2.25', pattern: /--pathspec-from-file/g, allowed: {} },
  { name: '--pathspec-file-nul', since: '2.25', pattern: /--pathspec-file-nul/g, allowed: {} },
  { name: '--diff-merges', since: '2.31', pattern: /--diff-merges/g, allowed: {} },
  { name: '--show-scope', since: '2.26', pattern: /--show-scope/g, allowed: {
    [file('git/transport-config.ts')]: 1,
  } },
  { name: '--no-object-names', since: '2.31', pattern: /--no-object-names/g, allowed: {
    [file('git/lfs-publication-scan.ts')]: 1,
  } },
  { name: '--no-write-fetch-head', since: '2.29', pattern: /--no-write-fetch-head/g, allowed: {
    [file('git/checkout-objects.ts')]: 1,
    [file('git/refresh-remote-ref.ts')]: 2,
    [file('nodes/satellites-git.ts')]: 2,
  } },
  { name: '--show-object-format', since: '2.29', pattern: /--show-object-format/g, allowed: {
    [file('git/worktree-registry.ts')]: 1,
  } },
  { name: 'stash show --include-untracked', since: '2.32', pattern: /['"]stash['"][^)\]]*?['"]show['"][^)\]]*?['"]--include-untracked['"]/g, include: GIT_CALL_PATH, allowed: {} },
  { name: 'fetch --atomic', since: '2.31', pattern: /['"]--atomic['"]/g, allowed: {
    [file('git/network-operations.ts')]: 1,
  } },
  { name: 'git restore', since: '2.23', pattern: /['"]restore['"]/g, include: GIT_CALL_PATH, allowed: {
    [file('git/service.ts')]: 2,
    [file('git/revert-scope.ts')]: 1,
    [file('machine-work/intake.ts')]: 1,
    'packages/vscode/src/gitService.ts': 3,
  } },
  { name: 'git switch', since: '2.23', pattern: /['"]switch['"]/g, include: GIT_CALL_PATH, allowed: {} },
  { name: 'REBASE_HEAD', since: '2.22', pattern: /'REBASE_HEAD'/g, allowed: {
    [file('git/service.ts')]: 1,
  } },
];

const count = (source, pattern) => (source.match(pattern) ?? []).length;

/** Findings for `[{ file, source }]`, each naming the token, Git version and allowed count. */
export const findGitCompatViolations = (sources, rules = RULES) => {
  const findings = [];
  for (const { file: entry, source } of sources) {
    if (!SOURCE_FILE.test(entry) || OUT_OF_SCOPE.test(entry)) continue;
    for (const rule of rules) {
      if (rule.include && !rule.include.test(entry)) continue;
      const found = count(source, rule.pattern);
      if (found === 0) continue;
      const allowed = rule.allowed[entry] ?? 0;
      if (found > allowed) findings.push({ file: entry, token: rule.name, since: rule.since, found, allowed });
    }
  }
  return findings;
};

const listSources = () => {
  const sources = [];
  const walk = (directory) => {
    for (const entry of readdirSync(path.join(REPO_ROOT, directory), { withFileTypes: true })) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'build') walk(relative);
      } else if (SOURCE_FILE.test(entry.name)) {
        sources.push({ file: relative, source: readFileSync(path.join(REPO_ROOT, relative), 'utf8') });
      }
    }
  };
  for (const root of ROOTS) walk(root);
  return sources;
};

const main = () => {
  const sources = listSources();
  const findings = findGitCompatViolations(sources);
  if (process.argv.includes('--list')) {
    for (const rule of RULES) {
      for (const [entry, allowed] of Object.entries(rule.allowed)) {
        const source = sources.find((candidate) => candidate.file === entry);
        console.log(`${rule.name}: ${allowed} allowed, ${source ? count(source.source, rule.pattern) : 0} found in ${entry}`);
      }
    }
  }
  for (const finding of findings) {
    console.log(`${finding.file}: ${finding.token} needs Git ${finding.since} or newer (${finding.found} found, ${finding.allowed} allowed)`);
  }
  if (findings.length > 0) {
    console.log('\nUse the older form, or retry without the option when Git reports an unknown option, or let lib/fork/git-compat.ts adapt it, then record the call site in scripts/check-git-compat.mjs.');
    process.exit(1);
  }
  console.log(`Git 2.20 compatibility: ${sources.length} host Git source file(s) checked.`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
