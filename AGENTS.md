# OpenChamber agent guide

Use `communication-style` for human-facing text. Use the reader's preferred language, defaulting to the language of the request. Write repository instructions, code, comments and docs in English. Localized strings use their target language.

A short question, a status check or a routine handoff gets at most 3 sentences, counting anything extra you noticed. The first one answers. Never leave out a problem the reader will run into, something you could not verify or a behavior change they did not ask for: when one of these does not fit in the 3 sentences, add one short sentence for it. Causes, details and offers never extend the limit. Describe what the reader sees in the app and leave out file names, identifiers and commands they did not use themselves.

A question gets an answer and no edits. If the answer is a bug, say so and offer the fix.

## Working a Change

`openchamber-change-discipline` covers proof, isolation and which checks to run. Skill descriptions in `.agents/skills/*/SKILL.md` point to guidance for specific changes. The nearest `DOCUMENTATION.md` under `packages/` and package `README.md` explain contracts the code leaves implicit. Match advice to the runtime, branch and operation.

For wording alone, inspect the text in context before and after, including placeholders and escaping. A string used as a key, path or protocol value affects behavior even if it looks like a label.

Check the affected runtime. A shared component can work in the browser while its desktop bridge fails. Reuse matching evidence. If reproduction fails, use available evidence to isolate the cause, try a fix and check it against the reported symptoms. Say what remains unverified and why.

Fix the cause with the smallest sufficient change. In the same change correct the comment and the sentence in the nearest `DOCUMENTATION.md` that it makes false: search the docs for the old behavior before you finish. Fix small correctness problems you encounter along the way. Report larger incidental problems or address them in a separate authorized PR.

Run concrete cases that could still break the fix.

Shared contracts must define intentional behavior for every applicable runtime: web, desktop, VS Code, hosted mobile, and Capacitor mobile.

Local work and commits need no second agent. Before publishing nontrivial code, the coordinator or solo author arranges one independent `review-changes` review of the finished diff to catch missed callers and edge cases. Count a qualifying review already done.

## Always-On Constraints

- Do not add dependencies unless explicitly requested.
- Never add or log secrets, bearer tokens, pairing credentials, or sensitive user data.
- Launch Google Chrome for automation with `--disable-features=MacAppCodeSignClone` (`scripts/perf/cdp.mjs` does). Without it each launch on macOS copies the 1.4 GB app into `$TMPDIR`, and a killed browser leaves the copy.
- Preserve unrelated worktree changes.
- Several agent sessions often work in the same checkout at once. Never `git stash` to compare against a clean tree or to test something: a stash takes every session's uncommitted work, and a session writing to a stashed file meanwhile makes the pop fail. Compare in a detached worktree instead (`git worktree add --detach /tmp/<name> HEAD`, then `bun install --frozen-lockfile` in it, a few seconds from Bun's cache). Do not symlink this checkout's `node_modules` into it: the workspace links inside (`packages/*/node_modules/@openchamber/*`) resolve back to this checkout, so tests there quietly mix both trees' code, and the source resolver refuses the foreign files.
- `changelog/` is read-only, and a fix, feature, or merged PR lands without a changelog line. Release notes are written only when the maintainer asks to update the changelog, through the `update-changelog` skill.
- Review artifacts (diffs, stats, reports) go under the user's artifacts root at `reviews/<branch>/` — the `artifactsDirectory` setting, or `<data dir>/artifacts` when unset — never inside a worktree or a temporary delivery folder. Worktrees are disposable, so an artifact left there disappears with its cleanup; the automation's delivery notes and diffs already live under the same root in `gitlab-issues/<namespace>/<repo>/`.
- Enforce security and correctness in core/runtime logic, not only UI visibility or prompts.
- Host Git CLI invocations (outside isolated `spaces/`, which stays disabled on intranet and has its own `GIT_VERSION_FLOOR`) must remain compatible with Git 2.20.x (UnionTech UOS intranet environment). Do not rely on Git 2.21+ flags, subcommands, or pseudo-refs without a fallback (such as `git restore`, `git switch`, `--end-of-options`, `--pathspec-from-file`, `--pathspec-file-nul`, `--diff-merges`, `--show-scope`, `--no-object-names`, `--path-format=absolute`, `fetch --atomic`, or `REBASE_HEAD`).

## Correctness Invariants

- Enforce security and correctness in the runtime even when the UI hides an action or a prompt forbids it. Never add or log secrets, bearer tokens, pairing credentials or sensitive user data.
- Shared contracts need explicit behavior across applicable runtimes: web, desktop, VS Code, hosted mobile and Capacitor. Use `ui-api-decoupling` for shared UI data access and OpenCode calls.
- Host and guest import panel contracts from `packages/sdk`. Keep copies out of `packages/ui`. For built-in extensions see `packages/extensions/DOCUMENTATION.md`.
- Use authoritative state. Persisted history can show a session running long after it stopped, so only live channels establish current activity. For session reconciliation follow `sync-state-invariants`.
- Scope every temporary fallback narrowly and clear it when authoritative state arrives.
- Distinguish fetch failure from empty success. Preserve independent results when one entity fails. Define partial results, rollback, cleanup and stale data handling.

## Shared checkout

