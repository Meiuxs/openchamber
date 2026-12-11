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
| `db-routes.ts` | Registering the DB test and shared-binding routes |
| `gitlab-issue-runtime.ts` | Constructing and starting the GitLab issue dispatcher, its routes, and shutting both down |
| `managed-mcp.ts` | The managed MCP config file: filtering it out of the source layers, merging its servers into the list, refusing edits to them, and the scope of a folder source |
| `npm-registry-info.ts` | Resolving the registry the settings page shows and which source won (policy, env, profile, npmrc, default) |
| `settings-normalization.ts` | The fork's project fields when persisted settings are normalized |
| `skill-repo-transport.ts` | Parsing a skill repository source (https, plain http only for allowed origins, ssh, shorthand) and building its clone URLs |
| `small-model-session.ts` | Sending the small-model prompt and the session bookkeeping that follows it |
| `source-control-cache.ts` | Invalidating a directory's cached source-control status when a turn settles |
| `guest-clone-trust.ts` | The enterprise install-trust model for guest Git/ZIP sources: the strict public-host and allowlisted-origin checks, the address pinning `http.curloptResolve` needs, and the strict SSH host rule |
| `guest-service-fork.ts` | Building a guest service's environment, including the fork's extra environment entries and the handshake names they may never replace |
| `git-status-cache.ts` | The fork's opt-in cached status read, its directory signature, and invalidation |
| `git-worktree-dependencies.ts` | Linking a checkout's `node_modules` into a worktree and unlinking it before removal |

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
keeps a one-line `invalidateStatusCache` wrapper because `source-control-cache.ts`
shares that instance. The reason the queue invalidates even though a write can leave
`.git/index` untouched (clean and hunk reversal change the working tree) is recorded
here rather than as a comment.

### Why the worktree dependency link is a fork module

`linkCheckoutDependencies` and `unlinkCheckoutDependencies` are self-contained; the
`reuseNodeModules` branch that decides between the link and the setup command stays in
`queueWorktreeBootstrap` because it interleaves with upstream's bootstrap state machine.
The module answers whether the link supplies the dependencies; with no link the caller's
setup command still runs, as upstream expects.

