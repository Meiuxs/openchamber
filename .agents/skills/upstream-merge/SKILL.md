---
name: upstream-merge
description: Use when bringing upstream/main into this fork, when resolving conflicts from that merge, or when deciding which side of a fork conflict to keep.
---

# Upstream merge

`upstream` is the source repository and stays read-only. Work lands on `main` and is
pushed to `fork`. Upstream releases several hundred commits a week, so merge weekly or
when upstream publishes a release; letting hundreds of commits accumulate turns routine
conflicts into a long merge. Keep moving fork logic out of upstream-owned files per
`fork-layering` and `references/upstream-deltas.md`, starting with the files that
conflict most: `runtime.ts`, the composer submission path, the source board, the
Git/GitLab service modules and the settings registry.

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
bun install                              # regenerates the lock
bun run check:changed -- --base HEAD     # gate for the changed files
node scripts/fork-deltas.mjs --check --base HEAD
node scripts/fork-deltas.mjs --min 20    # review the footprint the merge moved
```

The last command lists every upstream-owned file the fork still occupies. Check that the
merge did not leave a conflict resolved by restoring an inline fork copy, and record any
file that now carries fork code without a seam in `references/upstream-deltas.md`.

Then run the post-merge smoke before the full matrix:

```sh
node scripts/fork-merge-smoke.mjs
```

The smoke covers i18n loading, the settings registry, composer and workspace seams,
draft/diff/database UI, relay message counts, Git 2.20 and worktree helpers, GitLab,
skills sources and install, enterprise policy, and VS Code bridge/Git tests. It catches
seam breaks faster than the full matrix; run it in the isolated WSL environment through
the launcher (`bash scripts/wsl-test-matrix.sh start smoke`, then `status`). A merge
that resolves cleanly but drops a registration (a route, a settings field, an i18n
fragment) still passes type-check, so run these feature tests rather than only the gate.

Follow [references/merge-test-matrix.md](references/merge-test-matrix.md) for the
isolated WSL environment, launcher, preflight checks and the order: `check:changed` and
`fork-deltas`, smoke, `bash scripts/wsl-test-matrix.sh start all`, then the intranet
gate when it applies. Finish every edit before starting the final matrix: each result
only proves the tree it ran against. Run tests through the runner so the real exit
status and per-suite timeouts are recorded.

For any merge touching host Git, GitLab, enterprise policy, or `corpctl`, run the
intranet regression gate and work through
[references/git-gitlab-intranet-checklist.md](references/git-gitlab-intranet-checklist.md):

```sh
node .agents/skills/upstream-merge/scripts/intranet-regression.mjs
```

This repository has no `origin` remote; pass the pre-merge `HEAD` explicitly:
`bun run check:changed -- --base HEAD`.

## Keep main still while verifying

Record `main`'s commit before starting the final matrix and ask other sessions not to
land until this merge is pushed. Check `git rev-parse main` again immediately before
landing. If `main` moved, merge it into the merge branch, resolve any conflicts, and
rerun the static gate, smoke and full matrix on the new candidate; do not report
results from the earlier tree.

## Review before landing

Arrange one independent review of the finished merge diff before publishing it. Tell
the reviewer to compare suspicious changes with the merge base and `upstream/main`
first: upstream deleting an old guard, rewriting an interface or dropping a legacy
overload is not a fork regression unless a fork caller still depends on that behavior.
Ask for the concrete fork caller or failing test, and report only behavior regressions
the fork still relies on.

## Landing

- Merge commits go to `main`; push `main` to `fork`.
- Never push to `upstream`.
- Do not rebase the fork onto upstream. The fork carries long-lived customizations; one
  merge per upstream update resolves them once, while a rebase replays every fork commit
  against a changed base.

## Delivery after landing

When the merge ships as an offline package or the local service must run it, finish
from the landed `main`:

- Build with Bun 1.5 on Linux/WSL: `node scripts/offline-package.mjs`. The Windows Bun is
  older than required, so build there and copy `openchamber-intranet-<version>.zip` and
  the SDK, web and corpctl tarballs back to the delivery checkout.
- On the delivery machine, stop the old instance on the target port, install the three
  tarballs, start with the existing host and port, and verify `/health` reports the
  expected OpenChamber version and runtime. Compare the installed build with the built
  artifact when timestamps are ambiguous.
- Build and verify after the final commit; an earlier package or a still-running old
  process is not evidence for this merge.

`scripts/offline-package.mjs` can also install and restart with
`--install --stop --start --port <port>` where Bun 1.5 is available. On Windows, build
in WSL, copy the artifacts, then stop, install and start locally.

## Where the fork stores its claims

- Rules for new fork code: `fork-layering`.
- Seam list and module boundaries: `packages/web/server/lib/fork/DOCUMENTATION.md`.
