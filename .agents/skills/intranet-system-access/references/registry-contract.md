# Registry contract

`corpctl` is driven entirely by a user-level JSON registry. The file is created by `corpctl init` at the platform configuration path (`%APPDATA%\CorpCtl\registry.json` on Windows, `~/Library/Application Support/CorpCtl/registry.json` on macOS, `~/.config/corpctl/registry.json` on Linux). Running `corpctl init --force` overwrites an existing registry (the CLI backs it up to `registry.json.bak-<timestamp>`) and needs explicit user confirmation first. One invalid system must not break the others: the CLI reports it as `SYSTEM_INVALID` while keeping valid systems usable.

Top level:

```json
{ "version": 1, "systems": [] }
```

`version` is currently `1`. `systems` is an array; ids must be unique and match `^[a-z][a-z0-9-]{1,31}$`.

## System fields

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | string | yes | Stable identifier used in commands: `corpctl <system> ...`. Lowercase letters, digits, and hyphens. |
| `name` | string | yes | Human-readable display name. |
| `mode` | string | yes | Transport. The current implementation supports `"http"`. |
| `baseUrl` | string | yes | Absolute HTTPS URL including any base path, for example `https://cmdb.corp.example/api`. A trailing slash is optional. Plain HTTP is accepted only with `allowInsecure: true`. |
| `resources` | object | yes | Map of resource name to a resource definition. Must be non-empty. |
| `scopes` | array of strings | no | Scopes this system may use, for example `["read:asset", "write:asset"]`. Defaults to `[]` when omitted; writes are refused when a resource's `scope` is not listed here. Recommended in the template, not required by the validator. |
| `auth` | object | no | Credential source. Defaults to `{"type": "auto"}`. See below. |
| `allowInsecure` | boolean | no | Default `false`. When `false`, a non-HTTPS `baseUrl` is rejected. Set it only for a documented internal exception. |
| `allowLoopback` | boolean | no | Default `false`. When `false`, loopback and link-local hosts are rejected. Enable only for local testing. |
| `readOnlyByDefault` | boolean | no | Documentation of intent only. It does not make resources read-only; writes are always gated by `--confirm` and by each resource's `readOnly`. |
| `risk` | string | no | Free-form risk label such as `low`, `medium`, or `high`, used for audit context. |
| `status` | string | no | Lifecycle label such as `pilot` or `live`, used by the index skill. Recommended in the template, not required by the validator. |
| `owner` | string | no | Team accountable for the integration. Recommended in the template, not required by the validator. |
| `skill` | string | no | Name of the per-system agent skill that documents usage. Indexed by `corp-index`. Recommended in the template, not required by the validator. |

Only `id`, `name`, `mode`, `baseUrl`, and a non-empty `resources` map are enforced by the validator. `owner`, `status`, `skill`, and `scopes` are recommended template fields: the validator accepts a system without them and defaults `scopes` to `[]`.

## Resource fields

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `path` | string | yes | Collection path relative to `baseUrl`, beginning with `/`. Must not contain `//`, backslashes, `?`, `#`, `..` segments, or an absolute URL. |
| `itemPath` | string | yes for get/update/delete | Item path template, for example `/assets/{id}`. Placeholders such as `{id}` are filled from command parameters and URL-encoded. |
| `searchPath` | string | no | Search endpoint, for example `/assets/search`. Defaults to `path` when omitted. |
| `itemsField` | string | no | Dot path to the array inside the response, for example `data.items`. When omitted, the response body is assumed to be the array. |
| `idField` | string | no | Field that identifies an item. When set, it is used to extract the `id` from write responses. |
| `limitParam` | string | no | Query parameter that carries the page size. Defaults to `limit` when omitted. |
| `cursorParam` | string | no | Query parameter that carries the continuation cursor. Defaults to `cursor` when omitted. |
| `updateMethod` | string | no | HTTP method for `update`. Defaults to `PUT`; use `PATCH` when required by the upstream API. `POST` is accepted but never retried after a `401`, because the upstream may already have applied it. |
| `scope` | string | no | Scope required for this resource, for example `read:asset` or `write:asset`. It must be listed in the system's `scopes`; a missing or unlisted scope refuses every write to the resource with exit `3`. Reads are not gated by it. |
| `readOnly` | boolean | no | Default `false`. When `true`, all write verbs are refused for this resource. |
| `allowInsecure` and `allowLoopback` are system-level only | | | They are not duplicated per resource. |

Path rules are enforced before any request: a resource whose `path` or `itemPath` escapes the base path is rejected and the system is marked invalid. `baseUrl` must parse as an HTTP(S) URL and must preserve its base path when requests are built (`https://cmdb.corp.example/api` plus `/assets` becomes `https://cmdb.corp.example/api/assets`).

## Auth

`auth` selects the credential source:

```json
{ "type": "auto" }
```

