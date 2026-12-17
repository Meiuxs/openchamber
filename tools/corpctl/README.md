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
corpctl init --template sso      # or start from a complete OIDC + login-command example
corpctl health                   # check the CLI, registry, and audit directory
corpctl cmdb asset list --limit 20
corpctl cmdb asset get --id A-1001
```

Then store the credential, using the command that matches the system's
`auth.type` (the two are mutually exclusive):

```bash
# auth.type: auto | keychain | env | exec
corpctl auth set cmdb            # read the credential from stdin and store it in the OS credential store
                                 # Bearer/PRIVATE-TOKEN: the token; Basic: base64-encoded user:password; Cookie: "SESSION=abc; csrftoken=xyz"

# auth.type: login | oidc
corpctl auth probe cmdb          # check discovery or the login command without logging in
corpctl auth login cmdb          # run the configured login command or the OIDC device flow
corpctl auth login cmdb --open   # same, and open the verification URL in the browser
corpctl cmdb health              # check connectivity and credentials for one system
```

`auth login` is interactive: a person approves the device in a browser. An
agent should hand the printed URL and code to the user instead of running it.

## Command syntax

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

Unknown commands or option combinations exit with code `2`.

## Credential sources

| `auth.type` | Source | Renewal |
| --- | --- | --- |
| `auto` | OS credential store first, then the environment variable | None |
| `keychain` | OS credential store only | None |
| `env` | The named environment variable | None |
| `exec` | Stdout of a credential helper command | None |
| `login` | Stdout of an external login command, run by `auth login` | None by default; `renewOnUnauthorized: true` adds one re-run on `401` |
| `oidc` | OIDC device authorization grant, run by `auth login` | Automatic refresh before expiry and on `401` |

`auth login <system>` handles both flow-based types. For `login` it runs the
configured command once and stores its trimmed stdout in the OS credential
store. For `oidc` it prints a `verification_uri` and `user_code`, waits for the
device to be approved in a browser, and stores the access token, refresh token,
and expiry. Neither type writes a credential into the registry, command line, or
audit events.

`examples/gitlab-cookie-login.mjs` is a complete `login` helper for a
self-hosted GitLab: it posts the username and password to the sign-in form and
prints `_gitlab_session`, which GitLab's API v4 accepts as a cookie. The helper
also handles 2FA, from a one-time `GITLAB_OTP` or a TOTP secret it computes
codes from. The intranet integration docs pair it with a registry entry and a
troubleshooting guide.

For OIDC, an expired token is refreshed before a request, and an upstream `401`
triggers one refresh and one retry. For `login`, the same one-shot retry happens
only when `auth.login.renewOnUnauthorized` is `true`, which re-runs the helper
and stores the new credential; `create`, an update with `updateMethod: "POST"`,
and `403` never trigger it. A second
`401`, a rejected refresh, or a failed login command exits `3`; there is no
retry loop.

## Global options

Every option accepts both `--name value` and `--name=value`.

| Option | Description |
| --- | --- |
| `--limit <n>` | Page size, an integer from 1 to 200. Defaults to `20`. `list`/`search` only. |
| `--cursor <value>` | Opaque pagination cursor from a previous response. `list`/`search` only. |
| `--fields <a,b>` | Comma-separated response projection. Duplicates are removed. Resource reads only. |
| `--timeout <seconds>` | HTTP request timeout in seconds. Defaults to `30`. Overrides `auth.oidc.timeoutMs` for OIDC calls. |
| `--data <json>` | Inline request body. Write commands only; `delete` sends it as the request body. |
| `--data-file <path>` | Request body read from a file. Write commands only. |
| `--idempotency-key <value>` | Explicit idempotency key for a write. Write commands only. |
| `--dry-run` | Preview a write without sending it. Write commands only. |
| `--confirm` | Actually perform a write. Write commands only. |
| `--json` | Emit the JSON envelope. |
| `--force` | Overwrite existing files during `init`. `init` only. |
| `--template default\|sso` | `init` template: static credentials or an OIDC/login example. `init` only. |
| `--open` | `auth login` only: open the verification URL in the browser. |

`--data` and `--data-file` are mutually exclusive. `--dry-run` and `--confirm`
are mutually exclusive. Options used outside their command scope are rejected
with exit code `2` instead of being ignored.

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
- The registry names local programs for `exec` and `login` credentials, so it
  is an execution surface. Keep it user-owned and reviewed; `auth probe`
  inspects a login command without running it.
- Tokens are never printed to stdout, stderr, audit events, dry-run previews,
  error messages, or URLs.
- Write commands require `--confirm`. Without it the CLI exits with code `6`
  and sends no request.
- Use `--dry-run` to review the method, URL, redacted body, and idempotency key
  before performing a write.
- A confirmed write that succeeds upstream but cannot be audited still prints
  `ok: true` with `meta.auditError` and exits `1`; never retry it blindly.

See [DOCUMENTATION.md](./DOCUMENTATION.md) for the full reference.
