import type { AccountResolution, RateGateConfig } from './policy.js';
import {
  MAX_STAGGER_POSITIONS,
  WAIT_STAGGER_MS,
  isPriorityKind,
  normalizeRequestKey,
  type AccountState,
  type OwnerLease,
  type RateGateAcquireAnswer,
  type RateGateAcquireInput,
  type RateGateLogDetails,
  type ResolvedAccountState,
  type WaiterEntry,
} from './contracts.js';

export type AcquireContext = {
  maxOwnerHoldMs: number;
  waiterPollMs: number;
  log: (details: RateGateLogDetails) => void;
  scheduleBroadcast: () => void;
  rememberParent: (sessionID: string, parentID: string | undefined) => void;
  getOrCreate: (account: AccountResolution, providerID: string) => ResolvedAccountState;
  reconcile: (state: AccountState, at: number, windowMs: number) => void;
  lineageOf: (sessionID: string) => string;
  consumeCarriedPriority: (
    sessionID: string,
    at: number,
    target: { providerID: string; account: AccountResolution },
  ) => boolean;
  createOwner: (state: AccountState, sessionId: string, kind: string, at: number, requestKey?: string | null) => OwnerLease;
  touchOwner: (state: AccountState, at: number, sessionId: string) => void;
  upsertWaiter: (state: AccountState, input: RateGateAcquireInput, kind: string, at: number) => WaiterEntry;
  waiterIndex: (state: AccountState, key: string) => number;
  removeWaiter: (state: AccountState, sessionId: string, requestKey: string | null) => boolean;
  spendGrant: (state: AccountState, at: number) => void;
  effectiveRemaining: (state: AccountState, limit: number) => number;
  retryAtFor: (state: AccountState, at: number, windowMs: number) => number;
  promoteNext: (state: AccountState, at: number) => void;
};

