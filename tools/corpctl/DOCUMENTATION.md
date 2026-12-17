# corpctl documentation

This document is the reference for the `corpctl` command-line contract. It
covers argument parsing, the JSON envelope, the error model, exit codes, and
the user-mode security model.

## Design

`corpctl` is a thin, system-agnostic client:

1. A JSON registry describes each system, its resources, path templates,
   pagination parameters, scopes, and authentication mode.
2. Credentials are resolved from the current user's OS credential store, a
   credential helper command, a controlled environment variable, an external
   login command, or the built-in OIDC device authorization flow.
3. A generic HTTP adapter builds requests from the registry and streams
   responses back through a stable JSON envelope.
4. Every write is audited and can be previewed with `--dry-run`.

No system-specific logic is embedded in the CLI. Adding a system means adding
an entry to the registry.

## Requirements

- Node.js `>= 24.14.0`
- No third-party runtime dependencies

## Installation

```bash
npm install -g @openchamber/corpctl
corpctl init
```

`corpctl init` writes the bundled example registry to the current user's
configuration directory. Existing files are preserved unless `--force` is
passed. `--template sso` writes a registry with one complete OIDC entry and one
login-command entry instead of the static-credential sample.

The default registry locations are user-scoped:

| Platform | Location |
| --- | --- |
| Windows | `%APPDATA%\CorpCtl\registry.json` |
| macOS | `~/Library/Application Support/CorpCtl/registry.json` |
| Linux | `~/.config/corpctl/registry.json` |

## Command grammar

```text
corpctl --help
corpctl --version
corpctl health
corpctl init [--force] [--template default|sso]
corpctl auth set|login|probe|status|delete <system>
corpctl auth login <system> [--open]
corpctl <system> health|describe
corpctl <system> <resource> list|get|search|create|update|delete [options]
```

- `health` without a system reports CLI, registry, and audit-directory status
  and does not contact any upstream service.
- `<system> health` checks connectivity and credentials for one system.
- `<system> describe` lists the resources declared in the registry.
- `auth set <system>` reads a single credential line from stdin — a bearer
  token, the base64-encoded `user:password` value for Basic (it is sent
  verbatim after `Basic `), or the complete cookie string for
  `auth.scheme: "Cookie"`. When stdin is a terminal, a one-line prompt on
  stderr says which shape is expected. Credentials are never accepted as
  command-line arguments.
- `auth login <system>` obtains a credential through the configured login flow.
  With `auth.type: "login"` it runs `auth.login.command` once and stores its
  trimmed stdout. With `auth.type: "oidc"` it starts the RFC 8628 device
  authorization grant, prints the `verification_uri_complete` when the IdP
  supplies one (otherwise `verification_uri`) and the `user_code`, waits for
  browser approval, and stores the access token, refresh token, and expiry.
  `--open` additionally opens that URL in the platform browser; a launch
  failure is reported, never fatal. The verification URL must be http(s) and
  obey the system's HTTPS/loopback policy before it is printed or opened.
  Either way the credential goes to the OS credential store, never to the
  registry, argv, or audit events. The action exits `3` when the login command
  fails or returns no credential, or when the device flow is denied, expires,
  or cannot complete.
- `auth probe <system>` checks the configured flow without obtaining a
  credential. For `oidc` it performs discovery (or returns explicitly
  configured endpoints without any request) and reports the two endpoints
  without starting a device authorization. A missing endpoint in the discovery
  document exits `2`, not `5`: it is a configuration error. For `login` it reports the command,
  arguments, timeout, and whether an absolute command path exists, without
  executing it. Static credential types report the same source summary as
  `auth status`. Run it after writing a registry entry, before the first login.
- `auth status <system>` reports whether a credential exists, whether it is
  readable, which backend holds it, and which source would be used. `source` is
  `keychain`, `env`, `exec`, or `null`; `login` and `oidc` credentials live in
  the OS store and report `source: "keychain"` with `login: true` for
  `auth.type: "login"`. For OIDC it also reports the expiry time. A stored
  credential whose shape does not match the configured `auth.type` (for
  example an OIDC blob on a `login` system) is reported as unreadable with
  `kindMismatch: true`. It never returns the secret.