| `type` | Behavior |
| --- | --- |
| `auto` | Try the OS credential store first, then a controlled environment variable. Fail with an auth error if neither is present. This is the default. |
| `keychain` | Use only the OS credential store (Windows DPAPI, macOS Keychain, Linux Secret Service). |
| `env` | Use only the named environment variable, for example `{"type": "env", "env": "CORPCTL_CMDB_TOKEN"}`. |
| `exec` | Run a configured credential proxy command and read the secret from its stdout. |
| `login` | Run an external login command once, when the user runs `corpctl auth login <system>`; its stdout becomes the credential. With `renewOnUnauthorized: true` a `401` also re-runs it, once. See [login](#login). |
| `oidc` | Run the OIDC device authorization grant (RFC 8628) when the user runs `corpctl auth login <system>`; access and refresh tokens are stored and renewed automatically. See [oidc](#oidc). |

Optional `auth.scheme` (or its alias `auth.header`) selects how the stored secret is sent: `Bearer` (default, `Authorization: Bearer <secret>`), `PRIVATE-TOKEN` (the `PRIVATE-TOKEN` header), `Basic` (`Authorization: Basic <secret>`, where `<secret>` is the base64-encoded `user:password` value stored verbatim), or `Cookie` (the `Cookie` header, with the secret used verbatim). For `Cookie`, the stored secret is the complete cookie string, for example `SESSION=abc123; csrftoken=xyz`. It lives inside the `auth` object, for example `{"type": "env", "env": "CORPCTL_CMDB_TOKEN", "header": "PRIVATE-TOKEN"}`. The scheme applies to `auto`, `keychain`, `env`, `exec`, and `login`; `oidc` always sends `Authorization: Bearer <access token>` and ignores `scheme`/`header`. Tokens are read at request time and must never appear in the registry, command line, audit events, or logs.

### login

`auth.login` configures an external command whose stdout is the credential. The command is run by `corpctl auth login <system>`, and by a request path only when `renewOnUnauthorized` is `true`.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `command` | string | yes | Executable to run. It is invoked directly, not through a shell, so `args` are not re-interpreted. |
| `args` | array of strings | no | Arguments passed to `command`. Do not put secrets here: they are visible in the registry and process list. |
| `timeoutMs` | positive integer | no | Maximum run time in milliseconds. Defaults to `120000` (2 minutes). Fractional values are rejected. |
| `renewOnUnauthorized` | boolean | no | When `true`, a `401` from a read, update, delete, or `health` request re-runs the command once, stores the new credential, and retries the request once. Defaults to `false`. `create` (`POST`) and `403` never trigger it. |

```json
{
  "type": "login",
  "login": {
    "command": "/opt/corpctl/bin/cmdb-login",
    "args": ["--system", "cmdb"],
    "timeoutMs": 120000
  }
}
```

`corpctl auth login <system>` runs the command once and stores the trimmed stdout as the system credential in the OS credential store. A non-zero exit, a timeout, or empty stdout exits `3`. stderr is ignored, so a helper must write diagnostics to stderr and the credential alone to stdout. The credential is never written to the registry, command-line arguments, audit events, or logs. With `renewOnUnauthorized: true`, a failed renewal exits `3` without looping; the next call keeps using the stored credential until `auth login` succeeds. Enable it only for a helper that runs unattended: no terminal prompt, and any MFA covered by a TOTP secret the helper can read.

### oidc

`auth.oidc` configures the built-in OIDC device authorization grant. `corpctl auth login <system>` starts the flow, prints a `verification_uri` and `user_code`, and polls until the user approves the device in a browser. On success it stores the access token, refresh token (when issued), and expiry in the OS credential store.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `issuer` | string | conditional | OIDC issuer base URL, for example `https://sso.corp.example`. Discovery reads `{issuer}/.well-known/openid-configuration`. Required unless both explicit endpoints are supplied. |
| `clientId` | string | yes | Public OAuth client id that is allowed to use the device grant. Not a secret. |
| `scopes` | string or array of strings | no | Requested scopes, for example `["openid", "profile"]` or `"openid profile"`. Joined with spaces when sent. Request the minimum the API needs. |
| `audience` | string | no | Optional `audience` value sent on device authorization when the IdP requires one, for example `https://cmdb.corp.example/api`. |
| `deviceAuthorizationEndpoint` | string | conditional | Overrides discovery for the device authorization endpoint. An explicit `tokenEndpoint` with the same override must also be present when `issuer` is omitted. |
| `tokenEndpoint` | string | conditional | Overrides discovery for the token endpoint. Pair it with `deviceAuthorizationEndpoint` when `issuer` is omitted. |
| `timeoutMs` | positive integer | no | Per-request timeout for discovery and token calls, in milliseconds. Defaults to `30000`. |

```json
{
  "type": "oidc",
  "oidc": {
    "issuer": "https://sso.corp.example",
    "clientId": "corpctl-cli",
    "scopes": ["openid", "profile"],
    "audience": "https://cmdb.corp.example/api"
  }
}
```

`issuer`, `deviceAuthorizationEndpoint`, and `tokenEndpoint` follow the same URL policy as `baseUrl`: absolute HTTP(S), no embedded credentials, query string, or fragment, HTTPS unless the system sets `allowInsecure: true`, and no loopback/link-local host unless it sets `allowLoopback: true`. The policy also applies to endpoints returned by discovery, and discovery must report the configured issuer. `auth.env`, `auth.command`, and `auth.args` are rejected when `auth.type` is `login` or `oidc`, so a misplaced static credential source cannot be silently ignored. `corpctl auth probe <system>` performs discovery only (with explicit endpoints configured it reports them without any request) and reports the endpoints; it starts no device authorization and obtains no credential.

The device-authorization response's `verification_uri` and `verification_uri_complete` obey the same HTTPS/loopback host policy. A URL with another scheme is rejected with exit `5` before it is printed or opened, so `auth login --open` never hands a `file:` or `javascript:` URL to the operating system.

Before each request, an expired (or nearly expired) access token is renewed with the stored refresh token. When a read, update, delete, or `health` request returns `401`, `corpctl` renews and retries once: `oidc` refreshes the token, and `login` re-runs its command only when `renewOnUnauthorized` is `true`. `create`, an `update` whose `updateMethod` is `POST`, and any `403` are never retried, because the upstream may already have applied the write. If the retry also returns `401`, the refresh is rejected with `invalid_grant`, the login command fails, or no refresh token exists, the command exits `3`. A refresh that fails with a transport error, `5xx`, or discovery problem exits `5` and is retryable. With `login` renewal left at its default (`false`), a `401` exits `3` and requires `corpctl auth login <system>`. There is no further retry after the single renewal. `corpctl auth status <system>` reports the source and, for OIDC, the expiry time without printing the token. `corpctl auth delete <system>` removes the stored tokens. No client secret is stored or supported: the device grant is for public clients.

## Complete example

```json
{
  "version": 1,
  "systems": [
    {
      "id": "cmdb",
      "name": "CMDB",
      "mode": "http",
      "baseUrl": "https://cmdb.corp.example/api",
      "owner": "Platform Operations",
      "status": "pilot",
      "skill": "cmdb",
      "risk": "low",
      "allowInsecure": false,
      "allowLoopback": false,
      "scopes": ["read:asset", "write:asset"],
      "auth": { "type": "auto", "header": "Bearer" },
      "resources": {
        "asset": {
          "path": "/assets",
          "itemPath": "/assets/{id}",
          "searchPath": "/assets/search",
          "itemsField": "data.items",
          "idField": "id",
          "limitParam": "limit",
          "cursorParam": "cursor",
          "updateMethod": "PUT",
          "scope": "read:asset",
          "readOnly": false
        }
      }
    }
  ]
}
```

With this entry, `corpctl cmdb asset list --limit 20` requests `https://cmdb.corp.example/api/assets?limit=20`, while `corpctl cmdb asset update --id a-1 --data '{"owner":"team-a"}' --dry-run` previews a `PUT` to `https://cmdb.corp.example/api/assets/a-1` without sending it. Adding `--confirm` would send it, provided the user approved and the audit path is writable.

## Validation checklist

- Only `id`, `name`, `mode`, `baseUrl`, and a non-empty `resources` map are required; `owner`, `status`, `skill`, and `scopes` are recommended but not enforced.
- `id` is unique and matches the id pattern; `baseUrl` is absolute and HTTPS unless `allowInsecure` is explicitly set.
- Every resource starts its path with `/` and contains no traversal, query, fragment, backslash, or absolute URL.
- Each resource's `scope`, when present, appears in the system's `scopes`; omitting it leaves the resource read-only in practice because writes are refused.
- `auth.type` is one of `auto`, `keychain`, `env`, `exec`, `login`, or `oidc`; `auth.scheme`/`auth.header` is one of `Bearer`, `Basic`, `PRIVATE-TOKEN`, or `Cookie`.
- `auth.type: "login"` requires a non-empty `auth.login.command`; `auth.login.args`, when present, is an array of strings, and `auth.login.timeoutMs`, when present, is a positive integer.
- `auth.type: "oidc"` requires a non-empty `auth.oidc.clientId`. When `auth.oidc.issuer` is absent, both `auth.oidc.deviceAuthorizationEndpoint` and `auth.oidc.tokenEndpoint` must be present. All three obey the `baseUrl` URL policy (`allowInsecure`, `allowLoopback`).
- `auth.oidc.scopes`, when present, is a string or an array of strings; `auth.oidc.audience`, when present, is a string; `auth.oidc.timeoutMs`, when present, is a positive integer. `oidc` always uses Bearer; `auth.scheme`/`auth.header` does not change it.
- `auth.env`, `auth.command`, and `auth.args` are rejected on `login` and `oidc` systems; use `auth.login.command` or the OIDC block instead.
- `login` helper commands must print only the credential to stdout and must not place secrets in `auth.login.args`.
- No secret, token, or real internal hostname is stored in the registry.
- `exec` and `login` make the registry an execution surface. Keep it user-owned and reviewed; `auth probe` inspects a login command without running it.
