# Internal model rate limit gate

**Date:** 2026-11-22
**Status:** Design settled after review. Implemented.
**Scope:** Web browser and Electron. VS Code shows no rate section and queues nothing. Mobile is excluded.

## Goal

Company internal models are rate limited per personal account, for example 100 requests per 10 minutes, shared by every model that account can reach. OpenChamber must do two things:

- Show the current request rate of each personal account in the work status panel.
- Keep sessions running when the limit is reached, by holding each model request until the account has quota instead of sending requests that fail with 429.

The rate limit must be configurable, and a rate-limited turn must never end in failure.

## Why the wait happens before the request, not after the failure

OpenCode retries a failed attempt at most 10 times, and that budget includes 429s. Waiting for a 10 minute window by retrying would exhaust it and end the turn. The only place a wait costs no attempt is before the request is prepared.

`session.model.request` runs once per attempt, before the transport starts its 300 second header timeout. A wait there is free of that timeout, and a user interrupt interrupts the hook's fiber, so the request is never sent. `session.http.request` runs inside the header timeout, so a wait longer than about 5 minutes makes the attempt fail as a transport timeout, with 3 timeout retries. That is why the gate lives in `model.request`.

## Non-goals

- No change to `d:/Code/opencode`.
- No local reverse proxy and no rewrite of a user's provider configuration.
- No queueing in VS Code or in an external OpenCode (`OPENCODE_HOST`, skip-start). Both never load OpenChamber's managed plugin.
- No mobile surface for the rate section. The mobile status popover keeps its current cards.
- No replacement for `limit-failover`. Account switching and fallback models stay in that module and can be enabled beside this one.
- No persistence of the window across an OpenChamber restart.
- No cross-machine coordination. The deployment is a single machine per account.
- No per-provider limits. The limit belongs to the account.

## Settled decisions

| Decision | Choice |
| --- | --- |
| Which requests are gated | The provider's `baseURL` matches a configured gateway entry |
| Gating hook | `session.model.request`, outside the transport header timeout |
| Where the limit comes from | `policy.json` provides the default and the maximum; user settings may only tighten |
| Account identity | Server resolves by integration ID: OAuth credential ID with access-token alias, token hash for API keys and resolved config keys, provider ID last |
| Retry account lookup | The acquire answer carries `accountKey`; the plugin remembers it per session and provider |
| Window | Sliding window of `windowMinutes`, local count is conservative |
| Gateway headers | Authoritative cap when present, applied when the response body completes |
| Queue mechanism | `acquire` answers `wait` with the next free time; the plugin sleeps and asks again with jitter |
| Priority | Every request kind competes equally |
| 429 handling | Cool the account down, then let the retried attempt pass the gate in the new window |
| Server unreachable | Pass the request and open a 30 second circuit breaker |
| Window persistence | None. A restart may briefly overrun and is corrected by the 429 path |
| Plugin load condition | At least one gateway entry is configured and OpenCode is version 2.2.7 or newer |
| Settings location | Settings → Sessions (Session defaults) |
| Work status section id | `rateLimit`, placed after `usage` |
| Waiting visibility | Work status section plus an inline row above the composer |
| Deployment | One machine per account, no shared counter |

## Runtime scope

- **Web browser:** full feature. The server owns the gate and the UI reads it.
- **Electron:** follows the web server and UI, no separate path.
- **VS Code extension-only runtime:** the managed plugin is never loaded, so nothing is queued. `subscribeOpenchamberEvents` is already a no-op there and the section renders nothing when the status route is unavailable.
- **Mobile:** the section is not added to the mobile status popover.
- **Isolated spaces:** the plugin belongs to the OpenCode process OpenChamber starts for the host. A session inside a space talks to the space server's OpenCode, which loads no gate plugin. Spaces stay uncovered and the panel reads the host server only.
- **OpenCode version:** OpenChamber's minimum is 2.2.4 and its bundled version is 2.3.2. The model and HTTP hooks are present in the 2.2.7 source checkout, so the gate is enabled from 2.2.7. On 2.2.4 to 2.2.6 the settings page says queueing is unavailable and no plugin is materialized. Lowering the floor to 2.2.4 needs a check of that published version and is a follow-up, not part of this change.

