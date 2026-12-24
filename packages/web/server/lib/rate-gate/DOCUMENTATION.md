# Rate gate

## Ownership

What keeps model requests to a set of gateways inside a per-account request
budget: the budget accounting (`runtime.ts`), the configuration resolution and
account identity (`policy.ts`), and the managed OpenCode plugin that asks before
each request and reports what the gateway answered (`plugin-source.ts`).

Configuration has two sources, both off by default:

- The enterprise policy file's `modelRateLimit`: `requests`, `windowMinutes` and
  `gateways`. It is read from the file only; there is no environment variable for
  it (`../enterprise-mode.ts`, `readEnterprisePolicy`).
- The user's own `modelRateLimitRequests`, `modelRateLimitWindowMinutes` and
  `modelRateLimitGateways`, set in Settings → Sessions → Request throttle. They
  may only tighten the numbers: the resolver clamps them to the policy maximum.
  A user gateway list replaces the policy list, so a user can point the gate at
  their own gateways; the policy list applies when the field is empty. The
  numbers and the three settings keys are in the fork's managed-plugin settings
  list, so a settings write refreshes the managed config.

The managed config layer lists this plugin only while `isRateGateConfigured`
holds (`../opencode/managed-config-file.ts`), so the plugin loads without a
restart once a gateway is saved.

## Invariants

- A request is counted only when its URL matches a configured gateway. An empty
  gateway list, or a request the plugin reported without a URL, is passed
  through: the gate never blocks a request it cannot attribute to a gateway.
- A report is filtered the same way: a response from a URL outside the
  gateways changes no account state and creates no account row. The response
  report sends the URL of the request that produced it, and the retry report
  sends the address remembered at acquire, so a URL that arrives is always
  checked and removing a gateway takes effect on the next response. A report
  with no URL and a known account key is still attributed for compatibility
  with older plugins, because that key exists only after acquire matched. A
  report with no URL and no known key uses the provider's configured address,
  and is dropped when there is none.
- The window is counted backwards from now, so a grant ages out of the budget
  exactly `windowMinutes` after it was made.
- The provider's integration ID is resolved from OpenCode's provider list the
  way limit failover resolves it (`provider.integrationID ?? providerID`); a
  failed read falls back to the provider ID. Stored credentials and environment
  keys are looked up by that integration ID, while provider configuration is
  read by provider ID. The identity is cached briefly because it is read on
  every request. That cache is invalidated for the source and target provider
  when limit failover reports an applied move, for the provider when a Console
  borrow ends, and for all providers when the user switches the active account
  (`invalidateAccount`), so a retry after a switch never resolves the old
  credential inside the 10 s TTL.
- An active stored API-key credential is keyed by its token hash
  (`key:<hash>`), the same key as an environment or configured key holding that
  token, so duplicate credentials and mixed storage share one budget. An OAuth
  credential stays keyed by `credential:<id>`, which survives token refreshes,
  and carries a token-hash alias so a configured or duplicate credential holding
  the same access token merges into the same live budget. With no resolvable
  secret, a stored credential keeps `credential:<id>` and the fallback is
  `provider:<id>`.
- Provider `apiKey` and `baseURL` configuration values are resolved through
  `resolveConfigApiKey`, so `{env:...}` and `{file:...}` templates read the real
  key and gateway address.
- A gateway's own remaining and reset headers are authoritative: the smaller of
  the local remainder and the reported remainder is used, and a reported reset
  time wins as the end of the window. Each grant spends one from the reported
  remainder too, so a report of "3 left" admits three requests, not every
  request until the reset. The snapshot is per account, not per gateway: a
  report with the same reset time can only lower `remaining`, a later reset time
  starts a new window, and a report naming an older reset time is ignored, so an
  out-of-order response never widens the current window. Gateways with
  independent quotas are outside this model.
- The plugin forwards the raw rate limit headers; the server parses them once.
  It reads the request dimension of four naming styles gateways use
  (`x-ratelimit-remaining`, OpenAI's `x-ratelimit-remaining-requests`,
  Anthropic's `anthropic-ratelimit-requests-remaining`, and the standard
  `ratelimit-remaining`, with the matching reset headers). Token counters are
  ignored: a token remainder is not a request slot.
