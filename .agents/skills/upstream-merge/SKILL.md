---
name: upstream-merge
description: Use when bringing upstream/main into this fork, when resolving conflicts from that merge, or when deciding which side of a fork conflict to keep.
---

# Upstream merge

`upstream` is the source repository and stays read-only. Work lands on `main` and is
pushed to `fork`. Upstream releases several hundred commits a week, so merges happen
often and each one should be routine.

## Before merging

- Merge on `main` in the checkout that owns it — the first entry of `git worktree list`,
  where `main` is checked out — not in a feature worktree. Feature branches take `main`
  afterwards.
- Do not `git stash` to get a clean tree. Several sessions share one checkout; a stash
  takes every session's work and a concurrent write breaks the pop. Commit the work or
  leave it and merge around it.
- Take a backup ref first: `git branch backup/upstream-$(date +%Y%m%d)`. A merge that goes
  wrong after many conflict resolutions is cheaper to restart from a ref than to unpick.

## The merge

```sh
git fetch upstream
git merge upstream/main
```

If conflicts are large, merge on a branch (`merge/upstream-YYYYMMDD`), resolve, verify,
then merge that branch into `main` as one commit. Short-lived conflict-resolution commits
are fine; a half-resolved tree is not.

## Resolving conflicts

| Conflicting location | Keep | Why |
|---|---|---|
| `import ... from './lib/fork/...'` or a `forkRuntime.*` call | fork | The seam is the fork's only attachment point |
| `...FORK_SETTINGS` spread or a `*I18n` fragment import/spread | fork | Removing it silently drops fork behavior |
| Fork feature files (`lib/codegraph`, `lib/local`, `lib/db`, `components/gitlab-runs`, ...) | fork | Upstream does not have them |
| Everything else in an upstream-owned file | upstream | The fork rule says the fork does not own that code |
| `bun.lock` | neither — regenerate | `git checkout --theirs bun.lock` then `bun install` |
| `version` in any `package.json` | fork | The fork versions its own releases |

Conflict markers left in a lock file, locale dictionary, or generated asset are a failed
merge even if the build passes.

### When upstream moved the seam

An upstream refactor of `runtime.ts`, the settings registry, or a route table can delete
the line the fork called. The fix is not to re-add the old code inline: rebuild the seam
call against upstream's new shape, inside the fork module. If the new shape cannot carry
the fork feature, stop and bring "upstream now does X, the fork seam needs Y" to the session.

### When the fork moved code out of an upstream file

`registry.ts` lost its field helpers to `field.ts`, and `runtime.ts` lost its fork wiring
to `lib/fork/runtime.ts`. Upstream may later change the code that now lives in the fork
copy; git reports it as a modify/delete conflict in the upstream file. The resolution is
to port upstream's change into the fork destination by hand, then confirm the destination
reads the same as upstream intends. Never restore the old inline copy to make the conflict
go away: that silently freezes upstream's fix out of the fork.

## After resolving

```sh
bun install                          # regenerates the lock
bun run check:changed                # gate for the changed files
node scripts/fork-deltas.mjs --min 20  # review the footprint the merge moved
```

The last command lists every upstream-owned file the fork still occupies. Check that the
merge did not leave a conflict resolved by restoring an inline fork copy, and record any
file that now carries fork code without a seam in `references/upstream-deltas.md`.

Then run the focused tests for the fork features the merge touched. A merge that resolves
cleanly but drops a registration (a route, a settings field, an i18n fragment) still
passes type-check; run the feature's own tests, not only the gate.

Finish every edit before starting the full matrix below: each result only proves the tree
it ran against. Follow [references/merge-test-matrix.md](references/merge-test-matrix.md)
for the isolated WSL environment, preflight checks and the order: `check:changed` and
`fork-deltas`, `bash scripts/run-test-matrix.sh all`, then the intranet gate when it
applies. Run tests through the runner so the real exit status and per-suite timeouts are
recorded.

For any merge touching host Git, GitLab, enterprise policy, or `corpctl`, run the
intranet regression gate and work through
[references/git-gitlab-intranet-checklist.md](references/git-gitlab-intranet-checklist.md):

```sh
node .agents/skills/upstream-merge/scripts/intranet-regression.mjs
```

This repository has no `origin` remote; pass the pre-merge `HEAD` explicitly:
`bun run check:changed -- --base HEAD`.

## Landing

- Merge commits go to `main`; push `main` to `fork`.
- Never push to `upstream`.
- Do not rebase the fork onto upstream. The fork carries long-lived customizations; one
  merge per upstream update resolves them once, while a rebase replays every fork commit
  against a changed base.

## Where the fork stores its claims

- Rules for new fork code: `fork-layering`.
- Seam list and module boundaries: `packages/web/server/lib/fork/DOCUMENTATION.md`.