- `auth delete <system>` removes the stored credential and is idempotent. For
  OIDC it removes the stored tokens; the next request needs a new `auth login`.

Any other command combination exits with code `2`.

## Argument parsing

`parseArgv(argv)` returns a command descriptor with one of these shapes:

```js
{ kind: 'help' | 'version', options }
{ kind: 'global-health', options }
{ kind: 'system', system, verb: 'health' | 'describe', options }
{ kind: 'resource', system, resource, verb, options, params }
{ kind: 'auth', action: 'set' | 'login' | 'probe' | 'status' | 'delete', system, options }
{ kind: 'init', options }
```

Every descriptor includes an `options` object with these defaults:

```js
{
  limit: 20,
  cursor: null,
  fields: [],
  timeoutMs: 30000,
  data: null,
  dataFile: null,
  idempotencyKey: null,
  dryRun: false,
  confirm: false,
  json: false,
  force: false,
  template: 'default',
  open: false
}
```

Parsing rules:

- Every option accepts both `--name value` and `--name=value`. Boolean flags
  reject an attached value (`--force=1` is a usage error).
- Unknown `--name value` pairs are collected into `params` and become query or
  path parameters for resource commands.
- An unknown bare `--name` is a usage error.
- Options are scoped to the command that uses them: `--data`, `--data-file`,
  `--dry-run`, `--confirm`, and `--idempotency-key` are write-only;
  `--fields` is accepted only on resource reads (`list`, `get`, `search`);
  `--limit` and `--cursor` only on `list` and `search`; `--force` only on
  `init`; `--template` only on `init`; `--open` only on `auth login`. An
  option outside its scope is a usage error instead of being ignored.
- Extra positional arguments are rejected without echoing their value.
- `--limit` must be an integer between `1` and `200`.
- `--fields` is split on commas, trimmed, and deduplicated while preserving
  order.
- `--timeout` is given in seconds and stored as milliseconds; it must be
  greater than zero. It applies to resource requests, `<system> health`, and
  OIDC discovery/token/refresh calls. An explicit `--timeout` overrides
  `auth.oidc.timeoutMs`; a `login` helper keeps its own `auth.login.timeoutMs`.
- `--data` accepts inline JSON and is allowed only for `create`, `update`, and
  `delete` commands.
- `--data` and `--data-file` are mutually exclusive.
- `--dry-run` and `--confirm` are mutually exclusive.
- `--template` is accepted only by `init`, with `default` or `sso`.
- `--open` is accepted only by `auth login`.

Invalid arguments raise a `CorpctlError` with code `USAGE` and exit code `2`.

## JSON envelope

Every command writes a single JSON envelope to stdout.

Success:

```json
{
  "ok": true,
  "data": {},
  "meta": {},
  "error": null
}
```

Failure:

```json
{
  "ok": false,
  "data": null,
  "meta": {},
  "error": {
    "code": "AUTH_FAILED",
    "message": "Upstream authentication failed",
    "retryable": false
  }
}
```

`errorEnvelope` maps any non-`CorpctlError` value to code `INTERNAL` with a
fixed message and never exposes a stack trace or internal details.

`meta.auditError` is present only when the audit event could not be persisted.
For a confirmed write that already reached upstream, stdout still contains the
`ok: true` success envelope (the write happened) and the process exits with
code `1`. **Do not retry**: the upstream write may already have been applied.

## Error model

`CorpctlError` fields:

```js
{
  code: 'AUTH_FAILED',
  message: 'Upstream authentication failed',
  retryable: false,
  exitCode: 3,
  details: null
}
```

`details` is internal metadata. It is not included in the public envelope.

## Exit codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `OK` | Success |
| `1` | `INTERNAL` | Internal error, including a confirmed write that reached upstream but whose audit event could not be persisted |
| `2` | `USAGE` | Invalid arguments or configuration |
| `3` | `AUTH` | Not authenticated or not authorized: no credential, a rejected `auth login` command, a `401` that retry could not recover, or an OIDC refresh rejected with `invalid_grant` |
| `4` | `NOT_FOUND` | Resource not found |
| `5` | `UPSTREAM` | Upstream service unavailable |
| `6` | `CONFIRMATION` | Confirmation required for a write |