- `x-ratelimit-reset` arrives in epoch milliseconds, epoch seconds, seconds from
  now, a Go-style duration (`1s`, `1m30s`) or an HTTP date. `retry-after` and
  `retry-after-ms` are read as the gateway's own recovery delay, in seconds, as
  the same duration forms, or as an HTTP date. An older plugin that forwards
  numbers instead of headers still lands correctly. The parser also records
  whether the reset was relative (a duration, seconds from now or a short
  number) or absolute (epoch time or HTTP date). A relative reset in a later
  report can only lower `remaining` within the live snapshot and never opens a
  new window, because the same header naturally points later as the clock
  advances; only an absolute reset newer than the live one starts a new window.
- A 429 marks the account exhausted until the gateway's own recovery time: the
  later of `retryAfterMs` and the reported reset. The end of the local window is
  used only when the gateway named no time at all, because that end is a guess
  about a quota the server does not see. A 429 also drops the reported
  remainder, so an earlier "0 left" report cannot keep the account closed past
  the recovery time the gateway just named. A duplicate 429 during a running
  cooldown may extend its end when it names a later gateway time, and never
  shortens it.
- A report reads the clock after account attribution finishes, so a slow
  credential or provider-list read cannot shorten or expire a 429 cooldown it
  just received.
- Waiting sessions wake in queue order: each `wait` answer pushes the wake-up
  back by its position in the waiting list, so the first waiter gets the freed
  slot instead of losing a race against every other session.
- A debug-level log line records each grant, wait, report and cooldown with the
  account, the counts, the authoritative remainder and the queue position.
- Budgets live in memory. A restart forgets them and the next requests start a
  fresh window.
- `acquire` and `report` require the agent tool token, so spending from the
  budget is reachable only from the managed plugin. `status` answers under the
  app's own session auth instead: the app reads it, and a plugin token is never
  in a browser.
- The plugin runs only where OpenChamber itself starts OpenCode, only outside
  VS Code, and only on OpenCode 2.2.7 or newer: the gate needs
  `session.model.request`, which earlier versions do not fire. The same boundary
  limit failover has.
- The status is announced as `openchamber:rate-gate` with the same snapshot the
  route answers, throttled to one a second. A surface reads the route on mount
  and follows the event after, so a state change is visible without a poll.
- `enabled` is true only when a gateway is configured and this runtime can load
  the plugin. A surface never shows throttling the app cannot perform. The
  status holds a supported answer for five minutes and a failed one for 30 s
  because the probe may spawn the OpenCode CLI. The managed config asks it
  directly, because a cached failure would leave the plugin out of the child's
  configuration.
- The status carries the effective gateway list, so the settings page can tell
  a policy-provided list from an empty one without guessing.
- A report whose account key the server does not know is attributed to the
  account resolved now for non-429 compatibility. A 429 with an unknown key is
  ignored and logged as `report_ignored_unknown_account` unless it names the
  currently resolved account (or one of its aliases), so a late 429 from a
  previous credential after a restart or switch cannot cool the new account.
  Creating an account for a forgotten key would instead leave a row that never
  receives a grant again.
- The plugin stops waiting when OpenCode reports the session idle, and each
  request waits at most 24 hours and five minutes from its own start, then
  passes. The fixed deadline covers the largest window a user can configure.
  Where the event API is unavailable the bound is ten minutes from the
  request's own start; when an available event stream ends while the request is
  waiting, that deadline tightens to ten minutes after the stream ended (the
  old bound against a cancelled turn holding a slot for a day). A request
  started after the stream ended still gets ten minutes from its own start. An
  idle return also releases the in-flight request key so a waiter or owner
  created by the racing acquire does not linger. A session deletion wakes its
  waiters the same way and drops its idle mark once its in-flight requests
  return. A new turn clears any old idle mark for its session before asking.
  While the circuit breaker is open, the plugin sends no reports either: the
  whole gate is off for those 30 s.
- The plugin remembers the account key and the acquire address of the most
  recent 256 session and provider pairs. It is a per-process map read by the
  next response and retry only. Parent mappings are pruned beyond 2048 entries
  but keep the lineage chains of active requests, heartbeats, waiters and
  remembered acquisitions; the server applies the same protection to owner,
  active-member, waiter and carried-priority lineages.
- Each account state carries one owner lease (`sessionId`, `kind`, timestamps,
  `leaseUntil`, cooldown, active lineage members) and an ordered waiter queue.
  Only the owner lineage can take a reserved slot, and only when it is a
  priority kind (`primary` or compaction; `title` and `generate` never hold or
  take a reserved slot). A request from another session, even while quota
  remains, waits and is told a wake-up time bounded by the lease, the fairness
  hold window and `WAITER_POLL_MS`.