- Prefer existing dependencies. Routine changes ship without a changelog entry; `update-changelog` covers requested ones.
- Commit finished, proven changes locally on a development branch as needed. Include only your own edits. Publishing, merging, changing `main` and releasing need an explicit request.
- Preserve concurrent edits and staging. Never `git stash` in a shared checkout. It takes other sessions' edits and concurrent writes can break restoration. For isolation run `git worktree add --detach <temp dir>/<name> HEAD`, then `bun install --frozen-lockfile` there. Symlinking `node_modules` mixes both trees through workspace links and can fail source resolution.

Answer in the language you were addressed in; code, comments, and docs stay in English.

Load the `communication-style` skill once, at the start of the session, before your first reply. It stays in context for the rest of the session: every reply, in any language, and every text people read follows it. Later turns use it as loaded; they do not load it again.

## CodeGraph

`.codegraph/` is a local code-graph index (SQLite + a daemon) exposed as the `codegraph` MCP, configured in the IDE's project-level MCP settings — not as a file in this repository. The daemon keeps the index in sync on its own; never re-initialize it. When a session has the `codegraph` tools mounted, prefer them over text search for cross-file navigation: finding definitions, references, call sites, and the blast radius of a change. Text search stays the fallback, and if the tools are missing from a session, the MCP is not mounted there — say so instead of silently searching without it.

## Project Skills

Project skills live in `.agents/skills/*/SKILL.md`, and each skill's `description`
says when it applies. If your tool does not list skill descriptions, read them in
those files before you start. Pure code-reading or explanation needs no
implementation skills unless a specialized subsystem has to be interpreted.

## Validation

`bun run check:changed` is the default code quality check. Local branch and operation guidance determines its scope. Fix new findings without suppressing rules, lowering severity or disguising types.

Run a check as its own command, without `| tail`, `| head` or `| grep`: the pipe returns the filter's exit code, so a failed check looks green. Long output is saved for you. The root `bun run test` ignores a file name and runs everything. One file is `bun test <file>`, or `bunx vitest run <file>` from `packages/web` when it imports `vitest`. Several are `bun run --cwd packages/<package> test <file or folder> ...`.

For a behavior correction, test the behavior directly. Matching source text can pass while the feature is broken.

## Fork and upstream

This checkout is a personal fork: `upstream` is the source repository, `fork`
(github.com/Meiuxs/openchamber) is where work is published. Feature branches push to
`fork`; `upstream` stays read-only. Work meant for the source repository follows
*Pull Request Handoff* below; fork-only work needs no upstream issue or pull request.

To fold an upstream update in: `git fetch upstream`, `git merge upstream/main`, resolve
conflicts, run the full merge gate, land the merge on `main`, and push `main` to
`fork`. Merge rather than rebase: the fork carries long-lived customizations (the
intranet policy features, for example), and one merge per upstream update resolves
those conflicts once. Keep customizations small and layered so future merges stay
cheap. Before an upstream merge, load `upstream-merge` — read
`.agents/skills/upstream-merge/SKILL.md` when your tool does not list project skills —
and follow its `references/merge-test-matrix.md`; a clean merge does not bypass the
matrix. Load `fork-layering` before resolving fork code or growing an upstream-owned
file, and `openchamber-change-discipline` before code changes. `upstream-merge` covers
backup, merge branch, conflict rules, validation, publishing, and shared-checkout
hazards.

Fork-private behavior follows the `fork-layering` skill. Its rule decides every such
change: an upstream-owned file is any path that exists in `upstream/main`, and it may hold
only an import of one fork module, one call into it, or one spread of a fork registry. The
skill names the fork-owned locations, the settings and i18n fragments, and the generated
files the fork does not merge by hand. When fork code has to stay inline, record the file
and its disposition in the skill's `references/upstream-deltas.md`; `bun run check:changed`
runs `scripts/fork-deltas.mjs --check` and fails when a change grows an unrecorded
upstream-owned file. `node scripts/fork-deltas.mjs` prints the current footprint.

## Pull Request Handoff

`.agents/skills/triage-issues/references/product-stances.md` holds reusable maintainer decisions.

The maintainer decides whether a feature exists and how it behaves. A maintainer request or recorded decision settles the behavior it specifies, including a deliberate change to existing behavior. Build and compare isolated local prototypes while choices are open. Resolve choices about defaults, shortcuts, gestures, controls, commands, wording, ordering or grouping before adopting them in the product. This includes turning behavior on or off for everyone. If a bug report appears to describe an intentional safeguard, check its purpose and resolve any open choice before removing it from the product.

Fix crashes, wrong data, incorrect text or terminology and behavior that contradicts what the app promises. For example, a button that does nothing when clicked needs a fix. Giving the same button a second action on long press needs a decision. Performance fixes that preserve behavior need no product decision.

- With the maintainer or anyone with repository access, settle open product questions in the session. No GitHub discussion or link is required.
- Outside contributors should preferably wait for an `accepted` feature request and link it with `Fixes #N` or `Part of #N`. Without one, name the product decision in the PR. It stays open for the maintainer to decide in review.

Before creating or updating a PR, read *Pull Requests* in `CONTRIBUTING.md`. Fill `.github/PULL_REQUEST_TEMPLATE.md` with evidence for the final HEAD.
