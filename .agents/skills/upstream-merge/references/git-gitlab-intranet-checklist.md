# Git and GitLab intranet merge checklist

Use after resolving conflicts in any merge that touches host Git, the GitLab provider
or issue automation, enterprise policy, or `corpctl`. The fork runs on intranet machines
with Git 2.20 and self-managed GitLab 12.7; upstream targets newer versions.

Sections:

- [Automated gate](#automated-gate)
- [Conflict resolution](#conflict-resolution)
- [Git 2.20](#git-220)
- [GitLab intranet](#gitlab-intranet)
- [Fork regressions to check](#fork-regressions-to-check)
- [Known Windows baseline failures](#known-windows-baseline-failures)

## Automated gate

Run the deterministic regression gate from the repository root:

```sh
node .agents/skills/upstream-merge/scripts/intranet-regression.mjs
```

It runs:

- `node scripts/check-git-compat.mjs` — scans host Git callers in
  `packages/web/server`, `packages/web/bin`, and `packages/vscode/src` for options newer
  than Git 2.20. An `allowed` entry covers a call site that parses the option or retries
  with an older form; never raise a count to silence a new call.
- `node scripts/git-2.20-compat/run.mjs` — compiles the shim that rejects Git 2.21+
  options and runs the Git 2.20 scenarios against throwaway repositories (branch,
  worktree, path-format, show-object-format, no-write-fetch-head, REBASE_HEAD,
  restore/switch, stash untracked count). All scenarios must pass.
- `packages/web` focused Vitest suites: `fork/git-compat.test.ts`,
  `fork/git-stash-files.test.ts`, `skills-catalog/install.test.js`,
  `guests/service-env.test.js`, `gitlab`, `gitlab-issues`, `enterprise-mode.test.js`.
- `packages/vscode`: `bun test src/skillsCatalog.legacy-git.test.js`.
- `tools/corpctl`: all `test/*.test.mjs` files.
- `node scripts/docs/sync-fork-sections.mjs --check` — verifies the 12 localized
  `security.mdx` fork sections match `packages/docs/fork/security-sections.json`.
- `node scripts/docs/validate-docs.mjs` — validates docs frontmatter, sidebar and links.

Then run the normal merge gate:

```sh
bun run type-check
bun run lint
node scripts/fork-deltas.mjs --check --base HEAD
bun run check:changed -- --base HEAD
```

`--base HEAD` works during conflict resolution because `HEAD` is the pre-merge `main`
commit. This repository has no `origin` remote, so the script's default
`origin/main` lookup fails.

## Conflict resolution

- [ ] No conflict markers remain:
      `rg -n '^(<<<<<<< |=======$|>>>>>>> )' --glob '!node_modules' .` returns nothing.
- [ ] Fork seams survived upstream refactors: imports and calls into `lib/fork`, the
      `forkRuntime.*` calls, `FORK_SETTINGS` / `*I18n` spreads, and Git compatibility
      imports. Upstream changes to moved code were ported into the fork module, not
      restored inline.
- [ ] Every `package.json` keeps the fork version; `bun.lock` was regenerated with
      `git checkout --theirs bun.lock` then `bun install`, not hand-merged.
- [ ] Security docs and locale dictionaries keep both upstream and fork content.
      Fork locale keys stay in `*.i18n.ts` fragments aggregated by `fork.i18n.ts`, with
      one import and one `...forkI18n['<locale>']` spread in each locale dictionary.
      Fork security-doc content is generated from `packages/docs/fork/security-sections.json`:
      after resolving `security.mdx` conflicts, run
      `node scripts/docs/sync-fork-sections.mjs` to restore marked sections and
      `node scripts/fork-deltas.mjs --check --base HEAD` / docs sync `--check`.
- [ ] `packages/web/server/lib/settings/settings-keys.ts` includes every upstream setting
      key the fork settings helpers reference.
- [ ] Any new upstream-owned file change with fork code is recorded in
      `references/upstream-deltas.md`; `node scripts/fork-deltas.mjs --check` passes.
- [ ] New fork tests live next to the fork module they cover.

## Git 2.20

- [ ] Static scanner passes. New occurrences of any token below require a real fallback,
      not an allowlist bump: `--path-format=absolute` (2.31), `--end-of-options`
      (2.24), `--pathspec-from-file` / `--pathspec-file-nul` (2.25), `--diff-merges`
      (2.31), `--show-scope` (2.26), `--no-object-names` (2.31), `--no-write-fetch-head`
      / `--show-object-format` (2.29), `fetch --atomic` (2.31), `stash show
      --include-untracked` (2.32), `git restore` / `git switch` (2.23), `REBASE_HEAD`
      (2.22).
- [ ] `git-2.20-compat/run.mjs` reports `10 of 10 Git 2.20 checks passed`.
- [ ] Stash file counts use `stashFileCounts` in `lib/fork/git-stash-files.ts`: tracked
      names from `stash show --name-only`, untracked names from
      `ls-tree -r --name-only <ref>^3`. No `--include-untracked`.
- [ ] Skill repository install keeps the sparse-checkout fallback: try
      `sparse-checkout init --cone` / `--no-cone` and `set`; when that fails, check out
      with `-c core.sparseCheckout=false` instead of returning early.
- [ ] `packages/vscode/src/skillsCatalog.ts` still accepts the injected `gitRunner`, and
      its legacy-Git test passes.
- [ ] Under Bun, simple-git does not pass through the module hook; revert/unstage and
      other Git 2.20 fallbacks remain in the service path.
- [ ] Untracked paths enter the index through batched `git add --intent-to-add -- <paths>`
      in `lib/fork/git-compat.ts`, not `--pathspec-from-file`; `git/service.ts` resolves an
      active rebase head through `lib/fork/git-rebase-conflict.ts` (`rebase-merge`/
      `rebase-apply`), not the 2.22 `REBASE_HEAD` ref; worktree start scripts spawn through
      `lib/fork/git-worktree-process.ts`.

## GitLab intranet

- [ ] Instance identity is the normalized URL origin; HTTPS is required except HTTP
      loopback and exact origins from `allowedInsecureGitOrigins()`. Sub-path deployments
      (`https://host/gitlab`) preserve the path in instance identity and API URLs and
      strip the same prefix from HTTPS clone URLs.
- [ ] Web links lead with the short form: `/group/repo/issues/N`,
      `/group/repo/merge_requests/N`, `/profile/personal_access_tokens`. GitLab 12.7
      answers 404 on `/-/`; keep `/-/` only as parsing patterns for links GitLab emits.
- [ ] Diff reads try `GET .../merge_requests/:iid/diffs` first and fall through to
      `/changes` on 404. Only a successful fallback marks the process's instance as
      pre-15.7; an overflowed `/changes` fails the read.
- [ ] Version probe on 12.7 degrades draft notes, draft `Draft:`/`WIP:` title handling,
      review request-changes, and reviewers without surfacing raw GraphQL failures.
      An unreadable version keeps modern abilities.
- [ ] SSH primary remotes parse in scp and `ssh://` forms (including ports), match the
      stored `gitlab_ssh_host` / `sshUrl` or a `~/.ssh/config` alias, and strip a
      duplicated instance sub-path. HTTPS remotes use the credential lease; SSH uses the
      managed key's `core.sshCommand` or the account SSH config.
- [ ] Issue automation keeps the `类型:` / `目标分支:` header contract, the `ai-ready`
      trigger, and the `openchamber-automation` note marker so a shared bot/triggerer
      account does not hide human commands.
- [ ] Enterprise policy and corpctl behavior still hold: no secret in argv/logs/audit,
      confirmed writes require `--confirm`, `401`/`403` are not blind-retried, and
      refresh/login retries stop after one attempt.

## Fork regressions to check

Run the focused suites for the fork features the merge touched; a clean type-check does
not prove a registration survived.

- [ ] Settings helpers/keys and i18n registry/search: `settings-helpers.test.js`,
      `lib/settings` tests, i18n suites.
- [ ] Runtime seams: `lib/fork/runtime.ts` wraps `guestInstructions` in place and keeps
      CodeGraph guest instructions; guest service env includes locale, callback URL, and
      extra env (`guests/service-env.test.js`).
- [ ] GitLab runs navigation resets `gitlabRunsPageProjectId` (via
      `createForkNavigationSet` in `stores/ui/fork/navigationActionsFork.ts`); CommandPalette
      keeps the GitLab issue/runs commands; project records keep fork fields and membership.
- [ ] Status cache, worktree dependency link, worktree process spawn, active-rebase head,
      untracked intent-to-add batching, stash file count, and OCR/session-page/event forks
      still run through their fork modules; focused `git/service.test.js` and
      `opencode` tests pass.
- [ ] Managed MCP/plugin config keeps both upstream extension-plugin handling and fork
      managed MCP entries.
- [ ] Markdown renderer/link, slash commands, Terminal whole-output attach, small-model
      abort check, skills catalog install, and WorkStatus/MainLayout seams still pass
      their focused tests.

## Known Windows baseline failures

These fail on clean `main` on Windows and are not merge regressions; report them rather
than hiding them:

- `settings-helpers.test.js` packed-tarball test: `spawnSync npm ENOENT`.
- `guests/install.test.js`: zip and git-source uninstall cases leave the copy on Windows.
- `git/stash.test.js`: two `stashPop` line-ending assertions see CRLF.
- `git/service.test.js` and `gitlab` suites may report path/symlink/timeout environment
  failures; compare with the pre-merge baseline before calling one a regression. In the
  full `service.test.js` file, the pathspec-mode `vi.stubEnv` cases can leave
  `GIT_*_PATHSPECS` variables set for later fixtures on Windows
  (`global 'glob' and 'noglob' pathspec settings are incompatible`); run the affected
  groups with `-t` to verify a change independently.