## Account identity

The gateway limits the person, not the provider. Since `session.model.request` carries no credential headers, the server resolves the account for the `providerID` the plugin reports:

1. The provider's integration ID from OpenCode's provider list (`readOpenCodeProviders()`, the server-side equivalent of the plugin's `provider.integrationID ?? providerID`), falling back to `providerID` when the list is unavailable. Stored credentials and environment keys are looked up by integration ID; provider options are still read by provider ID.
2. The provider's active stored credential, read through `readOpenCreditEntries()` in `packages/web/server/lib/opencode/auth.ts`:
   - An API-key credential is keyed by its token hash, `key:<sha256(token).slice(0, 16)>`, the same key used for an environment or configured key with that token. Duplicate credentials and mixed storage therefore share one budget.
   - An OAuth credential is keyed `credential:<credentialID>`, which stays stable when an OAuth access token refreshes. Its access token hash is also registered as an alias, so a configured or duplicate credential with the same access token merges into the same live budget.
   - A credential with no readable token keeps `credential:<id>`.
3. The provider's environment key from `projectEnvironmentKeys()`, looked up by integration ID, keyed by token hash.
4. The provider's configured key, `provider.<id>.options.apiKey`, resolved through `resolveConfigApiKey` so `{env:...}` and `{file:...}` work, keyed by token hash. The configured `baseURL` is resolved the same way so gateway matching sees the real address.
5. `provider:<providerID>` when none of the above resolves.

The credential ID is used for OAuth because its access token rotates: hashing the current access token would start a fresh window after every refresh. API keys do not rotate, so hashing them lets a stored key, an environment key and a configured key with one real token share a budget. Duplicate OAuth credentials converge while their access token alias matches; two OAuth credentials refreshed to different tokens can still split, as recorded under residual risks. The secret itself never leaves the server process and is never sent to the UI or the plugin; only token hashes enter account keys or aliases. A failed credential or config read falls through to the next step instead of failing the acquire, so a slow OpenCode never blocks a model request.

The resolution result is cached for 10 seconds, and that cache is invalidated explicitly when limit failover reports an applied move (source and target provider), when a Console borrow ends, or when the user switches the active account. A failover retry therefore resolves the new credential immediately instead of waiting out the TTL. A failover move also carries priority scoped to the target provider and credential, so the carry is consumed only by an acquire resolving that target account. A borrowed Console account is resolved by its credential ID while the primary stays active; the borrow state ends at its reset, when the primary account changes, when the borrowed account runs out or when the user switches accounts, and each path clears or invalidates the gate's borrowed view. An account label travels with the result: the credential's label when present, otherwise the provider name.

When nothing resolves, the provider ID becomes the key. That still counts the provider's traffic, but providers that resolve no secret cannot be merged into one account.

## Window model

### Counting

- A slot is consumed when the server answers `pass`, which happens before the request is prepared.
- The window is the last `windowMinutes` milliseconds. Expired grants are pruned on every read and write.
- `used` is the number of grants in the window, `remaining` is `requests - used`.
- A granted slot whose request then fails before reaching the gateway is still counted. Losing one slot is cheaper than overrunning.

Some requests never pass the gate again: compaction and `generate` retry a prepared request at the effect layer, and a failed WebSocket attempt can fall back to HTTP within the same step. Those extra HTTP requests are not counted. The 429 cooldown is the backstop, and this is recorded under residual risks.

### Header calibration

`session.http.response` fires after the response body has been read, not when the headers arrive. Headers are still read from the response object and reported at that point.

When a response carries rate limit headers, the server stores `{ remaining, resetAt }` for the account:

- The request dimension is read from `x-ratelimit-remaining`, `x-ratelimit-remaining-requests`, `anthropic-ratelimit-requests-remaining` or the standard `ratelimit-remaining`, with the matching reset headers; token counters are ignored.
- A reset header accepts epoch milliseconds when the value is above 1e12, epoch seconds when above 1e9, a Go-style duration, an HTTP date, and a number of seconds from now otherwise.
- Attribution runs first and the clock is read after it, so a slow credential or provider-list read cannot shorten or expire a 429 cooldown.
- While the snapshot is live (`resetAt > now`), permitting uses `min(requests - used, authoritative.remaining)`. When either reaches zero, the account waits until the earlier of the next local grant expiry and `resetAt`.
- The reset parser also records whether the value is relative (duration, seconds from now or a short number) or absolute (epoch time or HTTP date). A later relative reset only lowers `remaining` within the live snapshot and never opens a new window; only an absolute reset with a later `resetAt` starts one, and a report naming an older absolute `resetAt` is ignored. An out-of-order older response therefore cannot widen the current window.
- An unparseable header is ignored, and a response without them leaves the local count in charge.

Because calibration lands at the end of a stream, a long response corrects the count late. Local counting stays conservative in the meantime.

### 429 handling

`session.retry` has no request or credential in its event, so the plugin reports the `accountKey` it received from the last acquire for that session and provider. The server first clears the reported remainder, then sets:

```
limitedUntil = max(now + retryAfterMs, reportedResetAt)
```

when the gateway names a time. `now` is read after account attribution. A later duplicate 429 during a running cooldown may extend its end when it names a later gateway time and never shortens it.

When the gateway names no time at all, the server falls back to the end of the local window (when the oldest grant leaves it, or the current time when there are no local grants) and doubles a short exponential backoff for repeated 429s.

When the plugin has no remembered key, the server resolves the account from the provider as it does for acquire and ignores a 429 whose reported `accountKey` is neither a known state nor the currently resolved account (or one of its aliases), logging `report_ignored_unknown_account`; a late 429 from an old credential after a restart or switch therefore cannot cool the new account. Non-429 reports with an unknown key keep the compatibility attribution to the resolved account. When resolution also fails, every account known for the provider is cooled down. Every acquire for a cooled account waits until `limitedUntil`, and the status carries the value so the panel can show the recovery time.

A 429 does not change `event.decision`; the retried attempt passes the gate as usual.

## Configuration

### Policy file

`policy.json` gains a sibling of the existing fields:

```json
"modelRateLimit": {
  "requests": 100,
  "windowMinutes": 10,
  "gateways": ["http://llm-gw.corp.example.com"]
}
```

Validation lives beside the existing policy schema in `packages/web/server/lib/enterprise-mode.ts`:

- `requests`: integer, 1 to 10000. It is both the default and the maximum.
- `windowMinutes`: integer, 1 to 1440. It is both the default and the maximum.
- `gateways`: at most 50 entries. Each is an `http` or `https` URL with no credentials, query or fragment, normalized to origin plus optional path prefix without a trailing slash.

An invalid `modelRateLimit` object invalidates the policy file the same way other invalid fields do, and the existing `policyError` path reports it.

### User settings

Profile-scoped settings, registered in `packages/ui/src/lib/settings/registry.ts` and sanitized in `packages/web/server/lib/settings/settings-helpers.ts`:

| Key | Type | Range |
| --- | --- | --- |
| `modelRateLimitRequests` | number | 1 to the policy maximum, else 10000 |
| `modelRateLimitWindowMinutes` | number | 1 to the policy maximum, else 1440 |
| `modelRateLimitGateways` | text, one entry per line | same validation as the policy list, at most 50 |

A stored value above the policy maximum is clamped to it by the sanitizer. The settings form refuses such a value with a message instead of silently writing a different number.

The settings snapshot `packages/web/server/lib/settings/settings-registry.json` is regenerated with `bun run settings-registry:generate`.

### Effective configuration

Resolution runs on the server in this order:

1. A valid user value.
2. The policy value.
3. Built-in defaults: 100 requests, 10 minutes, no gateways.

User values are clamped to the policy maximum when the policy defines one. Gateways use the user list when it is non-empty, else the policy list, so clearing the text field cannot switch the gate off. When both are empty the feature is disabled: no plugin is materialized, every route answers `enabled: false`, and no request is delayed.

### Settings UI

A block in Settings → Sessions, below session defaults, with three inputs: requests, window in minutes, and gateways as multi-line text. The block shows the effective source of each value (user, policy, default), shows the policy maximum, and refuses a value above it. It also states that the gate is off while no gateway is configured, and shows the version warning when OpenCode is older than 2.2.7.

## Server module

New module `packages/web/server/lib/rate-gate/`:

- `policy.ts`: config resolution, gateway normalization and matching, account resolution, schemas.
- `runtime.ts`: window state, waiting map, routes, broadcast, plugin materialization.
- `DOCUMENTATION.md`: ownership, invariants, decisions, per the module documentation rule.
- `runtime.test.js`: focused tests.

### State

In memory only, keyed by canonical `accountKey`, with an alias map that routes token-hash and earlier keys to that canonical key:

```ts
type AccountState = {
  label: string | null;
  providerIds: Set<string>;
  grants: number[];
  authoritative: { remaining: number; resetAt: number } | null;
  limitedUntil: number | null;
  consecutive429: number;
  waiters: WaiterEntry[];
  owner: OwnerLease | null; // sessionId, kind, acquiredAt, holdStartedAt, lastHeartbeatAt, leaseUntil, cooldownUntil, activeMembers, requestKey
  fairnessKey: string | null;
  lastActivityAt: number;
};
```

Account resolution results and their secrets are cached separately for 10 seconds, with explicit invalidation on failover, borrow end and account switch. `getOrCreate` canonicalizes through an alias map capped at 4096 entries, merges a provisional `provider:<id>` state, OAuth token aliases and a credential's previous state key (API-key rotation) into the live state, and carries grants, owner, waiters, authoritative snapshot, cooldown and last activity. Merging two owner leases keeps the longer lease (then earlier acquisition), moves any `limitedUntil` into the owner's cooldown/lease, and keeps only same-lineage active members. `status` deletes an idle state with no grants, snapshot, cooldown, waiters or owner after one hour without activity. Acquire, report and status prune expired grants and waiter/owner leases before reading. Both the server lineage map and the plugin parent map cap at 2048 entries while protecting the ancestor chains of active owners, active members, waiters, carried priority and (in the plugin) active requests, heartbeats, stop waiters and remembered acquisitions. Heartbeat and release accept an optional `providerID` to scope to that provider's states; an unnamed provider remains the session-wide idle release. No locking is needed: Node runs the state transitions on one thread.

### Routes

| Route | Body | Answer |
| --- | --- | --- |
| `POST /api/rate-gate/acquire` | `{ providerID, modelID, kind, url?, sessionID }` | `{ action: 'pass', accountKey }`, `{ action: 'pass', gated: false }` or `{ action: 'wait', accountKey, retryAt }` |
| `POST /api/rate-gate/report` | `{ providerID, sessionID, accountKey?, status, retryAfterMs?, remaining?, resetAt? }` | `{ ok: true }` |
| `GET /api/rate-gate/status` | none | `{ enabled, requests, windowMinutes, accounts }` |

`acquire` rules:

- A URL outside every configured gateway answers `pass` with `gated: false`, creates no account and records no slot. When the plugin sends no URL, the server matches the provider's configured base URL.
- With a free slot, the grant is recorded and the answer is `pass` with the account key.
- With no free slot, the answer is `wait` with `retryAt`, the earliest time the account can free a slot, and the session is recorded as waiting for 30 seconds. Every further `wait` answer refreshes that entry. No request is held open on the server.
- The plugin adds 0 to 250 milliseconds of jitter before asking again, so a wake-up crowd does not race on the same instant.

Both write routes reuse `limit-failover`'s authorization: the agent tool request token read from the plugin environment. Unauthorized answers 401 before any state changes.

### Status contract

```ts
type RateGateStatus = {
  enabled: boolean;
  requests: number;
  windowMinutes: number;
  caps: { requests: number | null; windowMinutes: number | null };
  accounts: Array<{
    key: string;
    label: string | null;
    providerIds: string[];
    used: number;
    limit: number;
    remaining: number;
    resetAt: number;
    limitedUntil: number | null;
    authoritative: boolean;
    waiting: Array<{ sessionId: string; until: number }>;
  }>;
};
```

Accounts appear after their first granted request, so a fresh server reports an empty list and the panel shows nothing until a model request happens. That avoids inventing an account before one is seen.

Material changes (grant, cooldown, authority update, first and last waiter) broadcast `openchamber:rate-gate` with the status snapshot, throttled to at most once per second.

## Plugin

Managed plugin `openchamber-rate-gate`, materialized the same way as `openchamber-limit-failover` in `packages/web/server/lib/opencode/managed-config-file.ts`. It is listed only while `isRateGateConfigured` holds and OpenCode is at least 2.2.7. The three settings keys join `MANAGED_PLUGIN_SETTINGS_KEYS` so a settings write reloads the managed config, and the enterprise policy watcher already refreshes the same config on a policy edit.

The generated plugin uses no imports, matching the failover plugin.

### Hooks

- `session.model.request`: send `{ providerID, modelID, kind, url: baseURL, sessionID, requestKey }` to `acquire`. On `wait`, sleep until `retryAt` plus jitter and ask again. On `pass` with an account key, remember it under `sessionID` and `providerID`. The loop ends on `pass`, on an ungated answer, when the session goes idle, when the wait deadline passes, or when OpenCode interrupts the fiber. A session event stream watches idle/created/deleted events, clears stale idle marks on a new turn, and tightens the wait deadline to ten minutes after the stream is lost; idle/deadline/error returns release the request key. While the stream is available the deadline is 24 hours and five minutes. An interrupted fiber discards the pending promise and the request is never sent.
- `session.http.response`: report `status` and the rate limit headers, fire and forget with a 5 second timeout.
- `session.retry`: report a 429 with the remembered account key and `retryAfterMs` when present. The plugin leaves `event.decision` untouched.

### Failure behavior

- A network error, a non-2xx answer or a 5 second timeout on `acquire` passes the request, logs once per process, and ignores the gate for 30 seconds. The circuit breaker keeps a broken gate from stalling every session.
- `report` failures never block the response.
- The callback address and token always exist because `createChildEnv` is unconditional, so a disabled agent control tool does not disable the gate.

Plugin cost is one local HTTP round trip per model attempt. Attempts for providers outside the gateway list pay it too, because the server is the only place that knows the current list.

## Work status section

New section id `rateLimit` in `packages/ui/src/components/chat/work-status/sections.ts`, labeled `chat.workStatus.section.rateLimit`, placed after `usage` in the default order.

Rendering:

- Collapsed summary: the tightest account, `used / limit`, and `N 排队` while any session waits.
- Rows, one per account: label, `used / limit`, reset countdown, queued count. An account inside `limitedUntil` shows the restricted state with the recovery time.
- A refresh control beside the section title, matching the usage section.
- No rows when `enabled` is false, when the request fails, or when the account list is empty. The section then renders `null` like the usage section does without providers.

Data: a small store in `packages/ui/src/stores/` with `fetchStatus`, refreshed on the `openchamber:rate-gate` event and on a 30 second interval while the panel is visible. The store exposes `waitingUntil(sessionId)` for the inline row. The event type is added to `packages/ui/src/lib/openchamberEvents.ts`.

## Inline waiting notice

While a session has a waiting entry, a row above the composer shows "等待额度，预计 X 后继续" with the countdown, and disappears when the wait ends. It reuses the placement and visual treatment of `QueuedMessagesStrip`, so it reads as part of the composer rather than as chat history.

The row is not a toast: a disappearing toast is missed during a long wait. It is not a chat message: waiting is not part of the conversation.

New strings for the section, the settings block and the inline row are added to `packages/ui/src/lib/i18n/messages/en.ts` and to all 15 locale dictionaries, since the dictionaries are typed against the English key set.

## Invariants

- A request that passes the gate is counted before it is prepared, so the local count never runs below what the normal path has sent.
- A stored API key, environment key and configured key carrying the same token share one budget; an OAuth credential keeps its id across refreshes and merges with matching token aliases while they match.
- An authoritative remaining value can only tighten the local allowance within one reset window, never widen it, and an older reset window never replaces a newer one.
- A report reads the clock after account attribution, so slow resolution cannot shorten a 429 cooldown.
- A 429 cools the account once, not once per waiting session.
- Waiting consumes no OpenCode retry attempt, because the gate waits before the transport starts.
- Every request kind competes equally; no kind is prioritized or starved.
- An account with no requests creates no state and no UI row.
- The feature is inert until a gateway entry exists, so installing this change alone changes no existing behavior.
- A failing gate passes requests. Availability of the app outranks the limit.
- VS Code never gates and never shows the section.

## Residual risks

- **Restart gap.** A server restart empties the window. Requests may briefly overrun until the gateway answers 429, which the cooldown handles without ending the turn.
- **External usage.** Another client on the same account can consume the quota between two grants. The first affected request takes a 429 and the account cools down; that turn waits one window.
- **Uncounted re-sends.** Compaction and `generate` retries at the effect layer, and a WebSocket to HTTP fallback, send extra requests that do not pass the gate. They are corrected by the 429 path.
- **SDK plugin providers.** A provider loaded through an AI SDK plugin can retry inside the SDK, below both hooks. Internal providers configured as native openai-compatible providers are unaffected.
- **Retry budget.** If the account is exhausted by someone else for 10 consecutive windows, the retried turn can exhaust OpenCode's attempts. The gate makes this require roughly 100 minutes of continuous external saturation.
- **Duplicate account rows.** API-key credentials, environment keys and configured keys with one token are merged into one budget, and OAuth duplicates merge while their access token alias matches. Two OAuth credentials refreshed independently to different tokens can still split into two budgets, and providers that resolve no credential at all fall back to one window per provider ID.
- **Concurrent same-session attribution.** `http.response` and `retry` events carry no request key or credential; the plugin still keeps one remembered account key and URL per `(sessionID, providerID)`, so concurrent primary and auxiliary requests in one session/provider can attribute a response to the latest acquire. The server cannot separate them until OpenCode exposes a request identity on those events.
- **Late old-account 429.** A 429 naming an unknown account key is dropped and logged; a non-429 report with an unknown key stays attributed to the resolved account for older-plugin compatibility. A provider that consistently cannot resolve a credential still shares one `provider:<id>` window.
- **State cleanup.** Idle account states are deleted only when `status` reconciles, so an unqueried process retains empty entries until its next status read. A stored key rotation migrates when the next acquire/report resolves the new token under the same credential ID.

## Testing and verification

Unit tests, `packages/web/server/lib/rate-gate/*.test.js`:

- Sliding window grants exactly `requests` in a window and the next acquire answers `wait` with the earliest free time.
- An authoritative remaining of zero blocks even with local slots left; the block lifts at `resetAt`.
- An authoritative report only tightens within one reset window; an absolute later reset starts a new window, an earlier reset is ignored, and a relative reset never opens a new window after the clock advances.
- `x-ratelimit-*`, `anthropic-ratelimit-*` and standard `ratelimit-*` remaining/reset headers are parsed; reset accepts epoch milliseconds, epoch seconds, durations and seconds from now, and ignores garbage, retaining absolute versus relative kind.
- A 429 sets `limitedUntil` from `Retry-After` and the gateway reset; without gateway times it uses the local window and backoff. A slow account lookup does not shorten the cooldown. A 429 naming an unknown non-current account key is ignored and logged.
- Account states migrate from a provisional `provider:<id>` fallback and across API-key rotation, merge owners/cooldowns/active members with same-lineage filtering, and expire after the idle TTL when no work remains.
- A waiting entry expires after 90 seconds and disappears from the status.
- Resolver cache invalidation covers failover move, account switch and borrow end; failover carry is scoped to the target provider/credential; Console borrow resolution and reporting stay on the borrowed credential; heartbeat/release honor an explicit provider scope.
- Lineage caches protect active owners, waiters, carried priority and active plugin requests beyond 2048 remembered sessions; idle release and request-key release close the in-flight acquire race.
- Config resolution prefers the user value, clamps it to the policy maximum, then falls back to policy and defaults.
- An empty user gateway list falls back to the policy list; both empty disables the gate.
- Account resolution maps `providerID` to integration ID, shares one token-hash budget across stored API-key credentials, environment keys and configured keys with that token, keeps OAuth credentials on their credential ID with an access-token alias, and resolves `{env:...}`/`{file:...}` provider templates.
- Gateway matching accepts the configured prefix and rejects another origin.

End-to-end in an isolated dev instance, per `openchamber-change-discipline` and `references/live-dev-instance.md`:

1. Run a fake internal gateway that counts 100 requests per 10 minutes, sends rate limit headers, and answers 429 past the limit.
2. Point one provider's `baseURL` at it and configure it as a gateway.
3. Drive 120 model requests from sessions. Watch requests 101 onward wait, then all complete, and the work status section show the account near its limit.
4. Force a wait longer than 5 minutes with a small window and a saturated account. Confirm the turn is still running after the transport header timeout would have fired, then completes. This is the regression that justifies gating in `model.request`.
5. Make the gateway answer 429 before the local count reaches the limit. Confirm the account cools down, the inline row and the section show the recovery time, and the turn completes after the reset without a failed turn.
6. Interrupt a session while it waits. Confirm no request reaches the gateway for that attempt.
7. Stop the gate route. Confirm requests pass after the circuit breaker instead of stalling.

Then run `bun run check:changed` on the finished diff, and read `packages/web/server/lib/rate-gate/DOCUMENTATION.md` against the final code for decisions that changed while building.

## Files touched

- `packages/web/server/lib/rate-gate/policy.ts`, `policy.test.js`, `runtime.ts`, `runtime.test.js`, `server-runtime.ts`, `server-runtime.test.js`, `DOCUMENTATION.md`
- `packages/web/server/lib/enterprise-mode.ts` (policy field)
- `packages/web/server/lib/settings/settings-helpers.ts` (sanitize, clamp and defaults)
- `packages/web/server/lib/settings/settings-runtime.ts` (managed plugin settings keys)
- `packages/web/server/lib/opencode/managed-config-file.ts` (materialize condition and version check)
- `packages/web/server/lib/server-frame/bootstrap-runtime.ts` (route registration)
- `packages/web/server/runtime.ts` (construct the runtime, broadcast, policy watch refresh)
- `packages/ui/src/lib/settings/registry.ts` and the generated `settings-registry.json` files
- `packages/ui/src/components/sections/openchamber/DefaultsSettings.tsx` (settings block)
- `packages/ui/src/components/chat/work-status/sections.ts`, `WorkStatusSectionList.tsx`, `WorkStatusRateLimitSection.tsx` (new)
- `packages/ui/src/components/chat/composer/RateGateWaitingRow.tsx` (new)
- `packages/ui/src/stores/useRateGateStore.ts` (new)
- `packages/ui/src/lib/openchamberEvents.ts` (event type)
- `packages/ui/src/lib/i18n/messages/en.ts` and 14 locale dictionaries
