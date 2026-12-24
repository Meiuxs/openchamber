import type { Application, ExpressFactory, RequestHandler } from '../shared/http-contracts.js';
import {
  isRateGateConfigured,
  matchesGateway,
  parseRateLimitRecordDetailed,
  parseResetValueWithKind,
  resolveRateGateConfig,
} from './policy.js';
import type { AccountResolution, RateGatePolicyInput, ResetKind } from './policy.js';
import { buildRateGatePluginSource } from './plugin-source.js';
import { createAcquireDecision } from './acquire.js';
import { registerRateGateRoutes, registerRateGateStatusRoute } from './routes.js';
import { createSessionLineageTracker } from './session-lineage.js';
import { createAccountStateStore } from './account-state.js';
import {
  FALLBACK_COOLDOWN_MS,
  MAX_BACKOFF_MS,
  MAX_OWNER_HOLD_MS,
  OWNER_LEASE_TTL_MS,
  STATE_IDLE_TTL_MS,
  SUPPORT_FAILURE_TTL_MS,
  SUPPORT_SUCCESS_TTL_MS,
  WAITER_POLL_MS,
  isPriorityKind,
  normalizeRequestKey,
  type AccountState,
  type OwnerLease,
  type RateGateAcquireAnswer,
  type RateGateAcquireInput,
  type RateGateFailoverMove,
  type RateGateHeartbeatAnswer,
  type RateGateHeartbeatInput,
  type RateGateLogDetails,
  type RateGateReleaseInput,
  type RateGateReportInput,
  type RateGateRuntime,
  type RateGateRuntimeDependencies,
  type RateGateStatus,
  type RateGateWaitingStatus,
  type ResolvedAccountState,
  type WaiterEntry,
} from './contracts.js';

export * from './contracts.js';