- Request keys make concurrent requests from one session distinct queue
  entries. `acquire` refreshes the matching entry without moving it, and
  `release` with a request key removes only that entry, leaving another
  request's owner lease intact. When an owner lease was created by a specific
  request key, releasing that key also drops the lease, which closes the race
  where an idle event lands while the acquire is in flight.
- Heartbeat and release accept an optional `providerID`: when present they only
  touch states serving that provider, and an unnamed provider stays the
  session-wide idle release across states.
- Lineage is shared by parent and child sessions: a child inherits the parent
  owner's lease and priority, and an owner finishing hands the lease to the
  most recently active lineage member before releasing it. Unavailable parent
  information safely degrades to each session being its own lineage, with the
  fairness hold as the starvation bound. Merging two states keeps one owner
  lease (the longer lease, then the earlier acquisition), carries any
  `limitedUntil` cooldown into the owner's `cooldownUntil` and `leaseUntil`, and
  keeps only same-lineage `activeMembers`.
- An owner holds the account until release, heartbeat-expiry, lease TTL or the
  fairness cap. The default hold cap is ten minutes (`MAX_OWNER_HOLD_MS`, one
  default quota window): long enough for the owner's multi-round turn, short
  enough that the oldest different-lineage waiter is promoted if the owner
  never goes idle. The 429 cooldown keeps the owner lease alive and extends it
  through the cooldown; when the cooldown ends the fairness hold window starts
  again so the owner gets the recovered slot first.
- Heartbeats renew the owner lease (and waiter liveness) while a turn is busy
  with tools or a long response. They run only while the session event stream
  is available and stop when it ends; without that stream the server TTL
  reclaims abandoned state. A heartbeat that names a provider renews only the
  state currently serving it (the borrowed credential while a borrow holds,
  otherwise the last active account), never another account state sharing the
  provider. A limit-failover move releases/demotes the source provider's active
  account owner (never an unrelated or target-provider state) and carries
  priority for a short window scoped to the target provider and credential, so
  the same session becomes owner on the new account instead of being blocked by
  another session's lease; a carry is consumed only when the resolved account
  matches its target. With no recorded active account, the move releases every
  provider state except the target credential's state, matched through the
  credential-to-state index so a stored API-key target keyed by token hash is
  excluded too.
- A Console account borrowed by limit failover is resolved explicitly by its
  credential ID while the primary account stays active. The borrowed state
  receives grants and reports for that provider; when the borrow expires, its
  account runs out, the primary account changes, or the user switches accounts,
  the borrow marker is cleared and the next request resolves the active account
  again. Switching to another borrowed credential, ending the borrow, or
  switching accounts clears the previous borrowed state's owner lease and
  waiters (its budget counters stay); a state merged with an active account is
  left alone. The source account's 429 does not block the borrowed account.
- State keys are canonicalized through an alias map with a 4096-entry cap.
  A provisional `provider:<id>` state merges into the resolved real account,
  and a credential ID tracks its last state key so an API-key rotation under
  one credential migrates grants, owner and waiters to the new token-hash state.
  `status` deletes an idle state with no grants, authoritative snapshot,
  cooldown, waiters or owner once it has been inactive for one hour.

## Decisions

### Why an unattributable request is only gated when the plugin reports a URL

The plugin sends the base URL OpenCode resolved for the request. When it sends
none, the server falls back to the provider's `baseURL` from the merged OpenCode
config. If both are missing the server cannot tell whether the request goes to a
gated gateway, and guessing would either throttle traffic the administrator never
gated or leak the decision into a provider that has no budget. Passing the
request keeps the gate inside the gateways an administrator named; the cost is a
request that escapes the budget when no address is available at all, which shows
up as usage above the limit rather than as blocked work.

### Why a user value is clamped instead of refused

The user's number and the policy number mean the same thing, and the policy one
is the ceiling. Clamping at read time keeps a saved value valid when an
administrator lowers the ceiling later, instead of turning the whole gate off or
surfacing a validation error for a number the user cannot see.

### Why stored API keys share a token-hash key while OAuth keeps the credential id

A stored API key does not rotate, so hashing its token gives the same key as
the same token in an environment variable, provider configuration or another
stored credential. Keying it by credential id let two providers holding one real
token keep separate budgets, admitting about twice the limit. OAuth access
tokens rotate, so hashing the current access token would start a new window on
every refresh; the credential id stays the key and the access token is
registered as an alias. Duplicate credentials that hold the same token converge
on one state while that alias matches; independently refreshed OAuth
credentials can split once their tokens diverge, which is the remaining
duplicate-account risk.

