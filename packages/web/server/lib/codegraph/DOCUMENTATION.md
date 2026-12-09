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
  "Upgrade CodeGraph" / "Uninstall CodeGraph" for a managed install.
- After an install, upgrade or uninstall the managed OpenCode config is
  refreshed, the CodeGraph guest service is stopped, and OpenCode is restarted.
  When OpenChamber does not own the OpenCode process (external or
  `OPENCHAMBER_SKIP_OPENCODE_START`), the settings row instead asks the user to
  restart it.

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

1. nearest `.codegraph/` at or above the directory → use it;
2. otherwise, if the directory is a Git repository or declares a workspace
   manifest, scan down (depth ≤ 4, ≤ 64 hits, skipping vendored folders):
   one hit is adopted, several become candidates, none leaves `empty` with
   `eligible: true` — the server then indexes the directory itself;
3. otherwise (plain folder) no index is scanned for. Only direct child
   directories that declare a project manifest are listed, and nothing is built
   until the user picks them (`empty` carries `eligible: false`).

Indexing a parent that already contains indexed children would create two
disagreeing authoritative copies, which is why step 1 and step 2 never build.
Reindex and cleanup accept any root the current resolution allows, including a
root above the opened directory.

## Node runtime

OpenCode spawns the MCP command itself, so the command must name a real Node
binary. Under Electron this is `process.execPath` plus
`ELECTRON_RUN_AS_NODE=1`; under the bun-hosted dev server it is `node` (or
`OPENCHAMBER_NODE_BINARY`), because CodeGraph needs `node:sqlite`. When the host
Node is unsupported (25+), the bundled `current/node` shipped by the CodeGraph
installer is used if it falls inside the supported range.

## Health and resources

`health.ts` runs `codegraph status --json <root>` and reads `index.stale` /
`index.reindexRecommended` and `index.builtWithVersion`. A failed probe keeps
the last successful reading. The settings row warns above 2 GB of index size
and offers a cleanup that deletes the index; it is rebuilt on the next index.

## Guest instructions and panel

When a workspace is indexed, or a subproject of the opened directory is, the
CodeGraph guest receives an instruction naming the absolute `projectPath` to
pass to `codegraph_explore`. Candidate workspaces list their subprojects.

The panel (`extensions/codegraph`) talks to the CLI through the guest service:
status, search, files, cycles, call graph, impact, and symbol source. Every
child process started by the guest service runs with `DO_NOT_TRACK=1` and
`CODEGRAPH_TELEMETRY=0`.

## Decisions on disk

`codegraph-decisions.json` in the instance data directory records, per real
path, whether the user already answered the prompt (`indexed`, `skipped`,
`dismissed`). Closing the dialog without choosing only suppresses it for the
session, so the question returns on the next open, matching the spec.
