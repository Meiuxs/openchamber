# CodeGraph integration

OpenChamber ships a single managed MCP entry (`mcp.servers.codegraph`) backed by
the `@colbymchenry/codegraph` CLI, decides per project whether an index needs to
exist before the agent can use it, and can install and upgrade the CLI itself.

## Why we do not vendor the package

`@colbymchenry/codegraph` carries a native N-API kernel. The server build only
compiles TypeScript (`build-server.mjs`), the offline package bundles nothing
outside `bundleDependencies`, and Electron's `asarUnpack` list does not include
that kernel. Adding it as a dependency would therefore break offline installs
and the desktop build for no gain, so the CLI is located at runtime, in order:

1. `OPENCHAMBER_CODEGRAPH_CLI`
2. the CLI bundled into the package by packaging, when present
3. the managed install written by the installer:
   `<dataDir>/tools/codegraph/versions/<version>`, pointed at by
   `<dataDir>/tools/codegraph/current.json`
4. a per-user CodeGraph bundle installer copy — `CODEGRAPH_INSTALL_DIR` when
   set, `%LOCALAPPDATA%\codegraph\current\...` on Windows, and
   `~/.codegraph/current/...` (the installer's `current` symlink) on Linux and
   macOS — plus the older `~/.local/share/codegraph`, ProgramData and Program
   Files variants
5. an npm/bun/pnpm/Volta/Homebrew global install, including a path derived from
   a `codegraph` shim on `PATH`. On Linux this also covers the distro npm prefix
   (`/usr/lib` on UOS/Kylin) and no-sudo user prefixes (`~/.local/lib`,
   `~/.npm-global/lib`), so an install made in a shell is still found when the
   desktop launch inherited a shorter `PATH`.

When none exists, `codeGraphMcpServers` returns `{}` so OpenCode never sees a
server that cannot start; the settings row offers the install instead. The
managed MCP entry is also withheld while the resolved Node runtime is outside
the supported range, because the CLI would exit immediately.

If the user already defined an MCP server named `codegraph` in their user
config (`OPENCODE_CONFIG_DIR`), `OPENCODE_CONFIG`, or a configured project
config, OpenChamber yields: it does not inject its own entry, keeps the user's
server untouched, and shows a notice in the settings row instead of silently
hiding it.

## Managed install

`install-service.ts` downloads an exact version with npm into
`<dataDir>/tools/codegraph/versions/.staging-*`, using an isolated `.npmrc`,
`--ignore-scripts`, and a temporary npm cache, then renames the staging
directory into place and rewrites `current.json`. Startup removes leftover
`.staging-*` directories from interrupted installs.

- The default version and the minimum supported version live in `version.ts`.
- The settings row offers "Install CodeGraph" when no CLI was found, and
  "Upgrade CodeGraph" / "Uninstall CodeGraph" for a managed install. When a
  non-managed CLI is found but cannot serve the panel — older than the minimum,
  running on an unsupported Node, or failing to report a version at all — the
  row offers installing the managed copy instead, and the confirm dialog says
  the found CLI is left in place and replaced at runtime.
- A failed npm run keeps its output as the log tail. `install-failure.ts` maps
  that tail to a reason (`version-not-found`, `platform-package-missing`,
  `registry-unreachable`, `certificate`, `auth`, `disk-full`, `permission`,
  `integrity`, or `unknown`), so an intranet mirror problem becomes a sentence
  naming the registry, certificate or missing platform package instead of
  "npm exited with code 1".
- After an install, upgrade or uninstall the managed OpenCode config is
  refreshed, the CodeGraph guest service is stopped, and OpenCode is restarted.
  When OpenChamber does not own the OpenCode process (external or
  `OPENCHAMBER_SKIP_OPENCODE_START`), the settings row instead asks the user to
  restart it. `done` returns to `idle` after five seconds; a failed or cancelled
  attempt stays visible with its error and log tail until the next install.
  Uninstalling without naming a version removes every managed version, so an
  older leftover copy cannot silently become active.

## Registries and enterprise mode

`npm/npm-registry-config.ts` resolves the registry from the enterprise policy,
the profile, `OPENCHAMBER_NPM_REGISTRY`, the generic npm environment, and the
user `.npmrc`, in that order. Only `http`/`https` URLs without credentials,
query or fragment are accepted.

In enterprise mode only the policy may supply a registry. Without one, the
install is reported as `registry-required` instead of silently falling back to
the public npm registry or a user `.npmrc`.

## Resolution order (`resolve.ts`)

CodeGraph itself only opens an existing `.codegraph/`; it never builds one. The
order therefore mirrors the spec:

The data directory name honors a valid `CODEGRAPH_DIR` override using the same
rules as the CLI (a single plain path segment; invalid values fall back to
`.codegraph`). An index root must contain `codegraph.db` and must not contain
the `.openchamber-incomplete` marker written before a build, so a crashed or
failed build never resolves as an index. A marker left behind is recoverable:
the next index run moves the partial data directory aside and rebuilds fresh.

Decision order:

1. nearest index at or above the directory → use it (`source: direct` for the
   opened directory itself, `source: ancestor` for a parent). The upward walk
   stops at the enclosing Git repository root so an index outside the repository
   cannot leak in; a bare data directory without the database is not an index
   (CodeGraph's own user data directory uses the same name);
2. otherwise, if the directory is a Git repository or declares a workspace
   manifest, scan down (depth ≤ 4, ≤ 64 hits, skipping vendored folders):
   one hit is adopted (`source: subproject`), several become candidates, none
   leaves `empty` with `eligible: true` — the server then indexes the directory
   itself;
3. otherwise (plain folder) direct child directories are listed when they are
   already indexed (`reason: indexed`) or declare a project manifest
   (`reason: manifest`), and nothing is built until the user picks them
   (`empty` carries `eligible: false`).

Indexing a parent that already contains indexed children would create two
disagreeing authoritative copies, which is why step 1 and step 2 never build,
and why the prompt hides "Index the whole project" as soon as any candidate is
an already indexed subproject. Reindex and cleanup accept any root the current
resolution allows, including a root above the opened directory.

## Index, reindex, cleanup and locking

Indexing targets and reindexing use only non-destructive operations:

- `reindex` first tries `codegraph sync <root> --quiet` for an existing healthy
  index. If sync fails, or the target is new/partial, it falls back to a fresh
  build.
- A fresh build (`index` on new or already indexed targets) stops the shared
  project daemon (verified through its socket hello, so a recycled PID is never
  signalled), renames any existing data directory to a hidden
  `.codegraph-openchamber-backup-*` sibling skipped by the CLI scanner, writes
  the incomplete marker, and runs `codegraph init <root> --yes`. On success the
  marker and backup are removed; on any non-zero exit, spawn error or timeout
  the partial directory is deleted and the backup renamed back into place. The
  previous working database is therefore never deleted before the new one is
  complete.
- A CLI timeout terminates the whole child process tree (`taskkill /T /F` on
  Windows, the process group on POSIX) so no orphaned indexer keeps writing.
- Cleanup also stops the daemon before `codegraph uninit --force` (or direct
  removal when the CLI/Node runtime is unavailable), which avoids Windows file
  locks on the database.
- A cross-process lock file under `<dataDir>/codegraph-locks/`, keyed by a hash
  of the canonical project root, serializes index/reindex/cleanup across server
  processes and across different opened directories that resolve to the same
  root. In-process same-directory requests share the pending promise; a busy
  root returns a clear "already running" error. Locks left by a dead process or
  older than 30 minutes are reclaimed.

Status responses echo the caller's directory spelling as `directory` while
decisions, phases and locks stay keyed by the canonical real path. On Windows
the UI normalizes separators and case when selecting cached status and matching
`codegraph-status` events, so `D:/project` and `D:\project` address one entry.

Auto-indexing on status reads is gated by the `codegraphEnabled` setting, the
enterprise `codegraph` policy, an available CLI, a supported Node runtime, and
no running install. After a cleanup the project is left unindexed without being
rebuilt immediately; the settings row offers "Build index" for an eligible
project that has no index. A user `skipped` decision is never overwritten when
a background index finishes.

## Node runtime

OpenCode spawns the MCP command itself, so the command must name a real Node
binary. Under Electron this is `process.execPath` plus
`ELECTRON_RUN_AS_NODE=1`; under the bun-hosted dev server it is `node` (or
`OPENCHAMBER_NODE_BINARY`), because CodeGraph needs `node:sqlite`. When the host
Node is unsupported (25+), the bundled `current/node` shipped by the CodeGraph
installer is used if it falls inside the supported range, as is the Node binary
nested under the npm platform package (`@colbymchenry/codegraph-<platform>-<arch>`).

## Process launch

Every CodeGraph child process runs with `windowsHide: true`. The server can run
detached without a console on Windows; without the option, a version probe,
health check, CLI run, installer verify or guest-service command briefly opens
one.

## Health and resources

`health.ts` runs `codegraph status --json <root>` and reads `index.stale` /
`index.reindexRecommended` and `index.builtWithVersion`. A failed probe keeps
the last successful reading. The settings row shows the actual index root and
whether it is the project itself, a parent project, or a subproject, and warns
above 2 GB of index size with a cleanup action. Health readings are capped in
memory (256 roots, 60 s TTL). Cleanup prefers `codegraph uninit --force` after
stopping the daemon, and deletes the data directory (honoring `CODEGRAPH_DIR`)
directly when the CLI is unavailable or its Node runtime is unsupported.

## Guest instructions and panel

When a workspace is indexed, or a subproject of the opened directory is, the
CodeGraph guest receives an instruction naming the absolute `projectPath` to
pass to `codegraph_explore`. Candidate workspaces list their subprojects by
absolute path, bounded to the instruction size limit; the instruction cache is
capped in memory (256 directories, 10 s TTL).

The panel (`extensions/codegraph`) talks to the CLI through the guest service:
status, search, files, cycles, call graph, impact, and symbol source. Every
child process started by the guest service runs with `DO_NOT_TRACK=1`,
`CODEGRAPH_TELEMETRY=0`, `NO_COLOR=1` and `windowsHide: true`, and from the
queried project directory so CodeGraph does not prepend a working-directory
warning.

The guest service finds CLIs on its own, because it may be the only process that
runs: it reads the managed root and `current.json` passed through
`OPENCHAMBER_CODEGRAPH_MANAGED_ROOT` first, then the same global locations the
server probes. `codegraph node` has no `--json` flag, so `node-output.ts`
parses its Markdown report (header, location, signature, fenced source, trail)
instead of asking for JSON. The server passes
`OPENCHAMBER_CODEGRAPH_NODE_SUPPORTED` / `..._NODE_VERSION`; when the runtime is
outside Node 20–24 the service answers `node-unsupported` (status and every
other route) without spawning a CLI that would exit immediately, and the panel
shows a localized explanation instead of raw stderr.

## Decisions on disk

`codegraph-decisions.json` in the instance data directory records, per real
path, whether the user already answered the prompt (`indexed`, `skipped`,
`dismissed`). Closing the dialog without choosing only suppresses it for the
session, so the question returns on the next open, matching the spec. A cleanup
that leaves an eligible project without an index writes `dismissed` so the
status read does not immediately rebuild it, and clears the decision when
candidate subprojects remain so the chooser can return. A background index
completion does not replace a `skipped` decision. Writes are synchronous
read-modify-write with atomic rename per process; concurrent processes are
last-writer-wins (index operations on one root are serialized by the root lock).

### Why a bare `.codegraph` directory is not an index

CodeGraph's user data directory is `~/.codegraph` on POSIX and holds daemons and
telemetry, while a project index is `.codegraph/codegraph.db`. Treating any
`.codegraph` directory as an indexed project made ordinary projects under the
home directory resolve to the home directory as their index root, matching the
upstream CLI's own `isInitialized` check by requiring `codegraph.db` avoids that
false positive.
