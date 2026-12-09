# corpctl

`corpctl` is a dependency-free command-line client for reaching internal systems
through a declarative registry. Systems, resources, path templates, pagination,
and authentication are described in a JSON registry, so new systems can be
added without changing the CLI.

The tool is designed for user-mode installs: configuration, audit data, and
credentials live under the current user's profile and never require
administrator rights.

## Requirements

- Node.js `>= 24.14.0`
- Network access to the registered systems

`corpctl` uses only Node.js built-in modules and the global `fetch` API.

## Install

```bash
npm install -g @openchamber/corpctl
```

For offline delivery, install the bundled tarball instead:

```bash
npm install -g ./openchamber-corpctl-<version>.tgz
```

## Quick start

```bash
corpctl init                     # write the example registry into your user profile
corpctl health                   # check the CLI, registry, and audit directory
corpctl cmdb asset list --limit 20
corpctl cmdb asset get --id A-1001
```

Then store the credential, using the command that matches the system's
`auth.type` (the two are mutually exclusive):

```bash
# auth.type: auto | keychain | env | exec
corpctl auth set cmdb            # read the credential from stdin and store it in the OS credential store
                                 # Bearer/Basic/PRIVATE-TOKEN: the token; Cookie: "SESSION=abc; csrftoken=xyz"

# auth.type: login | oidc
corpctl auth login cmdb          # run the configured login command or the OIDC device flow
corpctl cmdb health              # check connectivity and credentials for one system
```

## Command syntax

```text
corpctl --help
corpctl --version
corpctl health
corpctl init [--force]
corpctl auth set|login|status|delete <system>
corpctl <system> health|describe
corpctl <system> <resource> list|get|search|create|update|delete [options]
```

Unknown commands or option combinations exit with code `2`.

## Credential sources

| `auth.type` | Source | Renewal |
| --- | --- | --- |
| `auto` | OS credential store first, then the environment variable | None |
| `keychain` | OS credential store only | None |
| `env` | The named environment variable | None |
| `exec` | Stdout of a credential helper command | None |
| `login` | Stdout of an external login command, run by `auth login` | None; re-run `auth login` |
| `oidc` | OIDC device authorization grant, run by `auth login` | Automatic refresh before expiry and on `401` |

`auth login <system>` handles both flow-based types. For `login` it runs the
configured command once and stores its trimmed stdout in the OS credential
store. For `oidc` it prints a `verification_uri` and `user_code`, waits for the
device to be approved in a browser, and stores the access token, refresh token,
and expiry. Neither type writes a credential into the registry, command line, or
audit events.

For OIDC, an expired token is refreshed before a request, and an upstream `401`
triggers one refresh and one retry. A second `401`, a rejected refresh, or a
failed login command exits `3`; there is no retry loop.

## Global options

| Option | Description |
| --- | --- |
| `--limit <n>` | Page size, an integer from 1 to 200. Defaults to `20`. |
| `--cursor <value>` | Opaque pagination cursor from a previous response. |
| `--fields <a,b>` | Comma-separated response projection. Duplicates are removed. |
| `--timeout <seconds>` | Per-request timeout in seconds. Defaults to `30`. |
| `--data <json>` | Inline request body. Write commands only. |
| `--data-file <path>` | Request body read from a file. Write commands only. |
| `--idempotency-key <value>` | Explicit idempotency key for a write. |
| `--dry-run` | Preview a write without sending it. |
| `--confirm` | Actually perform a write. |
| `--json` | Emit the JSON envelope. |
| `--force` | Overwrite existing files during `init`. |

`--data` and `--data-file` are mutually exclusive. `--dry-run` and `--confirm`
are mutually exclusive.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Internal error, or a confirmed write that reached upstream but could not be audited |
| `2` | Invalid arguments or configuration |
| `3` | Not authenticated or not authorized, including a failed login command or OIDC refresh |
| `4` | Resource not found |
| `5` | Upstream service unavailable |
| `6` | Confirmation required for a write |

If a confirmed write succeeds upstream but its audit event cannot be written,
stdout still contains the `ok: true` success envelope with `meta.auditError`,
and the process exits `1`. **Do not retry**: the upstream write may already
have happened. Fix the audit path locally instead.

## Security notes

- Credentials are read from the current user's OS credential store, a
  credential helper command, a controlled environment variable, an external
  login command, or the built-in OIDC device flow. Plain-text credential files
  are not supported.
- Login helper commands receive no secrets through `auth.login.args`; keep the
  credential on stdout and diagnostics on stderr.
- Tokens are never printed to stdout, stderr, audit events, dry-run previews,
  error messages, or URLs.
- Write commands require `--confirm`. Without it the CLI exits with code `6`
  and sends no request.
- Use `--dry-run` to review the method, URL, redacted body, and idempotency key
  before performing a write.
- A confirmed write that succeeds upstream but cannot be audited still prints
  `ok: true` with `meta.auditError` and exits `1`; never retry it blindly.

See [DOCUMENTATION.md](./DOCUMENTATION.md) for the full reference.