## Write safety

- `create`, `update`, and `delete` require `--confirm`. Without it the CLI
  exits with code `6` and sends no request.
- `--data` / `--data-file` supply the JSON request body for a write. When
  `delete` is given a body it is sent with the `DELETE` request; without one
  the request has no body.
- `--dry-run` returns the method, URL, redacted body, and idempotency key
  without sending a request.
- A deterministic `Idempotency-Key` is derived from the system, resource, verb,
  body, and actor unless `--idempotency-key` is supplied.
- Resources marked `readOnly: true` reject writes, and a resource scope must be
  present in the system's granted scopes.
- A confirmed write that succeeds upstream but cannot be audited is reported
  with stdout still at `ok: true` plus `meta.auditError`, and the process exits
  `1`. Do not retry: the upstream write may already have happened.

## Credential handling

| `auth.type` | Credential source | Renewal |
| --- | --- | --- |
| `auto` | OS credential store first, then the controlled environment variable | None; re-run `auth set` |
| `keychain` | OS credential store only | None |
| `env` | The named environment variable | None |
| `exec` | Stdout of the configured credential helper | None |
| `login` | Stdout of `auth.login.command`, run by `auth login` | None by default; with `renewOnUnauthorized: true`, one re-run on `401` |
| `oidc` | OIDC device authorization grant, run by `auth login` | Automatic refresh before expiry and on `401` |

- Tokens are resolved from the OS credential store (Windows DPAPI, macOS
  Keychain, Linux Secret Service), a configured credential helper, the
  `CORPCTL_<SYSTEM>_TOKEN` environment variable, an external login command, or
  the built-in OIDC flow.
- `auth set` reads a static token from stdin so it does not appear in process
  arguments or shell history.
- `auth login` runs the external login command or the OIDC device flow and
  writes the result to the OS credential store. A login command is invoked
  directly, without a shell; its stderr is discarded. For OIDC, the access
  token, refresh token, and expiry are stored together and never printed.
  `examples/gitlab-cookie-login.mjs` shows the whole contract for a web form
  login: CSRF token, form post, optional 2FA, and a cookie printed on stdout.
- Before an OIDC request, an expired or nearly expired access token is refreshed
  with the stored refresh token. An upstream `401` triggers one renewal and one
  retry for reads, updates, deletes, and `health`: OIDC refreshes the token, and
  `login` re-runs `auth.login.command` only when `auth.login.renewOnUnauthorized`
  is `true`, storing the new credential before the retry. `create` and an
  `update` configured with `updateMethod: "POST"` are never retried: if the
  upstream applied the write and then answered `401`, a replay would duplicate
  the record unless the upstream honors `Idempotency-Key`; `403` is a permission
  answer, not a renewal signal. A
  second `401`, a rejected refresh, a failing login command, or a missing
  refresh token exits `3`; a refresh that fails with a transport error, a `5xx`,
  or a discovery problem keeps exit `5` and is retryable. With
  `renewOnUnauthorized` left at its default (`false`), a `login` system is never
  re-run automatically — a `401` exits `3` and requires an explicit `auth login`.
  There is no retry loop.
- OIDC requests never follow redirects: a `3xx` from the IdP is an upstream
  error, so a device code or refresh token submitted in a form body cannot be
  replayed to another host. Discovery must report the configured issuer, and
  every discovered endpoint obeys the system's `allowInsecure`/`allowLoopback`
  policy. Polling never runs faster than once per second.
- Tokens are redacted from audit events, dry-run previews, error messages, and
  URLs. `auth status` reports only presence, source, and (for OIDC) expiry.
- The registry is an execution surface: `auth.type: "exec"` and `"login"` name
  local programs that corpctl runs. Keep the registry user-owned and reviewed;
  do not install one received from an untrusted source. `auth probe` reports a
  login command without running it.

## Development

Run the unit tests and syntax checks from the repository root:

```bash
node --test "tools/corpctl/test/*.test.mjs"
node --check tools/corpctl/bin/corpctl.mjs
```

Node 24 no longer accepts a directory as the `node --test` argument; pass the
glob (quoted so the shell does not expand it) instead of `tools/corpctl/test`.
