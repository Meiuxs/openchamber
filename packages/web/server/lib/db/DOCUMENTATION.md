# Database bindings and probes

## Purpose

This module owns the project-level database bindings the web server exposes
under `/api/db/*`: the dbhub configuration files a binding runs with, the
one-shot connection probes, SQL execution, and the shared database library.

## Structure

- `binding-config.ts`: writes and removes one `dbhub.toml` per binding under
  `<project>/.opencode/dbhub/`, and stores the project's default binding in
  `primary.json` beside those files.
- `dbhub-probe.ts`: boots a one-shot dbhub stdio process against a config file
  and classifies the failure when it cannot answer.
- `dbhub-session.ts`: the stdio MCP session and `npx` package resolution the
  probe runs on.
- `db-execute.ts`: parses and executes SQL against a binding.
- `shared-bindings.ts`: the shared database library persisted in the data
  directory, with one readonly and one readwrite TOML per definition.
- `db-test-routes.ts`, `db-shared-routes.ts`: Express route registration.

## Invariants

- A binding's TOML is part of the binding, keyed by its MCP entry name. dbhub
  2.x dropped the `--readonly` flag in favour of per-tool configuration, so the
  file carries the mode instead of the command line.
- Binding paths are fixed under the project: the directory must be an absolute,
  existing directory (not a symlink), `.opencode` and `.opencode/dbhub` must be
  real directories inside it (never symlinks), and the target TOML or
  `primary.json` must be a regular file (never a symlink or directory). Writes
  go through a uniquely named temporary file in the same directory with mode
  `0600`, then rename over the target; a failed write removes its temporary
  file. The API is not a general file-write surface, and the binding alias is
  validated against `^[a-z0-9][a-z0-9-]*$`.
- The project's default binding lives next to the TOMLs in `primary.json`
  instead of inside the MCP entry. Changing it must not rewrite any entry,
  because every entry change restarts the project's opencode instance.
  `PUT /api/db/primary` requires a non-empty alias and accepts only bindings
  that currently exist (including shared pointer entries); `readPrimaryBinding`
  ignores aliases whose binding no longer exists. Removing a binding clears
  `primary.json` when it was the default.
- A probe failure is sorted into the three things a user can act on: a
  `config` failure means there was nothing to run, `connection` means the
  database refused the probe, `startup` means dbhub never came up, and
  `timeout` means the probe ran out of time. Startup patterns are matched before
  connection patterns, so an npx install failure that happens to include
  `ECONNREFUSED` is still `startup`. An exit that matches nothing is more
  likely dbhub failing to start than a database that answered, so it
  classifies as `startup`.
- Probing a candidate TOML persists nothing: the payload goes to a temp
  directory that is removed on every exit path, and a cleanup failure is
  swallowed so it cannot replace the probe result. Probing an existing entry
  reads exactly the `--config` the MCP process will load.
- `runDbhubSession` decodes stdout and stderr incrementally with
  `StringDecoder('utf8')`, so multi-byte characters split across chunk
  boundaries survive; stdout lines are bounded by `maxStdoutBytes`. It handles
  `child.stdin` errors and kills the whole process tree (POSIX process group or
  Windows `taskkill /T /F`), waiting for exit.
- Shared definitions live in `<data-dir>/dbhub-shared/` (`OPENCHAMBER_DATA_DIR`
  or `~/.config/openchamber`). The store validates that the directory is
  absolute, ends in `dbhub-shared`, and is a real directory (not a symlink);
  only `<slug>.json`, `<slug>.readonly.toml`, and `<slug>.readwrite.toml` are
  read or written. Field lengths are bounded by the persisted zod schema, so a
  record accepted on create cannot disappear on read. Writes are serialized
  per slug, temporary names are unique, both TOML files and the JSON are
  replaced atomically, and a failed write restores the previous contents. The
  JSON record is the source of truth; the TOML files are validated for
  structure and matching `readonly` mode, and corrupt JSON or TOML is reported
  in `problems` instead of being silently skipped. `projectIds` is omitted when
  empty, meaning all projects; a missing or empty list is equivalent.
- Shared definitions are hub-local. Node and isolated space projects live on
  other runtimes or paths and cannot enable, distribute, or probe shared
  bindings; project directories resolved for `/api/db/*` must be local hub
  directories, and the node/space dispatcher handles isolated paths before
  these routes.
- Route bodies are parsed with zod before the typed module sees them. Requests
  must use `application/json`; malformed JSON gets a JSON error, and body limits
  apply per route (`16kb` for binding/test/probe, `4kb` for primary, `128kb` for
  execute). The URL-encoded parser is skipped for `/api/db` and `/api/db/*`, so
  the global `50mb` URL-encoded parser cannot bypass those limits. Every shared
  route response sets `Cache-Control: no-store` because definitions carry
  credentials, and `openchamber` db route responses are mounted behind the
  server API auth gate.
- `GET /api/db/shared` returns all definitions plus `problems`; visibility
  scoping (`projectIds`) is enforced by the UI, not as an API access boundary.
- The UI duplicate/stale stores are named `useDbBindingStore` (bindings,
  selection, primary), `useDbSharedStore` (shared definitions, `ensureLoaded`,
  `reload`, CRUD, `resetForRuntimeSwitch`), `useDbHealthStore` (probe/health
  cache), and `useSqlExecutionStore` (SQL results). All are reset on runtime
  endpoint switch. Database UI strings live in `db-bindings.i18n.ts` and are
  complete across all 17 locales.
