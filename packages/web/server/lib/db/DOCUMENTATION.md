# Database bindings and probes

## Purpose

This module owns the project database bindings exposed under `/api/db/*` and the
OpenCode-hosted dbhub gateway. Bindings store connection metadata without secrets;
the server resolves secrets only while probing or spawning one-shot dbhub processes,
and the OpenCode plugin exposes a fixed tool surface to every session.

## Structure

- `bindings.ts`: v2 project binding records, shared enable records, primary binding,
  and the shared database library under `<data-dir>/dbhub-shared/`.
- `secrets.ts`: protected secret storage with a 0600 data-directory fallback and
  random `dbhsec_` references.
- `migration.ts`: idempotent v1 MCP/TOML to v2 migration.
- `classifier.ts`, `scrub.ts`, `export.ts`: SQL read/write classification, output
  scrubbing, and CSV/JSON export helpers.
- `executor.ts`, `probe.ts`, `dbhub-session.ts`: one-shot TOML generation, stdio MCP
  calls, output bounds, process tree cleanup, and effective-connection probes.
- `gateway-plugin.ts`, `gateway-runtime.ts`, `gateway-service.ts`: generated OpenCode
  plugin, authenticated `/api/openchamber/dbhub/*` routes, approval tokens, and tool
  dispatch.
- `db-v2-routes.ts`, `service.ts`, `session-selection.ts`, `options.ts`, `policy.ts`:
  UI HTTP API, session binding resolution, global options, and session policy text.
- Legacy `binding-config.ts`, `shared-bindings.ts`, `dbhub-probe.ts`, `db-execute.ts`,
  `db-test-routes.ts`, `db-shared-routes.ts` remain for gateway-unavailable runtimes.

## Invariants

- Project metadata stores no secret. TOML generated for a call carries placeholder
  environment references only; real secrets live in the child process environment and
  never enter project files, HTTP reads, logs, or model output.
- A secret is written before the metadata that references it. Failed writes release
  newly created secrets and preserve the previous binding; deleting a binding releases
  only references no longer used.
- Migration writes and verifies the v2 record before removing legacy files or MCP
  entries. A secret-store failure leaves the legacy configuration untouched.
- The generated TOML always declares both `execute_sql` and `search_objects`. Only
  execute_sql carries `readonly` and `max_rows`.
- Read-only bindings execute through readonly TOML and let dbhub reject writes
  natively. Read-only statements on read/write bindings also run through readonly
  TOML. Writes on read/write bindings need a server-issued approval token; the token
  is single use, expires after two minutes, and is revalidated against the binding
  revision and SQL classification after approval.
- Managed permission rules force `dbhub_execute_sql` and `dbhub_configure` to `ask`.
  The safety classifier is bypassed for those actions; only the session `auto`
  permission mode can auto-approve through the existing permission hook.
- Defaults are `defaultMaxRows = 200`, `queryTimeout = 60`, and an export directory
  under `<data-dir>/dbhub-exports/`. Exports are not capped unless the call passes
  `maxRows`; write failures fall back to inline results.
- Every tool call uses a fresh dbhub process with bounded stdout, incremental UTF-8
  decoding, and full process-tree kill on timeout or abort. Temporary TOMLs live under
  `<data-dir>/dbhub/tmp/` and are removed after the call and swept at startup.
- Gateway tool calls resolve the project from `sessionID`; missing session context
  never falls back to process cwd. Source handles are immutable binding ids; explicit
  source wins over session selection, project primary, then the first usable binding.
- Shared definitions are resolved at call time and checked against `projectIds` on the
  server. Updating a shared definition takes effect on the next call without reloading
  OpenCode config.
- Gateway-unavailable projects keep the legacy route path and never receive automatic
  secret write-back. UI reads only metadata and `hasPassword` flags.
- All routes keep `Cache-Control: no-store`, parse bodies with zod and per-route size
  limits, and are mounted behind the existing server API auth gate.