export const createAcquireDecision = (ctx: AcquireContext) => async (
  input: RateGateAcquireInput,
  config: RateGateConfig,
  account: AccountResolution,
  at: number,
): Promise<RateGateAcquireAnswer> => {
  const windowMs = config.windowMinutes * 60_000;
  const kind = input.kind?.trim() || 'primary';
  const priority = isPriorityKind(kind);
  const requestKey = normalizeRequestKey(input.requestKey);
  if (input.parentID) ctx.rememberParent(input.sessionID, input.parentID);
  const { state, key: accountKey } = ctx.getOrCreate(account, input.providerID);
  ctx.reconcile(state, at, windowMs);

  let carried = false;
  if (priority) {
    carried = ctx.consumeCarriedPriority(input.sessionID, at, { providerID: input.providerID, account });
    if (carried) {
      if (state.owner && ctx.lineageOf(state.owner.sessionId) !== ctx.lineageOf(input.sessionID)) {
        state.owner = null;
      }
      if (!state.owner) ctx.createOwner(state, input.sessionID, kind, at, requestKey);
      else ctx.touchOwner(state, at, input.sessionID);
    }
  }

  const remaining = ctx.effectiveRemaining(state, config.requests);
  const baseLog = {
    accountKey,
    providerID: input.providerID,
    modelID: input.modelID,
    kind,
    sessionID: input.sessionID,
    requestKey: requestKey ?? undefined,
    granted: state.grants.length,
    limit: config.requests,
    carried,
  };

  const owner = state.owner;
  const ownerRequest = owner !== null && priority && ctx.lineageOf(input.sessionID) === ctx.lineageOf(owner.sessionId);

  if (ownerRequest) {
    if (remaining > 0) {
      if (owner.cooldownUntil !== null
        && at >= owner.cooldownUntil
        && (state.limitedUntil === null || state.limitedUntil <= at)) {
        owner.holdStartedAt = at;
        owner.cooldownUntil = null;
      }
      ctx.removeWaiter(state, input.sessionID, requestKey);
      ctx.touchOwner(state, at, input.sessionID);
      ctx.spendGrant(state, at);
      const answer: RateGateAcquireAnswer = {
        action: 'pass',
        gated: true,
        accountKey,
        remaining: ctx.effectiveRemaining(state, config.requests),
        resetAt: ctx.retryAtFor(state, at, windowMs),
        owner: true,
        priority: true,
        leaseUntil: owner.leaseUntil,
      };
      ctx.log({
        event: 'grant',
        ...baseLog,
        granted: state.grants.length,
        remaining: answer.remaining,
        resetAt: answer.resetAt,
        limitedUntil: state.limitedUntil,
        authoritativeRemaining: state.authoritative?.remaining ?? null,
        ownerSessionId: owner.sessionId,
        priority: true,
        leaseUntil: owner.leaseUntil,
      });
      ctx.scheduleBroadcast();
      return answer;
    }

    const waiter = ctx.upsertWaiter(state, input, kind, at);
    const index = ctx.waiterIndex(state, waiter.key);
    ctx.touchOwner(state, at, input.sessionID);
    if (state.owner && state.limitedUntil !== null && state.limitedUntil > at) {
      state.owner.cooldownUntil = Math.max(state.owner.cooldownUntil ?? 0, state.limitedUntil);
    }
    const retryAt = Math.max(at + 1, ctx.retryAtFor(state, at, windowMs));
    waiter.retryAt = retryAt;
    ctx.log({
      event: 'wait',
      ...baseLog,
      remaining,
      queuePosition: Math.max(0, index),
      position: index + 1,
      retryAt,
      resetAt: ctx.retryAtFor(state, at, windowMs),
      limitedUntil: state.limitedUntil,
      authoritativeRemaining: state.authoritative?.remaining ?? null,
      waiters: state.waiters.length,
      ownerSessionId: state.owner?.sessionId ?? owner.sessionId,
      waitingForOwner: false,
      priority: true,
      leaseUntil: state.owner?.leaseUntil ?? null,
    });
    ctx.scheduleBroadcast();
    return {
      action: 'wait',
      gated: true,
      accountKey,
      retryAt,
      owner: true,
      priority: true,
      position: index + 1,
      leaseUntil: state.owner?.leaseUntil ?? null,
    };
  }

  if (owner) {
    const waiter = ctx.upsertWaiter(state, input, kind, at);
    const index = ctx.waiterIndex(state, waiter.key);
    const stagger = Math.min(Math.max(0, index), MAX_STAGGER_POSITIONS) * WAIT_STAGGER_MS;
    let retryAt: number;
    if (remaining <= 0) {
      retryAt = Math.max(at + 1, ctx.retryAtFor(state, at, windowMs) + stagger);
    } else {
      const sameLineage = ctx.lineageOf(input.sessionID) === ctx.lineageOf(owner.sessionId);
      const holdYieldAt = sameLineage ? Number.POSITIVE_INFINITY : owner.holdStartedAt + ctx.maxOwnerHoldMs;
      const wakeAt = Math.min(owner.leaseUntil, holdYieldAt, at + ctx.waiterPollMs);
      retryAt = Math.max(at + 1, wakeAt) + stagger;
    }
    waiter.retryAt = retryAt;
    ctx.log({
      event: 'wait',
      ...baseLog,
      remaining,
      queuePosition: Math.max(0, index),
      position: index + 1,
      retryAt,
      resetAt: ctx.retryAtFor(state, at, windowMs),
      limitedUntil: state.limitedUntil,
      authoritativeRemaining: state.authoritative?.remaining ?? null,
      waiters: state.waiters.length,
      ownerSessionId: owner.sessionId,
      waitingForOwner: true,
      priority,
      leaseUntil: owner.leaseUntil,
    });
    ctx.scheduleBroadcast();
    return {
      action: 'wait',
      gated: true,
      accountKey,
      retryAt,
      owner: false,
      priority,
      position: index + 1,
      leaseUntil: owner.leaseUntil,
    };
  }

  if (state.waiters.length > 0) {
    const head = state.waiters[0];
    const matchHead = head !== undefined
      && head.sessionId === input.sessionID
      && head.requestKey === requestKey;
    if (matchHead && head !== undefined && !isPriorityKind(head.kind)) {
      if (remaining > 0) {
        ctx.removeWaiter(state, input.sessionID, requestKey);
        ctx.spendGrant(state, at);
        ctx.promoteNext(state, at);
        const answer: RateGateAcquireAnswer = {
          action: 'pass',
          gated: true,
          accountKey,
          remaining: ctx.effectiveRemaining(state, config.requests),
          resetAt: ctx.retryAtFor(state, at, windowMs),
          owner: false,
          priority: false,
          leaseUntil: null,
        };
        ctx.log({
          event: 'grant',
          ...baseLog,
          granted: state.grants.length,
          remaining: answer.remaining,
          resetAt: answer.resetAt,
          limitedUntil: state.limitedUntil,
          authoritativeRemaining: state.authoritative?.remaining ?? null,
          ownerSessionId: state.owner?.sessionId ?? null,
          priority: false,
          leaseUntil: null,
        });
        ctx.scheduleBroadcast();
        return answer;
      }
      const retryAt = Math.max(at + 1, ctx.retryAtFor(state, at, windowMs));
      head.lastSeenAt = at;
      head.retryAt = retryAt;
      ctx.log({
        event: 'wait',
        ...baseLog,
        remaining,
        queuePosition: 0,
        position: 1,
        retryAt,
        resetAt: ctx.retryAtFor(state, at, windowMs),
        limitedUntil: state.limitedUntil,
        authoritativeRemaining: state.authoritative?.remaining ?? null,
        waiters: state.waiters.length,
        ownerSessionId: null,
        waitingForOwner: false,
        priority: false,
        leaseUntil: null,
      });
      ctx.scheduleBroadcast();
      return {
        action: 'wait',
        gated: true,
        accountKey,
        retryAt,
        owner: false,
        priority: false,
        position: 1,
        leaseUntil: null,
      };
    }
    const waiter = ctx.upsertWaiter(state, input, kind, at);
    const index = ctx.waiterIndex(state, waiter.key);
    const stagger = Math.min(Math.max(0, index), MAX_STAGGER_POSITIONS) * WAIT_STAGGER_MS;
    const retryAt = remaining > 0
      ? Math.max(at + 1, at + ctx.waiterPollMs + stagger)
      : Math.max(at + 1, ctx.retryAtFor(state, at, windowMs) + stagger);
    waiter.retryAt = retryAt;
    ctx.log({
      event: 'wait',
      ...baseLog,
      remaining,
      queuePosition: Math.max(0, index),
      position: index + 1,
      retryAt,
      resetAt: ctx.retryAtFor(state, at, windowMs),
      limitedUntil: state.limitedUntil,
      authoritativeRemaining: state.authoritative?.remaining ?? null,
      waiters: state.waiters.length,
      ownerSessionId: null,
      waitingForOwner: false,
      priority,
      leaseUntil: null,
    });
    ctx.scheduleBroadcast();
    return {
      action: 'wait',
      gated: true,
      accountKey,
      retryAt,
      owner: false,
      priority,
      position: index + 1,
      leaseUntil: null,
    };
  }

  if (priority) {
    const leased = ctx.createOwner(state, input.sessionID, kind, at, requestKey);
    if (remaining > 0) {
      ctx.touchOwner(state, at, input.sessionID);
      ctx.spendGrant(state, at);
      const answer: RateGateAcquireAnswer = {
        action: 'pass',
        gated: true,
        accountKey,
        remaining: ctx.effectiveRemaining(state, config.requests),
        resetAt: ctx.retryAtFor(state, at, windowMs),
        owner: true,
        priority: true,
        leaseUntil: leased.leaseUntil,
      };
      ctx.log({
        event: 'grant',
        ...baseLog,
        granted: state.grants.length,
        remaining: answer.remaining,
        resetAt: answer.resetAt,
        limitedUntil: state.limitedUntil,
        authoritativeRemaining: state.authoritative?.remaining ?? null,
        ownerSessionId: leased.sessionId,
        priority: true,
        leaseUntil: leased.leaseUntil,
      });
      ctx.scheduleBroadcast();
      return answer;
    }
    const waiter = ctx.upsertWaiter(state, input, kind, at);
    ctx.touchOwner(state, at, input.sessionID);
    const retryAt = Math.max(at + 1, ctx.retryAtFor(state, at, windowMs));
    waiter.retryAt = retryAt;
    ctx.log({
      event: 'wait',
      ...baseLog,
      remaining,
      queuePosition: 0,
      position: 1,
      retryAt,
      resetAt: ctx.retryAtFor(state, at, windowMs),
      limitedUntil: state.limitedUntil,
      authoritativeRemaining: state.authoritative?.remaining ?? null,
      waiters: state.waiters.length,
      ownerSessionId: leased.sessionId,
      waitingForOwner: false,
      priority: true,
      leaseUntil: leased.leaseUntil,
    });
    ctx.scheduleBroadcast();
    return {
      action: 'wait',
      gated: true,
      accountKey,
      retryAt,
      owner: true,
      priority: true,
      position: 1,
      leaseUntil: leased.leaseUntil,
    };
  }

  if (remaining > 0) {
    ctx.spendGrant(state, at);
    const answer: RateGateAcquireAnswer = {
      action: 'pass',
      gated: true,
      accountKey,
      remaining: ctx.effectiveRemaining(state, config.requests),
      resetAt: ctx.retryAtFor(state, at, windowMs),
      owner: false,
      priority: false,
      leaseUntil: null,
    };
    ctx.log({
      event: 'grant',
      ...baseLog,
      granted: state.grants.length,
      remaining: answer.remaining,
      resetAt: answer.resetAt,
      limitedUntil: state.limitedUntil,
      authoritativeRemaining: state.authoritative?.remaining ?? null,
      ownerSessionId: null,
      priority: false,
      leaseUntil: null,
    });
    ctx.scheduleBroadcast();
    return answer;
  }

  const waiter = ctx.upsertWaiter(state, input, kind, at);
  const retryAt = Math.max(at + 1, ctx.retryAtFor(state, at, windowMs));
  waiter.retryAt = retryAt;
  ctx.log({
    event: 'wait',
    ...baseLog,
    remaining,
    queuePosition: 0,
    position: 1,
    retryAt,
    resetAt: ctx.retryAtFor(state, at, windowMs),
    limitedUntil: state.limitedUntil,
    authoritativeRemaining: state.authoritative?.remaining ?? null,
    waiters: state.waiters.length,
    ownerSessionId: null,
    waitingForOwner: false,
    priority: false,
    leaseUntil: null,
  });
  ctx.scheduleBroadcast();
  return {
    action: 'wait',
    gated: true,
    accountKey,
    retryAt,
    owner: false,
    priority: false,
    position: 1,
    leaseUntil: null,
  };
};