### Why provider config templates are resolved before matching

Provider configuration can hold `{env:...}` or `{file:...}` values for `apiKey`
and `baseURL`. Reading the raw option hashed the literal template as a token
and matched the literal template as a gateway address, so a templated gateway
bypassed the gate. `resolveConfigApiKey` already owns those templates for
quota reads, so the rate gate resolves both fields with it.

### Why a report takes its timestamp after attribution

Attributing a report can wait on OpenCode's credential store or provider list.
Reading the clock before that wait stamped a 429 with the time the report
started, so a slow read shortened the cooldown by its own duration or made it
expire before it was recorded. The clock is read after `reportTargets` returns
and before any state changes.

### Why an authoritative report only tightens within one reset window

Responses can arrive out of order, and a successful response carrying a larger
remainder overwrote a tighter snapshot from the same window, widening the
allowance. A report with the same reset time now keeps the smaller remainder, a
later reset time starts a new window, and an older reset time is ignored. The
smaller-of-local-and-reported rule still applies on every read. A relative
reset (`60s`, `6m0s` or a short number) is measured at report time, so after a
later report its computed timestamp is naturally later even though the gateway
did not open a new window; it therefore only lowers `remaining` within the live
snapshot and never starts a window. Only an absolute reset (epoch time or HTTP
date) later than the live snapshot opens one.

### Why account states migrate and expire

A transient credential-store failure falls back to `provider:<id>`, then the
next successful resolution used to create a second state and leave the first
forever. `getOrCreate` now treats the provisional key, OAuth token aliases and
the last state key of a credential ID as candidates: the real account takes the
grants, owner, waiters, authoritative snapshot and cooldown, and the old key
becomes an alias that is remapped or removed. `status` deletes a state that has
had no grants, snapshot, cooldown, waiters or owner for an hour, and the alias
map is capped at 4096 entries so long-running token refreshes cannot grow it
without bound.

### Why a failover move names a target credential and provider

The failover retry arrives inside the resolver's 10 s cache window, so the
server invalidates that cache for both source and target providers before the
next acquire. Carried priority is stored with the move's target provider and
credential ID: an acquire that still resolves the old account leaves the carry
pending and does not touch the old account's owner, and only the target account
can consume it. A Console borrow is resolved by credential ID even though the
primary credential stays active; the borrow lasts until its reset, the primary
changes, the borrowed account runs out or the user switches accounts, and each
of those paths notifies or invalidates the gate so the active account governs
again.

### Why lineage caches protect live work

Both the server and the plugin keep bounded parent maps (2048 entries), and the
old FIFO eviction could drop the parent link of a session that still held an
owner lease, waited in a queue, or carried failover priority. Eviction now
collects the roots referenced by active owners, active members, waiters,
carried-priority entries and (in the plugin) active requests, heartbeats and
remembered acquisitions, keeps their ancestor chains, and only evicts other
entries. This preserves lineage-based handoff and carry matching across long
runs with thousands of sessions.

### Why the budget is kept on the server and not in the plugin

Several OpenCode sessions of one account share one budget, and a switch or a
restart must not create a second budget beside the first. The plugin is a
reporter with no state of its own, so the accounting has exactly one owner.

### Why the status route does not use the plugin token

The account labels and the remaining count are read by the work status panel and
the row above the composer, both of which run with the app's session auth. A
plugin token exists only in the OpenCode child environment, so requiring it on
the read left the panel with a 401 and nothing to draw. The write routes keep the
token because they spend from the budget; the read route changes nothing, and it
is only reachable behind the same auth as the rest of `/api`.

### Why a waiting entry outlives the plugin's sleep

The plugin sleeps up to 60 s between two `acquire` calls, so a shorter entry
would drop out of the status while the request still waits and the row above the
composer would blink off and back on. `WAITING_TTL_MS` is 90 s: long enough to
cover one full sleep plus the round trip, short enough that a plugin that stops
without an idle event disappears from the count within a minute and a half. The
entry also carries the expected release time, so the composer row counts down
to the next slot rather than to the entry's expiry.

### Why the report URL comes from the response request

`session.http.response` carries the `Request` that produced the response, not
the base URL the model request resolved. Reading `event.request.url` is the
only way the server can check the address that actually answered. The retry
event carries no request at all, so the plugin keeps the acquire address beside
the account key and reports that. The no-URL report path remains for older
plugins and for a report whose key was remembered before an update.

