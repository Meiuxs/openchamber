# CodeGraph integration

OpenChamber ships a single managed MCP entry (`mcp.servers.codegraph`) that
points at an already-installed CodeGraph CLI, and decides per project whether
an index needs to exist before the agent can use it.

## Why we do not vendor the package

`@colbymchenry/codegraph` carries a native N-API kernel. The server build only
compiles TypeScript (`build-server.mjs`), the offline package bundles nothing
outside `bundleDependencies`, and Electron's `asarUnpack` list does not include
that kernel. Adding it as a dependency would therefore break offline installs
and the desktop build for no gain, so the CLI is located at runtime instead:

1. `OPENCHAMBER_CODEGRAPH_CLI`
2. `<packageRoot>/node_modules/@colbymchenry/codegraph/dist/bin/codegraph.js`
3. the installer-managed copy (`%LOCALAPPDATA%\codegraph\current\...` on
   Windows, `~/.local/share/codegraph/current/...` elsewhere)

When none exists, `codeGraphMcpServers` returns `{}` so OpenCode never sees a
server that cannot start; the settings row reports the failure instead.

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

## Desktop and bun hosts

OpenCode spawns the MCP command itself, so the command must name a real Node
binary. Under Electron this is `process.execPath` plus
`ELECTRON_RUN_AS_NODE=1`; under the bun-hosted dev server it is `node` (or
`OPENCHAMBER_NODE_BINARY`), because CodeGraph needs `node:sqlite`.

## Decisions on disk

`codegraph-decisions.json` in the instance data directory records, per real
path, whether the user already answered the prompt (`indexed`, `skipped`,
`dismissed`). Closing the dialog without choosing only suppresses it for the
session, so the question returns on the next open, matching the spec.
