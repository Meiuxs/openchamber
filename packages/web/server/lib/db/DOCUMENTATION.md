# Database bindings and probes

## Purpose

This module owns the project-level database bindings the web server exposes
under `/api/db/*`: the dbhub configuration files a binding runs with, the
one-shot connection probes, SQL execution, and the shared database library.

## Structure

- `binding-config.ts`: writes and removes one `dbhub.toml` per binding under
  `<project>/.opencode/dbhub/`, and stores the project's default binding.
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
- A probe failure is sorted into the three things a user can act on: a
  `config` failure means there was nothing to run, `connection` means the
  database refused the probe, `startup` means dbhub never came up, and
  `timeout` means the probe ran out of time. An exit that matches nothing is
  more likely dbhub failing to start than a database that answered, so it
  classifies as `startup`.
- Probing a candidate TOML persists nothing: the payload goes to a temp
  directory that is removed on every exit path. Probing an existing entry reads
  exactly the `--config` the MCP process will load.
- The project's default binding lives next to the TOMLs in `primary.json`
  instead of inside the MCP entry. Changing it must not rewrite any entry,
  because every entry change restarts the project's opencode instance.
- Removing a binding also clears it as the project default: a deleted binding
  cannot stay selected.
- Route bodies are parsed with zod before the typed module sees them. Nothing
  here is a general file-write API: paths are fixed under the project and the
  binding slug is validated.
- A shared definition's `projectIds` is a visibility rule enforced by the
  client. The shared library itself needs every definition, so the list route
  returns them all.