### Why the wait ends on the session's idle status

The hook's fiber is interrupted when the turn is cancelled, but the plugin's
own async loop keeps running after that. Watching `session.status` and
resolving the sleep on `idle` stops the loop without waiting for the deadline,
so a cancelled turn does not keep a queue slot or spend a grant on a request
nobody sends. The deadline remains as the bound for a plugin that never sees an
idle event; it covers the largest window a user can configure, 24 hours, plus
five minutes so the last wake-up still finds the freed slot. Without the event
API the loop falls back to ten minutes, the old bound against a cancelled turn
holding a queue slot.

### Why a duplicate 429 may extend but not shorten a cooldown

One 429 produces two reports: the response report carries the gateway headers,
and the retry report may arrive with only the error's retry delay. If the
headerless report lands first, cutting its cooldown short at the second report
would ignore the gateway's own recovery time. A later gateway time therefore
extends the cooldown, while a report with no later time leaves it alone.

### Why a supported probe is cached longer than a failed one

The settings page and the work status read the status on the same 30-second
cycle as the old cache, so a supported answer was recomputed nearly every poll
and spawned the OpenCode CLI. A supported answer rarely changes during a run,
while a failed one may be a transient probe failure, so the success stays for
five minutes and the failure is retried after 30 s.

### Why every grant spends from the reported remainder

The gateway's count is the only place that knows the real budget. Using it only
as a ceiling, without decrementing, meant a report of "3 left" admitted every
request until the reset and the panel kept showing the stale figure. Spending
one per grant makes the reported number behave like the budget it describes; the
next report corrects any drift in either direction.

### Why the reported usage carries the gateway's total

The panel shows `used / limit`. With no gateway remainder the limit is the
configured one and the used count is what this window spent. Once the gateway
reports a remainder, it is authoritative, so the total is what this app spent
plus what the gateway says is left. Deriving the total from the configured limit
instead made a report of "2 left" out of a 100 budget read as `100 / 100`, which
told the user the budget was gone when two slots remained.

### Why the gateway's retry time wins over the local window end

A 429 used to cool the account until the oldest local grant aged out, up to a
full window. That made a gateway asking for two seconds freeze the account for
ten minutes, because the local window is a shadow of a quota the server cannot
read. The gateway's `Retry-After` and reset headers are the only statement about
its real recovery, so they set the cooldown on their own. The local window end
remains the fallback for a gateway that says nothing, where waiting out the
window is still better than hammering it.

### Why the plugin forwards raw headers instead of converting them

The plugin used to convert `x-ratelimit-reset` to epoch milliseconds and pick
one unsuffixed header name before reporting. That left a second, weaker parser
in the generated plugin: it could not read duration strings such as `1s`, and it
missed the `-requests` names. The server already normalises every accepted
shape, so the plugin now forwards the rate limit headers it sees and the server
is the single owner of names and units. Older plugins that send numbers keep
working because the report accepts both.

### Why queued sessions wake in queue order

Every waiter used to wake at the same instant and race on a 250 ms jitter, so a
session could lose the freed slot to a newer arrival for many windows in a row.
The wait answer now adds its position in the waiting list, capped at eight
positions, to the wake-up time. The first waiter wakes first, takes the slot, and
the rest re-queue one place closer. The queue is still advisory: a request that
never waited can take a free slot, because holding the slot for a session that
may have been interrupted would waste it.

### Why a report is filtered like an acquire

The plugin reports every model response, including providers outside the
gateway list. Applying those reports created an account row for a provider the
gate never throttles, and a 429 from a provider sharing the same credential
could cool it. The plugin now sends the request URL with the report, and the
server applies the same match as acquire. A report that arrives without a URL
and carries a known account key skips the check and the provider address read,
because that key exists only after acquire matched. A URL the plugin does send
is still checked, so an administrator removing a gateway stops new reports
immediately.

### Why the status reports disabled when the plugin cannot load

`enabled` used to mean "a gateway is configured". Where the plugin never loads,
such as VS Code or an external OpenCode, the panel and the waiting row promised
throttling that could not happen. The status now asks the same support probe the
managed config uses, cached for five minutes when it succeeds and 30 s when it
fails, because the probe may spawn the CLI and the status is recomputed on every
announcement.

### Why a 429 drops the reported remainder

