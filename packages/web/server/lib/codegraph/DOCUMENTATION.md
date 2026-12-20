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
server that cannot start; the settings row offers the install instead.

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

1. nearest `.codegraph/` containing `codegraph.db` at or above the directory →
   use it; a bare `.codegraph/` directory without the database is not an index
   (CodeGraph's own user data directory uses the same name);
2. otherwise, if the directory is a Git repository or declares a workspace
   manifest, scan down (depth ≤ 4, ≤ 64 hits, skipping vendored folders):
   one hit is adopted, several become candidates, none leaves `empty` with
   `eligible: true` — the server then indexes the directory itself;
3. otherwise (plain folder) no index is scanned for. Only direct child
   directories that declare a project manifest are listed, and nothing is built
   until the user picks them (`empty` carries `eligible: false`).

Indexing a parent that already contains indexed children would create two
disagreeing authoritative copies, which is why step 1 and step 2 never build,
and why the prompt hides "Index the whole project" when every candidate is an
already indexed subproject. Reindex and cleanup accept any root the current
resolution allows, including a root above the opened directory. Indexing an
already initialized target runs `codegraph index`; `codegraph init` is only used
for a new target.

Auto-indexing on status reads is gated by the `codegraphEnabled` setting, the
enterprise `codegraph` policy, an available CLI, a supported Node runtime, and
no running install. After a cleanup the project is left unindexed without being
rebuilt immediately; the settings row offers "Build index" for an eligible
project that has no index.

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
the last successful reading. The settings row warns above 2 GB of index size
and offers a cleanup that deletes the index; it is rebuilt on the next index.
Cleanup prefers `codegraph uninit --force` but deletes `.codegraph/` directly
when the CLI is unavailable or its Node runtime is unsupported.

## Guest instructions and panel

When a workspace is indexed, or a subproject of the opened directory is, the
CodeGraph guest receives an instruction naming the absolute `projectPath` to
pass to `codegraph_explore`. Candidate workspaces list their subprojects.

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
candidate subprojects remain so the chooser can return.

### Why a bare `.codegraph` directory is not an index

CodeGraph's user data directory is `~/.codegraph` on POSIX and holds daemons and
telemetry, while a project index is `.codegraph/codegraph.db`. Treating any
`.codegraph` directory as an indexed project made ordinary projects under the
home directory resolve to the home directory as their index root, matching the
upstream CLI's own `isInitialized` check by requiring `codegraph.db` avoids that
false positive.
