# Fork runtime

## Ownership

The server-side pieces this fork adds to an otherwise upstream server: the code-graph
wiring and its restart scheduling, the model rate gate, the local issue dispatcher, and
the code-graph guest instructions. `runtime.ts` owns the upstream lifecycle; this module
owns everything the fork attaches to it.

The seam is deliberate. `runtime.ts` is upstream's file and changes several times a week;
it should hold only a call into this module at each point it needs fork behavior, never
the behavior itself.

## Modules

| File | Owns |
|---|---|
| `runtime.ts` | The wiring constructed at server start (rate gate, code-graph, managed config) and the restart scheduler |
| `routes.ts` | The one fork route registration the upstream frame calls: database routes and the branch comparison route |
| `db-routes.ts` | Registering the DB test and shared-binding routes |
| `git-branch-comparison.ts` | Comparing a branch with its base (requested base, recorded parent, then the default branch) and serving it at `/api/git/branch-comparison` |
| `gitlab-issue-runtime.ts` | Constructing and starting the GitLab issue dispatcher, its routes, and shutting both down |
| `managed-mcp.ts` | The managed MCP config file: filtering it out of the source layers, merging its servers into the list, refusing edits to them, and the scope of a folder source |
| `npm-registry-info.ts` | Resolving the registry the settings page shows and which source won (policy, env, profile, npmrc, default) |
| `settings-normalization.ts` | The fork's project fields when persisted settings are normalized |
| `skill-repo-transport.ts` | Parsing a skill repository source (https, plain http only for allowed origins, ssh, shorthand) and building its clone URLs |
| `small-model-session.ts` | Sending the small-model prompt and the session bookkeeping that follows it |
| `source-control-cache.ts` | Invalidating a directory's cached source-control status when a turn settles |
| `guest-clone-trust.ts` | The enterprise install-trust model for guest Git/ZIP sources: the strict public-host and allowlisted-origin checks, the address pinning `http.curloptResolve` needs, and the strict SSH host rule |
| `guest-service-fork.ts` | Building a guest service's environment, including the fork's extra environment entries and the handshake names they may never replace |
| `git-status-cache.ts` | The fork's opt-in cached status read, its directory signature, invalidation, and `createCachedStatus` wrapper the service uses to expose `getStatus`/`invalidateStatusCache` |
| `git-worktree-dependencies.ts` | Linking a checkout's `node_modules` into a worktree and unlinking it before removal |
| `git-worktree-process.ts` | Spawning the worktree start script through the platform shell (`cmd /d /s /c` on Windows, `bash -lc` elsewhere) |
| `git-compat.ts` | The Git 2.20 compatibility layer: capability probe per binary, argument rewrites, the retry safety net at the central Git spawn boundaries, and batched `add --intent-to-add` for untracked paths where `--pathspec-from-file` is unavailable |
| `git-stash-files.ts` | A stash's changed-file count on any Git version: per ref, the tracked diff plus the untracked files in the stash's third parent instead of the Git 2.32 `--include-untracked`, and the bounded batch both hosts call |
| `git-rebase-conflict.ts` | Resolving the active rebase head from `rebase-merge`/`rebase-apply` without the Git 2.22 `REBASE_HEAD` pseudo-ref |
| `worktree-location.ts` | Resolving the worktree root from OpenChamber's `worktreeDirectory` and `worktreePerProjectFolder` settings before OpenCode's `worktree.directory` and the data-dir default |

## Invariants

- Every fork integration constructed at server start comes from here. A new one is added
  as another entry on the returned object, not as code in `runtime.ts`.
- Upstream values the fork needs (settings, policy, client factory, restart, broadcast)
  arrive through `ForkRuntimeOptions` or the `startServer` argument, never by importing
  upstream runtime state.
- State that upstream changes after construction (`isExternalOpenCode`, `managedConfigRuntime`,
  `agentToolRuntime`) is read through a getter at call time. A captured value would go stale.