A successful response can report "0 left" with a reset ten minutes away, and a
later 429 can name a recovery two seconds away. Keeping the reported remainder
meant the older figure outvoted the gateway's own recovery time, and the
account stayed closed until the reset. The 429 path clears the reported
remainder so the recovery time it names decides when the account reopens; the
next report restores it.

### Why the waiting loop has a deadline

The loop lives inside the hook handler, not inside the turn. When the turn is
cancelled the promise is discarded but the loop keeps sleeping and asking, and
when a slot frees it can spend a grant for a request nobody sends. Without a
deadline a gate that keeps answering wait would hold the request forever. The
idle status ends the loop on cancellation, and the deadline is the fallback for
a plugin that cannot watch it. Past the deadline the request passes, because
the gate prefers availability over the limit when it cannot do its job.

### Why session priority uses a server-owned owner lease

A client-side "this session is important" flag would be trivially ignored by
concurrent sessions and lost across plugin reloads. The server lets exactly one
lineage hold the account's reserved slot at a time. Releasing on idle, failure
or cancellation and promoting the oldest waiter means a second session is not
starved forever, while the owner can finish its turn without racing other
sessions for every request.

### Default timings and why they were chosen

- `OWNER_LEASE_TTL_MS = 90_000`: the existing waiting TTL. A 15 s heartbeat
  refreshes it, leaving tolerance for six missed ticks or an event-loop stall.
  Shorter leases would drop an owner during a slow tool call; longer ones would
  keep an abandoned turn blocking the account longer.
- `OWNER_HEARTBEAT_INTERVAL_MS = 15_000`: a busy session can go a long time with
  no `model.request`; this keeps the lease alive without high write load.
- `MAX_OWNER_HOLD_MS = 600_000`: one default quota window. It allows the owner
  to cover a complete multi-request turn, while aging ensures another lineage
  eventually receives the slot.
- `WAITER_POLL_MS = 2_000`: a waiter behind an owner with remaining quota is
  woken within about two seconds of the lease ending or changing, so an idle
  release is noticed promptly; the plugin's sleep is capped at 60 s, so a
  shorter server hint can only make it check earlier.
- `FAILOVER_CARRY_TTL_MS = 60_000`: enough for the plugin to retry after the
  account/model switch settles; an unused carry expires instead of granting
  priority indefinitely.

### OpenCode event fields, parent lookup and version boundary

OpenCode 2.6.6 (and the 2.3.2 fields this repository targets) exposes
`session.model.request` with `sessionID`, `agent`, `model`, `kind`, `baseURL`
and `headers`: it has neither a parent session field nor a request key.
`kind` is `primary | compaction | title | generate`; the plugin defaults a
missing kind to `primary` for compatibility and only `primary`/compaction are
treated as reserved priority. The plugin generates a fresh `requestKey` for
every hook invocation. Parent IDs are learned from the `session.created` event
when available and resolved with `ctx.session.get({ sessionID })` behind a
200 ms timeout; failure or timeout leaves parent unknown, which degrades to
independent lineages without blocking the queue. (Older 2.3.2 hosts may omit
some event payload fields; the timeout and fallback cover that path.)

### Risks and outside this gate

- State is in-process: multiple OpenChamber servers or external OpenCode
  clients do not share leases, queue positions or budgets. The gate cannot
  throttle or observe clients that do not run the managed plugin.
- Only requests that call the plugin hook are gated; OpenCode or provider
  internal retries and auxiliary-non-model HTTP traffic are outside the model.
- A process restart forgets leases, waiters and carried priority; the next
  request starts fresh. An abandoned owner is reclaimed only after TTL unless a
  heartbeat/acquire/status triggers reconciliation.
- Lineage depends on OpenCode exposing `parentID`; when it is missing, sibling
  children of one parent are not grouped.
- The fairness cap gives other sessions a turn, not perfect weighted fairness;
  one owner can still consume the reserved remainder before yielding.
- OpenCode's `http.response` and `retry` events carry neither a request key nor
  a credential. The plugin still maps one remembered account key/URL per
  `(sessionID, providerID)`, so concurrent primary and auxiliary requests from
  the same session and provider can attribute a response to the other request's
  latest acquire. The server cannot distinguish them until OpenCode exposes a
  request identity on those events.
- A stored key rotation is migrated when a later acquire or report resolves the
  new token under the same credential ID. A provider that stays unresolvable
  still shares one `provider:<id>` window rather than a token budget, and two
  OAuth credentials refreshed independently to different tokens can still split.
- An idle-state cleanup runs on `status` reconciliation, so an idle process that
  is never queried keeps its empty states until the next status read.