export const createRateGateRuntime = (deps: RateGateRuntimeDependencies): RateGateRuntime => {
  const now = deps.now ?? Date.now;
  const ownerLeaseTtlMs = deps.ownerLeaseTtlMs ?? OWNER_LEASE_TTL_MS;
  const maxOwnerHoldMs = deps.maxOwnerHoldMs ?? MAX_OWNER_HOLD_MS;
  const waiterPollMs = deps.waiterPollMs ?? WAITER_POLL_MS;
  let lineageOfForState: (sessionID: string) => string = (sessionID) => sessionID;
  const accountState = createAccountStateStore({
    now,
    ownerLeaseTtlMs,
    maxOwnerHoldMs,
    resolveAccount: deps.resolveAccount,
    resolveCredentialAccount: deps.resolveCredentialAccount,
    invalidateAccount: deps.invalidateAccount,
    getLineage: (sessionID) => lineageOfForState(sessionID),
  });
  const {
    states,
    lastActiveAccountKey,
    borrowedAccounts,
    resolveStateKey,
    findState,
    credentialStateKey,
    clearCredentialState,
    activeProviderState,
    deleteState,
    resolveEffectiveAccount,
    createOwner,
    touchOwner,
    retainOwnerThroughCooldown,
    pruneWaitersAndOwner,
    promoteNext,
    reconcile,
    getOrCreate,
    prune,
    invalidateAccount: invalidateAccountState,
  } = accountState;
  const { rememberParent, lineageOf, carryPriority: carryPriorityFor, consumeCarriedPriority } = createSessionLineageTracker({
    protectedSessions: () => {
      const ids: string[] = [];
      for (const state of states.values()) {
        if (state.owner) {
          ids.push(state.owner.sessionId);
          for (const member of state.owner.activeMembers.keys()) ids.push(member);
        }
        for (const waiter of state.waiters) ids.push(waiter.sessionId);
      }
      return ids;
    },
  });
  lineageOfForState = lineageOf;
  let nextWaiterSequence = 0;
  const pluginDirectory = deps.path.join(deps.instanceDir, 'openchamber-rate-gate');
  let lastBroadcastAt = 0;
  let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  let supportCache: { at: number; supported: boolean } | null = null;

  const log = (details: RateGateLogDetails) => {
    try {
      deps.log?.(details);
    } catch {
      void 0;
    }
  };

  const resolveConfigAsync = async () => {
    const settings = await deps.readSettings().catch(() => null);
    let policy: RateGatePolicyInput = null;
    try {
      policy = deps.readPolicy();
    } catch {
      policy = null;
    }
    return resolveRateGateConfig(settings, policy);
  };

  const pluginSupported = async (): Promise<boolean> => {
    const at = now();
    const ttl = supportCache?.supported ? SUPPORT_SUCCESS_TTL_MS : SUPPORT_FAILURE_TTL_MS;
    if (supportCache && at - supportCache.at < ttl) return supportCache.supported;
    const supported = await deps.isPluginSupported().catch(() => false);
    supportCache = { at, supported };
    return supported;
  };

  const effectiveRemaining = (state: AccountState, limit: number) => {
    let remaining = limit - state.grants.length;
    if (state.authoritative) remaining = Math.min(remaining, state.authoritative.remaining);
    if (state.limitedUntil !== null) remaining = 0;
    return Math.max(0, remaining);
  };

  const usageOf = (state: AccountState, remaining: number, limit: number) => {
    const total = state.authoritative ? state.grants.length + remaining : limit;
    return { used: Math.min(state.grants.length, total), limit: total };
  };

  const spendGrant = (state: AccountState, at: number) => {
    state.grants.push(at);
    state.lastActivityAt = at;
    if (state.authoritative) {
      state.authoritative.remaining = Math.max(0, state.authoritative.remaining - 1);
    }
  };

  const retryAtFor = (state: AccountState, at: number, windowMs: number) => {
    if (state.limitedUntil !== null && state.limitedUntil > at) return state.limitedUntil;
    const candidates: number[] = [];
    if (state.grants[0]) candidates.push(state.grants[0] + windowMs);
    if (state.authoritative) candidates.push(state.authoritative.resetAt);
    if (state.limitedUntil !== null) candidates.push(state.limitedUntil);
    const future = candidates.filter((value) => value > at);
    return future.length > 0 ? Math.min(...future) : at + 1_000;
  };

  const reportLimits = (input: RateGateReportInput, at: number) => {
    const parsed = input.headers ? parseRateLimitRecordDetailed(input.headers, at) : null;
    const remaining = input.remaining === undefined
      ? parsed?.remaining ?? null
      : Math.max(0, Math.floor(Number(input.remaining)));
    let resetAt: number | null;
    let resetKind: ResetKind | null;
    if (input.resetAt === undefined) {
      resetAt = parsed?.resetAt ?? null;
      resetKind = parsed?.resetKind ?? null;
    } else {
      const reset = parseResetValueWithKind(input.resetAt, at);
      resetAt = reset.resetAt;
      resetKind = reset.resetKind;
    }
    const retryAfterMs = Math.max(input.retryAfterMs ?? 0, parsed?.retryAfterMs ?? 0) || null;
    return { remaining: Number.isFinite(remaining) ? remaining : null, resetAt, resetKind, retryAfterMs };
  };

  const applyReport = (state: AccountState, input: RateGateReportInput, at: number, windowMs: number) => {
    const limits = reportLimits(input, at);
    const reportedReset = limits.resetAt !== null && limits.resetAt > at ? limits.resetAt : 0;
    prune(state, at, windowMs);
    state.lastActivityAt = at;
    if (input.status === 429) {
      state.authoritative = null;
      const gatewayNext = Math.max(at + (limits.retryAfterMs ?? 0), reportedReset);
      const wasLimited = state.limitedUntil !== null && state.limitedUntil > at;
      if (wasLimited) {
        if (state.limitedUntil !== null && gatewayNext > state.limitedUntil) {
          state.limitedUntil = gatewayNext;
          state.consecutive429 = 0;
        }
        retainOwnerThroughCooldown(state, at);
        return;
      }
      const localNext = state.grants[0] ? state.grants[0] + windowMs : at + FALLBACK_COOLDOWN_MS;
      if (gatewayNext > at) {
        state.consecutive429 = 0;
        state.limitedUntil = gatewayNext;
        retainOwnerThroughCooldown(state, at);
        return;
      }
      state.consecutive429 += 1;
      const base = state.grants[0] ? windowMs : FALLBACK_COOLDOWN_MS;
      const cooldown = Math.min(base * 2 ** Math.max(0, state.consecutive429 - 1), MAX_BACKOFF_MS);
      state.limitedUntil = Math.max(localNext, at + cooldown);
      retainOwnerThroughCooldown(state, at);
      return;
    }
    if (limits.remaining !== null && reportedReset > at) {
      const current = state.authoritative;
      if (!current) {
        state.authoritative = { remaining: limits.remaining, resetAt: reportedReset };
      } else if (limits.resetKind === 'relative') {
        state.authoritative = {
          remaining: Math.min(current.remaining, limits.remaining),
          resetAt: current.resetAt,
        };
      } else if (reportedReset > current.resetAt) {
        state.authoritative = { remaining: limits.remaining, resetAt: reportedReset };
      } else if (reportedReset === current.resetAt) {
        state.authoritative = {
          remaining: Math.min(current.remaining, limits.remaining),
          resetAt: current.resetAt,
        };
      }
    }
    if (input.status < 400) state.consecutive429 = 0;
  };

  const computeStatus = async (): Promise<RateGateStatus> => {
    const { config, caps } = await resolveConfigAsync();
    const enabled = isRateGateConfigured(config) && await pluginSupported();
    const at = now();
    const windowMs = config.windowMinutes * 60_000;
    const accounts: RateGateStatus['accounts'] = [];
    for (const [key, state] of [...states.entries()]) {
      reconcile(state, at, windowMs);
      if (state.grants.length === 0
        && state.authoritative === null
        && state.limitedUntil === null
        && state.waiters.length === 0
        && state.owner === null
        && state.lastActivityAt + STATE_IDLE_TTL_MS <= at) {
        deleteState(key);
        continue;
      }
      const remaining = effectiveRemaining(state, config.requests);
      const usage = usageOf(state, remaining, config.requests);
      const resetAt = state.authoritative?.resetAt
        ?? (state.grants[0] ? state.grants[0] + windowMs : at);
      const ownerLineage = state.owner ? lineageOf(state.owner.sessionId) : null;
      accounts.push({
        key,
        label: state.label,
        providerIds: [...state.providerIds],
        used: usage.used,
        limit: usage.limit,
        remaining,
        resetAt,
        limitedUntil: state.limitedUntil,
        authoritative: Boolean(state.authoritative),
        waiting: state.waiters.map((waiter, index) => {
          const entry: RateGateWaitingStatus = {
            sessionId: waiter.sessionId,
            retryAt: waiter.retryAt,
            kind: waiter.kind,
            position: index + 1,
            priority: isPriorityKind(waiter.kind),
            owner: ownerLineage !== null && ownerLineage === lineageOf(waiter.sessionId) && isPriorityKind(waiter.kind),
          };
          if (waiter.requestKey !== null) entry.requestKey = waiter.requestKey;
          return entry;
        }),
        owner: state.owner
          ? {
            sessionId: state.owner.sessionId,
            kind: state.owner.kind,
            acquiredAt: state.owner.acquiredAt,
            leaseUntil: state.owner.leaseUntil,
            holdUntil: state.owner.holdStartedAt + maxOwnerHoldMs,
          }
          : null,
      });
    }
    return {
      enabled,
      requests: config.requests,
      windowMinutes: config.windowMinutes,
      gateways: config.gateways,
      caps,
      accounts,
    };
  };

  const scheduleBroadcast = () => {
    if (!deps.broadcast) return;
    const at = now();
    const fire = () => {
      void computeStatus()
        .then((value) => deps.broadcast?.(value))
        .catch(() => {});
    };
    if (at - lastBroadcastAt >= 1_000) {
      lastBroadcastAt = at;
      fire();
      return;
    }
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      lastBroadcastAt = now();
      fire();
    }, Math.max(0, 1_000 - (at - lastBroadcastAt)));
    broadcastTimer.unref?.();
  };

  const waiterKeyOf = (sessionId: string, requestKey: string | null) => `${sessionId}\n${requestKey ?? ''}`;

  const waiterIndex = (state: AccountState, key: string) => state.waiters.findIndex((waiter) => waiter.key === key);

  const upsertWaiter = (state: AccountState, input: RateGateAcquireInput, kind: string, at: number): WaiterEntry => {
    const requestKey = normalizeRequestKey(input.requestKey);
    const key = waiterKeyOf(input.sessionID, requestKey);
    const existing = state.waiters.find((waiter) => waiter.key === key);
    if (existing) {
      existing.kind = kind;
      existing.lastSeenAt = at;
      state.lastActivityAt = at;
      return existing;
    }
    const waiter: WaiterEntry = {
      key,
      sessionId: input.sessionID,
      requestKey,
      kind,
      enqueuedAt: at,
      lastSeenAt: at,
      retryAt: at,
      sequence: ++nextWaiterSequence,
    };
    state.waiters.push(waiter);
    state.lastActivityAt = at;
    return waiter;
  };

  const removeWaiter = (state: AccountState, sessionId: string, requestKey: string | null) => {
    const key = waiterKeyOf(sessionId, requestKey);
    const before = state.waiters.length;
    state.waiters = state.waiters.filter((waiter) => waiter.key !== key);
    if (state.fairnessKey === key) state.fairnessKey = null;
    return state.waiters.length !== before;
  };

  const activeMemberOtherThan = (owner: OwnerLease, sessionId: string, at: number) => {
    let next: { id: string; seen: number } | null = null;
    for (const [id, seen] of [...owner.activeMembers]) {
      if (seen + ownerLeaseTtlMs <= at) {
        owner.activeMembers.delete(id);
        continue;
      }
      if (id === sessionId) continue;
      if (!next || seen > next.seen) next = { id, seen };
    }
    return next;
  };

  const decideAcquire = createAcquireDecision({
    maxOwnerHoldMs,
    waiterPollMs,
    log,
    scheduleBroadcast,
    rememberParent,
    getOrCreate,
    reconcile,
    lineageOf,
    consumeCarriedPriority,
    createOwner,
    touchOwner,
    upsertWaiter,
    waiterIndex,
    removeWaiter,
    spendGrant,
    effectiveRemaining,
    retryAtFor,
    promoteNext,
  });

  const acquire = async (input: RateGateAcquireInput): Promise<RateGateAcquireAnswer> => {
    const { config } = await resolveConfigAsync();
    if (!isRateGateConfigured(config)) return { action: 'pass', gated: false };

    const url = input.url ?? deps.resolveProviderBaseUrl(input.providerID) ?? null;
    if (!matchesGateway(url, config.gateways)) return { action: 'pass', gated: false };

    const account = await resolveEffectiveAccount(input.providerID);
    return decideAcquire(input, config, account, now());
  };

  const reportTargets = async (input: RateGateReportInput): Promise<{ key: string | null; states: AccountState[] }> => {
    const remembered = findState(input.accountKey);
    if (remembered) {
      if (!borrowedAccounts.has(input.providerID)) lastActiveAccountKey.set(input.providerID, remembered.key);
      return { key: remembered.key, states: [remembered.state] };
    }

    let account: AccountResolution | null = null;
    try {
      account = await resolveEffectiveAccount(input.providerID);
    } catch {
      account = null;
    }
    const resolved = account ?? (input.accountKey ? { key: input.accountKey, label: null } : null);
    if (resolved) {
      const created = getOrCreate(resolved, input.providerID);
      if (!borrowedAccounts.has(input.providerID) && resolved.key !== `provider:${input.providerID}`) {
        lastActiveAccountKey.set(input.providerID, created.key);
      }
      return { key: created.key, states: [created.state] };
    }
    return {
      key: null,
      states: [...states.values()].filter((state) => state.providerIds.has(input.providerID)),
    };
  };

  const report = async (input: RateGateReportInput): Promise<void> => {
    const { config } = await resolveConfigAsync();
    if (!isRateGateConfigured(config)) return;

    const remembered = findState(input.accountKey);
    const alreadyGated = Boolean(remembered);
    if (input.accountKey && !alreadyGated && input.status === 429) {
      let current: AccountResolution | null = null;
      try {
        current = await resolveEffectiveAccount(input.providerID);
      } catch {
        current = null;
      }
      const knownKey = (key: string | undefined): boolean => {
        if (!key) return false;
        return key === current?.key
          || key === current?.credentialID
          || Boolean(current?.aliases?.includes(key));
      };
      if (!knownKey(input.accountKey)) {
        log({
          event: 'report_ignored_unknown_account',
          accountKey: input.accountKey,
          providerID: input.providerID,
          sessionID: input.sessionID,
          status: input.status,
        });
        return;
      }
    }
    if (remembered && !borrowedAccounts.has(input.providerID)) {
      lastActiveAccountKey.set(input.providerID, remembered.key);
    }
    const reportUrl = input.url ?? (alreadyGated ? null : deps.resolveProviderBaseUrl(input.providerID) ?? null);
    const attributedByKey = alreadyGated && input.url === undefined;
    if (!attributedByKey && !matchesGateway(reportUrl, config.gateways)) return;

    const targets = await reportTargets(input);
    const at = now();
    const windowMs = config.windowMinutes * 60_000;
    for (const state of targets.states) applyReport(state, input, at, windowMs);

    const limits = reportLimits(input, at);
    log({
      event: 'report',
      accountKey: targets.key,
      providerID: input.providerID,
      sessionID: input.sessionID,
      status: input.status,
      remaining: limits.remaining,
      resetAt: limits.resetAt,
      retryAfterMs: limits.retryAfterMs,
      limitedUntil: targets.states[0]?.limitedUntil ?? null,
      headers: input.headers ? Object.keys(input.headers).join(',') : null,
    });
    scheduleBroadcast();
  };

  const heartbeat = async (input: RateGateHeartbeatInput): Promise<RateGateHeartbeatAnswer> => {
    const at = now();
    if (input.parentID) rememberParent(input.sessionID, input.parentID);
    let onlyKey: string | null = null;
    if (input.accountKey) {
      const found = findState(input.accountKey);
      if (!found) return { ok: true, owner: false, leaseUntil: null };
      onlyKey = found.key;
    }
    const providerID = input.providerID?.trim() || null;
    const lineage = lineageOf(input.sessionID);
    const providerState = onlyKey === null && providerID !== null
      ? activeProviderState(providerID, at)
      : null;
    let owner = false;
    let leaseUntil: number | null = null;
    let changed = false;
    for (const [key, state] of states) {
      if (onlyKey !== null) {
        if (key !== onlyKey) continue;
        if (providerID !== null && !state.providerIds.has(providerID)) continue;
      } else if (providerID !== null) {
        if (!providerState || key !== providerState.key) continue;
      }
      pruneWaitersAndOwner(state, at);
      if (!state.owner && state.waiters.length > 0) {
        promoteNext(state, at);
        changed = true;
      }
      for (const waiter of state.waiters) {
        if (waiter.sessionId !== input.sessionID) continue;
        waiter.lastSeenAt = at;
        changed = true;
      }
      if (!state.owner || lineageOf(state.owner.sessionId) !== lineage) continue;
      touchOwner(state, at, input.sessionID);
      if (state.limitedUntil !== null && state.limitedUntil > at) {
        state.owner.leaseUntil = Math.max(state.owner.leaseUntil, state.limitedUntil + ownerLeaseTtlMs);
        state.owner.cooldownUntil = Math.max(state.owner.cooldownUntil ?? 0, state.limitedUntil);
      }
      state.lastActivityAt = at;
      owner = true;
      leaseUntil = state.owner.leaseUntil;
      changed = true;
    }
    if (changed) scheduleBroadcast();
    return { ok: true, owner, leaseUntil };
  };

  const release = async (input: RateGateReleaseInput): Promise<{ ok: true }> => {
    const at = now();
    if (input.parentID) rememberParent(input.sessionID, input.parentID);
    const requestKey = normalizeRequestKey(input.requestKey);
    const providerID = input.providerID?.trim() || null;
    const targets: ResolvedAccountState[] = [];
    if (input.accountKey) {
      const found = findState(input.accountKey);
      if (found) targets.push(found);
    } else {
      for (const [key, state] of states) {
        if (providerID !== null && !state.providerIds.has(providerID)) continue;
        if (requestKey !== null) {
          const waiterMatch = state.waiters.some((waiter) => waiter.sessionId === input.sessionID && waiter.requestKey === requestKey);
          const ownerMatch = state.owner !== null
            && state.owner.sessionId === input.sessionID
            && state.owner.requestKey === requestKey;
          if (waiterMatch || ownerMatch) targets.push({ key, state });
          continue;
        }
        const lineage = lineageOf(input.sessionID);
        const involved = state.waiters.some((waiter) => waiter.sessionId === input.sessionID)
          || (state.owner !== null
            && (lineageOf(state.owner.sessionId) === lineage || state.owner.activeMembers.has(input.sessionID)));
        if (involved) targets.push({ key, state });
      }
    }

    let changed = false;
    for (const { state } of targets) {
      pruneWaitersAndOwner(state, at);
      if (requestKey !== null) {
        if (removeWaiter(state, input.sessionID, requestKey)) changed = true;
        if (state.owner
          && state.owner.sessionId === input.sessionID
          && state.owner.requestKey === requestKey) {
          state.owner = null;
          changed = true;
        }
        if (!state.owner && state.waiters.length > 0) promoteNext(state, at);
        continue;
      }
      const beforeWaiters = state.waiters.length;
      state.waiters = state.waiters.filter((waiter) => waiter.sessionId !== input.sessionID);
      if (state.waiters.length !== beforeWaiters) changed = true;
      const owner = state.owner;
      if (owner && lineageOf(owner.sessionId) === lineageOf(input.sessionID)) {
        owner.activeMembers.delete(input.sessionID);
        if (owner.sessionId === input.sessionID) {
          const next = activeMemberOtherThan(owner, input.sessionID, at);
          if (next) {
            owner.sessionId = next.id;
            owner.lastHeartbeatAt = at;
            owner.leaseUntil = Math.max(owner.leaseUntil, at + ownerLeaseTtlMs);
            owner.requestKey = null;
          } else {
            state.owner = null;
          }
          changed = true;
        } else {
          changed = true;
        }
      }
      if (!state.owner && state.waiters.length > 0) {
        promoteNext(state, at);
        changed = true;
      }
    }
    if (changed) scheduleBroadcast();
    return { ok: true };
  };

  const releaseSessionOnState = (state: AccountState, sessionID: string, lineage: string, at: number) => {
    pruneWaitersAndOwner(state, at);
    const beforeWaiters = state.waiters.length;
    state.waiters = state.waiters.filter((waiter) => waiter.sessionId !== sessionID);
    let changed = state.waiters.length !== beforeWaiters;
    const owner = state.owner;
    if (owner && lineageOf(owner.sessionId) === lineage) {
      owner.activeMembers.delete(sessionID);
      if (owner.sessionId === sessionID) {
        const next = activeMemberOtherThan(owner, sessionID, at);
        if (next) {
          owner.sessionId = next.id;
          owner.lastHeartbeatAt = at;
          owner.leaseUntil = Math.max(owner.leaseUntil, at + ownerLeaseTtlMs);
          owner.requestKey = null;
        } else {
          state.owner = null;
        }
      }
      changed = true;
    }
    if (!state.owner && state.waiters.length > 0) {
      promoteNext(state, at);
      changed = true;
    }
    if (changed) state.lastActivityAt = at;
    return changed;
  };

  const noteFailoverMove = (move: RateGateFailoverMove) => {
    const sessionID = move?.sessionID ? move.sessionID.trim() : '';
    if (!sessionID) return;
    const at = now();
    const providerID = move.providerID?.trim() || undefined;
    const targetProviderID = move.toProviderID?.trim() || undefined;
    if (providerID) deps.invalidateAccount?.(providerID);
    if (targetProviderID) deps.invalidateAccount?.(targetProviderID);

    const priorBorrow = providerID ? borrowedAccounts.get(providerID) : undefined;
    const borrowChanged = move.kind === 'account' || move.kind === undefined;
    if (move.kind === 'account' && move.borrowed === true && providerID && move.credentialID) {
      borrowedAccounts.set(providerID, {
        credentialID: move.credentialID,
        until: move.resetAt !== undefined && move.resetAt > at ? move.resetAt : at + (24 * 60 + 5) * 60_000,
        primaryKey: lastActiveAccountKey.get(providerID),
      });
    } else if (borrowChanged && providerID) {
      borrowedAccounts.delete(providerID);
    }

    const carryScope = move.kind === 'model'
      ? { providerID: targetProviderID }
      : move.credentialID
        ? { credentialID: move.credentialID }
        : { providerID };
    carryPriorityFor(sessionID, at, carryScope);
    const lineage = lineageOf(sessionID);
    const targetStateKey = move.credentialID ? credentialStateKey(move.credentialID) : null;

    const sourceKeys = new Set<string>();
    if (providerID) {
      const activeKey = lastActiveAccountKey.get(providerID);
      const active = activeKey ? findState(activeKey) : null;
      if (active) {
        sourceKeys.add(active.key);
      } else {
        const targetKey = move.credentialID ? `credential:${move.credentialID}` : null;
        for (const [key, state] of states) {
          if (!state.providerIds.has(providerID)) continue;
          if (targetKey !== null && (key === targetKey || key === move.credentialID)) continue;
          if (targetStateKey !== null && key === targetStateKey) continue;
          sourceKeys.add(key);
        }
      }
    } else {
      for (const key of states.keys()) sourceKeys.add(key);
    }

    let changed = false;
    if (providerID && priorBorrow && borrowChanged && priorBorrow.credentialID !== move.credentialID) {
      const priorKey = credentialStateKey(priorBorrow.credentialID);
      if (priorKey !== null) sourceKeys.add(priorKey);
      const protectedKeys = new Set<string>();
      const activeKey = lastActiveAccountKey.get(providerID);
      const active = activeKey ? findState(activeKey) : null;
      if (active) protectedKeys.add(active.key);
      if (targetStateKey !== null) protectedKeys.add(targetStateKey);
      if (clearCredentialState(priorBorrow.credentialID, protectedKeys)) changed = true;
    }
    for (const key of sourceKeys) {
      const resolved = resolveStateKey(key);
      const state = states.get(resolved);
      if (!state) continue;
      if (releaseSessionOnState(state, sessionID, lineage, at)) changed = true;
    }
    if (changed) scheduleBroadcast();
  };

  const invalidateAccount = (providerID?: string) => {
    if (invalidateAccountState(providerID)) scheduleBroadcast();
  };

  const isEnabled = async () => {
    const { config } = await resolveConfigAsync();
    if (!isRateGateConfigured(config)) return false;
    return deps.isPluginSupported().catch(() => false);
  };

  const materializePlugin = async () => {
    await deps.fs.mkdir(pluginDirectory, { recursive: true });
    await deps.fs.writeFile(
      deps.path.join(pluginDirectory, 'package.json'),
      JSON.stringify({ name: 'openchamber-rate-gate', version: '1.0.0', type: 'module', main: 'index.js' }, null, 2),
      'utf8',
    );
    await deps.fs.writeFile(deps.path.join(pluginDirectory, 'index.js'), buildRateGatePluginSource(), 'utf8');
    return pluginDirectory;
  };

  const registerRoutes = (app: Application, express: Pick<ExpressFactory, 'json'>) => {
    registerRateGateRoutes(app, express, {
      authorizeRequest: deps.authorizeRequest,
      acquire,
      report,
      heartbeat,
      release,
      status: computeStatus,
    });
  };

  const registerStatusRoute = (app: Application, requireApiAuth: RequestHandler) => {
    registerRateGateStatusRoute(app, requireApiAuth, computeStatus);
  };

  return {
    pluginDirectory,
    isEnabled,
    materializePlugin,
    acquire,
    report,
    heartbeat,
    release,
    noteFailoverMove,
    invalidateAccount,
    status: computeStatus,
    registerRoutes,
    registerStatusRoute,
  };
};
