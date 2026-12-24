export const RATE_GATE_PLUGIN_ROUTE = '/api/rate-gate';

const PLUGIN_BODY = `
const JITTER_MS = 50
const MAX_SLEEP_MS = 60000
// The longest window a user can configure is 24 hours. Waiting a little past
// it keeps a request from being released early, while the session's idle
// status stops the loop as soon as the turn ends.
const MAX_WAIT_MS = (24 * 60 + 5) * 60000
const MAX_WAIT_WITHOUT_IDLE_MS = 600000
const HEARTBEAT_MS = 15000
const PARENT_TIMEOUT_MS = 200
const ADMITTED_LIMIT = 256
const MAX_SESSION_PARENTS = 2048
const AUXILIARY_KINDS = new Set(["title", "generate"])
let gateOffUntil = 0
let gateFailureLogged = false
let waitDeadlineLogged = false
let reportFailureLogged = false
let idleWatchAvailable = false
let idleWatchLostAt = 0
let requestSequence = 0
const admitted = new Map()
const idleSessions = new Set()
const deletedSessions = new Set()
const stopWaiters = new Map()
const heartbeats = new Map()
const sessionParents = new Map()
const activeRequests = new Set()
const activeRequestCounts = new Map()

const callback = () => {
  const base = process.env.OPENCHAMBER_AGENT_TOOL_URL
  const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
  if (!base || !token || !URL.canParse(base)) return null
  return { url: new URL(ROUTE, base).href, token }
}

const keyOf = (sessionID, providerID) => sessionID + "\\n" + providerID
const isPriorityKind = (kind) => !AUXILIARY_KINDS.has(kind)

// A long-lived process answers for many sessions over days; the map only
// carries the account key and the request address from an acquire to the
// response that follows it.
const remember = (key, accountKey, url) => {
  admitted.delete(key)
  admitted.set(key, { accountKey, url })
  while (admitted.size > ADMITTED_LIMIT) {
    const oldest = admitted.keys().next().value
    if (oldest === undefined) break
    admitted.delete(oldest)
  }
}

const protectedParentKeys = () => {
  const keep = new Set()
  const roots = new Set([...activeRequests, ...heartbeats.keys(), ...stopWaiters.keys()])
  for (const key of admitted.keys()) {
    const split = key.indexOf("\\n")
    if (split > 0) roots.add(key.slice(0, split))
  }
  for (const root of roots) {
    const seen = new Set()
    let current = root
    while (current && !seen.has(current) && seen.size <= MAX_SESSION_PARENTS) {
      seen.add(current)
      keep.add(current)
      if (!sessionParents.has(current)) break
      current = sessionParents.get(current)
    }
  }
  return keep
}

const rememberParent = (sessionID, parentID) => {
  if (!sessionID || typeof sessionID !== "string") return
  if (typeof parentID === "string" && parentID && parentID !== sessionID) {
    sessionParents.delete(sessionID)
    sessionParents.set(sessionID, parentID)
  } else if (parentID === null) {
    sessionParents.delete(sessionID)
    sessionParents.set(sessionID, null)
  } else {
    return
  }
  if (sessionParents.size > MAX_SESSION_PARENTS) {
    const keep = protectedParentKeys()
    while (sessionParents.size > MAX_SESSION_PARENTS) {
      let removed = false
      for (const key of sessionParents.keys()) {
        if (keep.has(key)) continue
        sessionParents.delete(key)
        removed = true
        break
      }
      if (!removed) break
    }
  }
}

const withTimeout = (promise, ms) => new Promise((resolve) => {
  let settled = false
  let timer
  const finish = (value) => {
    if (settled) return
    settled = true
    if (timer !== undefined) clearTimeout(timer)
    resolve(value)
  }
  timer = setTimeout(() => finish(undefined), ms)
  if (timer && typeof timer.unref === "function") timer.unref()
  Promise.resolve(promise).then((value) => finish(value), () => finish(undefined))
})

// OpenCode's model.request event has no parent session field. Remember a
// parent announced by session.created and fall back to session.get with a
// short timeout, so an older host or a slow lookup never blocks a request.
const parentOfSession = async (ctx, sessionID) => {
  if (sessionParents.has(sessionID)) {
    const cached = sessionParents.get(sessionID)
    return typeof cached === "string" && cached ? cached : undefined
  }
  const get = ctx && ctx.session && typeof ctx.session.get === "function"
    ? ctx.session.get.bind(ctx.session)
    : null
  if (!get) return undefined
  const result = await withTimeout(get({ sessionID }), PARENT_TIMEOUT_MS)
  if (result === undefined) return undefined
  const data = result && typeof result === "object" && "data" in result ? result.data : result
  if (data && typeof data === "object") {
    const parentID = typeof data.parentID === "string" && data.parentID && data.parentID !== sessionID
      ? data.parentID
      : null
    rememberParent(sessionID, parentID)
    return parentID ?? undefined
  }
  return undefined
}

const stopHeartbeat = (sessionID) => {
  const entry = heartbeats.get(sessionID)
  if (!entry) return
  heartbeats.delete(sessionID)
  clearInterval(entry.timer)
}

const ensureHeartbeat = (sessionID, providerID, parentID) => {
  if (!sessionID || !idleWatchAvailable) return
  let entry = heartbeats.get(sessionID)
  if (!entry) {
    entry = { providerID, timer: null }
    entry.timer = setInterval(() => {
      const active = heartbeats.get(sessionID)
      if (!active) return
      const target = callback()
      if (!target) return
      const body = { sessionID }
      if (active.providerID) body.providerID = active.providerID
      const parentID = sessionParents.get(sessionID)
      if (typeof parentID === "string" && parentID) body.parentID = parentID
      void send(target, "/heartbeat", body).catch(() => {})
    }, HEARTBEAT_MS)
    if (entry.timer && typeof entry.timer.unref === "function") entry.timer.unref()
    heartbeats.set(sessionID, entry)
  }
  if (providerID) entry.providerID = providerID
  if (typeof parentID === "string" && parentID) rememberParent(sessionID, parentID)
}

const sendRelease = (target, sessionID, requestKey, providerID) => {
  const body = { sessionID }
  if (requestKey) body.requestKey = requestKey
  if (providerID) body.providerID = providerID
  const parentID = sessionParents.get(sessionID)
  if (typeof parentID === "string" && parentID) body.parentID = parentID
  void send(target, "/release", body).catch(() => {})
}

const stopSession = (sessionID) => {
  idleSessions.delete(sessionID)
  idleSessions.add(sessionID)
  while (idleSessions.size > MAX_SESSION_PARENTS) {
    const oldest = idleSessions.values().next().value
    if (oldest === undefined) break
    idleSessions.delete(oldest)
  }
  stopHeartbeat(sessionID)
  const target = callback()
  if (target) sendRelease(target, sessionID)
  const waiters = stopWaiters.get(sessionID)
  if (!waiters) return
  stopWaiters.delete(sessionID)
  for (const done of [...waiters]) done()
}

const resumeSession = (sessionID) => {
  idleSessions.delete(sessionID)
  deletedSessions.delete(sessionID)
}

// The wait sleeps in one-minute steps so a session that goes idle ends the
// loop immediately instead of holding a queue slot for the whole deadline.
const sleep = (ms, sessionID) => new Promise((resolve) => {
  let timer
  const waiters = stopWaiters.get(sessionID) ?? new Set()
  stopWaiters.set(sessionID, waiters)
  const done = () => {
    clearTimeout(timer)
    waiters.delete(done)
    if (waiters.size === 0) stopWaiters.delete(sessionID)
    resolve()
  }
  timer = setTimeout(done, ms)
  waiters.add(done)
})

const stopAllHeartbeats = () => {
  for (const sessionID of [...heartbeats.keys()]) stopHeartbeat(sessionID)
}

const watchIdleSessions = (ctx) => {
  if (!ctx.event || typeof ctx.event.subscribe !== "function") return
  idleWatchAvailable = true
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({ types: ["session.status", "session.created", "session.deleted"] })) {
        const data = event && event.data
        if (!data || typeof data.sessionID !== "string") continue
        if (event.type === "session.created") {
          const parentID = typeof data.parentID === "string" && data.parentID ? data.parentID : null
          resumeSession(data.sessionID)
          rememberParent(data.sessionID, parentID)
          continue
        }
        if (event.type === "session.deleted") {
          stopSession(data.sessionID)
          if (activeRequestCounts.has(data.sessionID)) deletedSessions.add(data.sessionID)
          else idleSessions.delete(data.sessionID)
          sessionParents.delete(data.sessionID)
          continue
        }
        if (data.status && data.status.type === "idle") stopSession(data.sessionID)
        else resumeSession(data.sessionID)
      }
    } catch {
      idleWatchAvailable = false
    } finally {
      if (idleWatchAvailable && !idleWatchLostAt) idleWatchLostAt = Date.now()
      idleWatchAvailable = false
      stopAllHeartbeats()
    }
  })()
}

const send = async (target, path, body) => {
  const response = await fetch(target.url + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error("rate gate answered " + response.status)
  return response.json()
}

const RATE_HEADER = /^(?:x-ratelimit-|anthropic-ratelimit-|retry-after|ratelimit-)/
const rateLimitHeaders = (headers) => {
  const picked = {}
  for (const [name, value] of headers.entries()) {
    const key = name.toLowerCase()
    if (RATE_HEADER.test(key)) picked[key] = value
  }
  return picked
}

const gateFailed = (error) => {
  if (!gateFailureLogged) {
    gateFailureLogged = true
    console.warn("[openchamber-rate-gate] request throttle unavailable; passing requests for 30s:", error && error.message ? error.message : error)
  }
  gateOffUntil = Date.now() + 30000
}

// A report never admits or blocks a request, so its own failure stays out of
// the circuit breaker that gates requests.
const reportFailed = (error) => {
  if (!reportFailureLogged) {
    reportFailureLogged = true
    console.warn("[openchamber-rate-gate] could not report a response:", error && error.message ? error.message : error)
  }
}

const waitForSlot = async (target, body) => {
  const startedAt = Date.now()
  const deadlineLimit = () => {
    if (idleWatchAvailable) return startedAt + MAX_WAIT_MS
    if (idleWatchLostAt === 0) return startedAt + MAX_WAIT_WITHOUT_IDLE_MS
    return Math.min(startedAt + MAX_WAIT_MS, Math.max(startedAt, idleWatchLostAt) + MAX_WAIT_WITHOUT_IDLE_MS)
  }
  const limitMinutes = () => (idleWatchAvailable ? (24 * 60 + 5) : 10)
  let deadline = deadlineLimit()
  for (;;) {
    deadline = Math.min(deadline, deadlineLimit())
    const answer = await send(target, "/acquire", body)
    if (idleSessions.has(body.sessionID)) return "idle"
    if (answer.action !== "wait") {
      const key = keyOf(body.sessionID, body.providerID)
      if (answer.gated !== false && typeof answer.accountKey === "string") {
        remember(key, answer.accountKey, body.url)
      } else {
        admitted.delete(key)
      }
      return "pass"
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      // The turn this was waiting for may already be cancelled, and a loop
      // with no end keeps a queue slot and can spend a grant for a request
      // nobody sends. Passing is the failure behavior the gate declares.
      if (!waitDeadlineLogged) {
        waitDeadlineLogged = true
        console.warn("[openchamber-rate-gate] no slot within " + limitMinutes() + " minutes; sending the request instead")
      }
      return "deadline"
    }
    const wait = Math.max(0, Number(answer.retryAt) - Date.now())
    await sleep(Math.min(wait + Math.floor(Math.random() * JITTER_MS), MAX_SLEEP_MS, remaining), body.sessionID)
    if (idleSessions.has(body.sessionID)) return "idle"
  }
}

export default {
  id: "openchamber-rate-gate",
  setup: async (ctx) => {
    watchIdleSessions(ctx)

    await ctx.session.hook("model.request", async (event) => {
      if (Date.now() < gateOffUntil) return
      const target = callback()
      if (!target) return
      const model = event.model
      if (!model) return
      const sessionID = typeof event.sessionID === "string" ? event.sessionID : ""
      if (!sessionID) return
      const kind = typeof event.kind === "string" && event.kind ? event.kind : "primary"
      const requestKey = "req-" + (++requestSequence) + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8)
      resumeSession(sessionID)
      activeRequests.add(sessionID)
      activeRequestCounts.set(sessionID, (activeRequestCounts.get(sessionID) ?? 0) + 1)
      ensureHeartbeat(sessionID, model.providerID)
      let outcome = "pass"
      let providerID = model.providerID
      try {
        const parentID = await parentOfSession(ctx, sessionID)
        if (parentID) ensureHeartbeat(sessionID, model.providerID, parentID)
        const body = {
          providerID: model.providerID,
          modelID: model.id,
          kind,
          url: event.baseURL,
          sessionID,
          requestKey,
        }
        if (parentID) body.parentID = parentID
        providerID = body.providerID
        try {
          outcome = await waitForSlot(target, body)
        } catch (error) {
          gateFailed(error)
          outcome = "error"
        }
      } finally {
        const remainingRequests = (activeRequestCounts.get(sessionID) ?? 1) - 1
        if (remainingRequests > 0) {
          activeRequestCounts.set(sessionID, remainingRequests)
        } else {
          activeRequestCounts.delete(sessionID)
          activeRequests.delete(sessionID)
          if (deletedSessions.has(sessionID)) {
            deletedSessions.delete(sessionID)
            idleSessions.delete(sessionID)
          }
        }
      }
      // Releasing a waiting request keeps an owner lease held by another
      // request of the same session; an idle turn releases the slot itself.
      if (outcome === "deadline" || outcome === "error" || outcome === "idle") {
        sendRelease(target, sessionID, requestKey, providerID)
      }
    })

    await ctx.session.hook("http.response", async (event) => {
      try {
        const target = callback()
        if (!target || Date.now() < gateOffUntil) return
        const model = event.model
        const headers = event.response && event.response.headers
        if (!model || !headers) return
        const key = keyOf(event.sessionID, model.providerID)
        const remembered = admitted.get(key)
        const requestUrl = event.request && typeof event.request.url === "string"
          ? event.request.url
          : remembered && remembered.url
        send(target, "/report", {
          providerID: model.providerID,
          sessionID: event.sessionID,
          accountKey: remembered && remembered.accountKey,
          url: requestUrl,
          status: event.response.status,
          headers: rateLimitHeaders(headers),
        }).catch(() => {})
      } catch (error) {
        reportFailed(error)
      }
    })

    await ctx.session.hook("retry", async (event) => {
      try {
        const target = callback()
        if (!target || Date.now() < gateOffUntil) return
        if (event.error?.status !== 429 && event.error?.type !== "provider.rate-limit") return
        const model = event.model
        if (!model) return
        const remembered = admitted.get(keyOf(event.sessionID, model.providerID))
        send(target, "/report", {
          providerID: model.providerID,
          sessionID: event.sessionID,
          accountKey: remembered && remembered.accountKey,
          url: remembered && remembered.url,
          status: 429,
          retryAfterMs: event.error?.retryAfterMs,
        }).catch(() => {})
      } catch (error) {
        reportFailed(error)
      }
    })
  },
}
`;

export const buildRateGatePluginSource = () =>
  `const ROUTE = ${JSON.stringify(RATE_GATE_PLUGIN_ROUTE)}\n${PLUGIN_BODY}`;