- Call order at the seam matches the order the previous inline code ran: rate gate, then
  code-graph wiring, then managed config construction.

## Decisions

### Why the branch comparison is a server route

`GitStatus.ahead`/`behind` are relative to the branch's upstream, and `behind` is forced to
zero when the branch has no tracking ref, so they cannot answer "how far is this branch from
the base it was created from". The panel's base precedence (saved override, open change
request base, recorded branch parent, default branch) and the `rev-list --left-right` count
run in one request here, over the existing Git command boundary. The client sends only the
directory, the branch and an optional requested base; every ref is validated as a plain ref
before it reaches Git, so neither a branch name nor a base can arrive as a Git option.
`routes.ts` keeps the upstream frame to one import and one call as fork routes are added.

### Why one module instead of inline wiring in `runtime.ts`

The fork's server wiring used to sit inline in `runtime.ts`, spread over ten hunks in the
hottest upstream file. Every upstream refactor of that file re-opened the same merge.
Moving the construction here leaves `runtime.ts` with one import and one call per seam,
so a merge resolves the same small block each time.

### Why the scheduler lives here and not beside `restartOpenCode`

The restart scheduler needs managed config refresh, guest service stop, restart, and a
broadcast. That is one fork behavior with one owner; keeping it next to the code-graph
wiring it serves is what makes the seam small.

### Why getters instead of values

`isExternalOpenCode`, `managedConfigRuntime`, and `agentToolRuntime` are assigned after
this module is created. Passing their current value would freeze `false`/`null` into the
wiring; a getter reads the assignment when the event happens.

### Why guest install trust is a fork module and not inline in `clone.ts`

The strict host policy is an enterprise-mode customization layered on upstream's
permissive install checks. `clone.ts` keeps upstream's open-mode validation and calls
this module for the strict branch, so an upstream change to the permissive rules still
merges as upstream's code. The module receives upstream's `isHttpsGitUrl` and
`resolveInstallAddresses` as parameters rather than importing them, which keeps the
dependency direction one-way. The one fork conditional left in `parseSshGitUrl`
(`trust.mode === 'open'`) only chooses which branch of the same validation runs; the
strict branch itself is entirely here.

### Why the guest service environment is built in a fork module

The extra environment entries (the built-in CodeGraph CLI and its Node binary) are a fork
addition, and the reserved-name filter that keeps them from replacing the service
handshake belongs with them. `service.ts` keeps upstream's `inheritedServiceEnv` and
passes its result in, so the inherited allowlist stays upstream's to change. The
`extraEnv` option itself stays on `HostLifecycle` and `beginGuestServiceHost` because
`runtime.ts` supplies it at the existing seam.

### Why the status cache is a fork module

The cache is a fork performance feature: the multi-directory batch routes opt in with
`cache: true`, several clients polling one directory share a read, and a turn that
mutates the index clears the entry. Keeping the signature, key and invalidation in
`git/service.ts` put fork state in upstream's hottest file. The module owns the cache
instance; `service.ts` calls it at `getStatus` and after the index mutation queue, and
creates its `getStatus`/`invalidateStatusCache` pair through `createCachedStatus` so
`source-control-cache.ts` shares that instance. The reason the queue invalidates even though a write can leave
`.git/index` untouched (clean and hunk reversal change the working tree) is recorded
here rather than as a comment.

### Why the worktree location is a fork module

OpenChamber's worktree folder setting has to win over OpenCode's `worktree.directory` on both the web server and the VS Code extension, while leaving OpenCode's value and the data-dir folder as fallbacks. Keeping resolution in one module gives both hosts the same relative, home-relative, absolute, and per-repository subfolder rules. Relative paths stay inside each repository; a shared absolute folder gets a repository-named subfolder unless the user turns that off. The settings reader is injected so tests and the web server never read a developer machine's settings file, and the VS Code host plugs in its bridge settings reader.

### Why worktree start and rebase fallback are fork modules

