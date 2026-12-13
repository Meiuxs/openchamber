export const RATE_GATE_PLUGIN_ROUTE = '/api/rate-gate';

const PLUGIN_BODY = `
const JITTER_MS = 50
const MAX_SLEEP_MS = 60000
// The longest window a user can configure is 24 hours. Waiting a little past
// it keeps a request from being released early, while the session's idle
// status stops the loop as soon as the turn ends.
const MAX_WAIT_MS = (24 * 60 + 5) * 60000
const MAX_WAIT_WITHOUT_IDLE_MS = 600000
const ADMITTED_LIMIT = 256
let gateOffUntil = 0
let gateFailureLogged = false
let waitDeadlineLogged = false
let reportFailureLogged = false
let idleWatchAvailable = false
const admitted = new Map()
const idleSessions = new Set()
const stopWaiters = new Map()

const callback = () => {
  const base = process.env.OPENCHAMBER_AGENT_TOOL_URL
  const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
  if (!base || !token || !URL.canParse(base)) return null
  return { url: new URL(ROUTE, base).href, token }
}

const keyOf = (sessionID, providerID) => sessionID + "\\n" + providerID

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

const stopSession = (sessionID) => {
  idleSessions.add(sessionID)
  const waiters = stopWaiters.get(sessionID)
  if (!waiters) return
  stopWaiters.delete(sessionID)
  for (const done of [...waiters]) done()
}

const resumeSession = (sessionID) => {
  idleSessions.delete(sessionID)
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

const watchIdleSessions = (ctx) => {
  if (!ctx.event || typeof ctx.event.subscribe !== "function") return
  idleWatchAvailable = true
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({ types: ["session.status"] })) {
        const data = event && event.data
        if (!data || typeof data.sessionID !== "string") continue
        if (data.status && data.status.type === "idle") stopSession(data.sessionID)
        else resumeSession(data.sessionID)
      }
    } catch {
      idleWatchAvailable = false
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
  const maxWait = idleWatchAvailable ? MAX_WAIT_MS : MAX_WAIT_WITHOUT_IDLE_MS
  const deadline = Date.now() + maxWait
  for (;;) {
    const answer = await send(target, "/acquire", body)
    if (answer.action !== "wait") {
      const key = keyOf(body.sessionID, body.providerID)
      if (answer.gated !== false && typeof answer.accountKey === "string") {
        remember(key, answer.accountKey, body.url)
      } else {
        admitted.delete(key)
      }
      return
    }
    if (idleSessions.has(body.sessionID)) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      // The turn this was waiting for may already be cancelled, and a loop
      // with no end keeps a queue slot and can spend a grant for a request
      // nobody sends. Passing is the failure behavior the gate declares.
      if (!waitDeadlineLogged) {
        waitDeadlineLogged = true
        console.warn("[openchamber-rate-gate] no slot within " + maxWait / 60000 + " minutes; sending the request instead")
      }
      return
    }
    const wait = Math.max(0, Number(answer.retryAt) - Date.now())
    await sleep(Math.min(wait + Math.floor(Math.random() * JITTER_MS), MAX_SLEEP_MS, remaining), body.sessionID)
    if (idleSessions.has(body.sessionID)) return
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
      const body = {
        providerID: model.providerID,
        modelID: model.id,
        kind: event.kind || "model",
        url: event.baseURL,
        sessionID: event.sessionID,
      }
      try {
        await waitForSlot(target, body)
      } catch (error) {
        gateFailed(error)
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