The Windows `cmd /d /s /c` spawn and the `rebase-merge`/`rebase-apply` head fallback
are Git 2.20 and platform compatibility details inside upstream functions. Keeping them
in `git-worktree-process.ts` and `git-rebase-conflict.ts` leaves `git/service.ts` with
one call each, so upstream changes to the bootstrap and conflict flows stay upstream's.
The untracked additions use batched `git add --intent-to-add -- <paths>` in
`git-compat.ts` because `--pathspec-from-file`/`--pathspec-file-nul` need Git 2.25.

### Why the worktree dependency link is a fork module

`linkCheckoutDependencies` and `unlinkCheckoutDependencies` are self-contained; the
`reuseNodeModules` branch that decides between the link and the setup command stays in
`queueWorktreeBootstrap` because it interleaves with upstream's bootstrap state machine.
The module answers whether the link supplies the dependencies; with no link the caller's
setup command still runs, as upstream expects.

### Why Git 2.20 compatibility is one layer at the spawn boundaries

The fork has to run on UnionTech UOS, whose Git is 2.20. Upstream targets much newer Git,
so its files legitimately use options 2.20 does not know. Keeping a try/retry next to each
of those calls spread the same compatibility knowledge across a dozen upstream-owned files:
every upstream edit near a call reopened the merge, and each retry had to be remembered
again. The layer sits where the fork already owns a seam — `execGit`/`spawnGit`,
`network-operations.run`, `satellites-git`'s runner, and the transport-config read — so an
upstream file holds one import and one call, and the rules live in one fork module.

The capabilities are probed once per binary from `git version` and cached. A probe failure
assumes modern Git: a wrong guess only means a rejected call is retried, not that a modern
host pays the legacy path. The retry remains as a safety net when the probe cannot run, and
when it fires it marks the binary legacy so synchronous simple-git spawns adapt from then on;
it only does that when the retry actually changed the arguments. An unrelated failure whose
message merely names an unknown subcommand — a host without git-lfs answering
`git lfs version` — must not demote the whole binary.

simple-git reaches `spawnGit` only under Node, through the module-load hook in
`simple-git-loader.ts`; Bun cannot register that hook, so simple-git starts its own child
process there and the layer never sees those arguments. The two simple-git call sites that
use a rewritten command (revert and unstage in `git/service.ts`) therefore keep their own
`checkout`/`reset` fallback. Under Node the layer translates the call once the capability
probe has resolved (the binary is not loaded eagerly for it); if it has not, the rejection
reaches the same fallback. Under Bun the fallback is the only path that works on Git 2.20.

Only options whose removal leaves the command's meaning unchanged are rewritten
(`--show-scope`, `--no-object-names`, `--no-write-fetch-head`, `fetch --atomic`, and
`restore`/`switch` translated to `checkout`/`reset`). Tokens that change what Git prints or
what a path means (`--path-format=absolute`, `--show-object-format`, `--end-of-options`,
`--git-common-dir` resolution, `GIT_CONFIG_GLOBAL`) are not safe to adapt centrally; the
call site keeps the older form or parses the old output, and the static gate in
`scripts/check-git-compat.mjs` keeps the remaining inline cases accounted for.

Always forcing the legacy path would also work, but it would make every modern host parse
old output and use older commands forever. Probing keeps the modern path exact and confines
the legacy behavior to the hosts that need it.

### Why a stash file count reads two commands

`stash show --include-untracked` answers with every changed file in one command, but Git
added the option in 2.32 and the intranet's 2.20 rejects it with exit 129 — the caller then
reported zero files for a stash that has some. The count therefore comes from two reads on
every Git version: `stash show --name-only` for the tracked changes, and
`ls-tree -r --name-only <ref>^3` for the untracked files a stash keeps as its third parent.
A stash without untracked files has no third parent; that read fails and contributes
nothing. Both hosts share the module (the web server through `countStashFiles`, the VS Code
extension through `countGitStashFiles`), so the per-ref count and its bounded concurrency
exist once.

