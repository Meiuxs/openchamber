import {
  MAX_STATE_ALIASES,
  WAITING_TTL_MS,
  isPriorityKind,
  type AccountState,
  type OwnerLease,
  type ResolvedAccountState,
} from './contracts.js';
import type { AccountResolution } from './policy.js';

export type AccountStateStoreDependencies = {
  now: () => number;
  getLineage: (sessionID: string) => string;
  ownerLeaseTtlMs: number;
  maxOwnerHoldMs: number;
  resolveAccount: (providerID: string) => Promise<AccountResolution>;
  resolveCredentialAccount?: ((credentialID: string, providerID: string) => Promise<AccountResolution | null>) | undefined;
  invalidateAccount?: ((providerID?: string) => void) | undefined;
};

export const createAccountStateStore = (deps: AccountStateStoreDependencies) => {
  const now = deps.now;
  const ownerLeaseTtlMs = deps.ownerLeaseTtlMs;
  const maxOwnerHoldMs = deps.maxOwnerHoldMs;
  const lineageOf = deps.getLineage;
  const states = new Map<string, AccountState>();
  const stateAliases = new Map<string, string>();
  const lastActiveAccountKey = new Map<string, string>();
  const borrowedAccounts = new Map<string, { credentialID: string; until: number; primaryKey?: string | undefined }>();
  const credentialStateKeys = new Map<string, string>();

  const resolveStateKey = (key: string) => {
    let current = key;
    const seen = new Set<string>();
    while (stateAliases.has(current) && !seen.has(current)) {
      seen.add(current);
      const next = stateAliases.get(current);
      if (next === undefined || next === current) break;
      current = next;
    }
    return current;
  };

  const findState = (key: string | null | undefined): { key: string; state: AccountState } | null => {
    if (!key) return null;
    const canonical = resolveStateKey(key);
    const state = states.get(canonical);
    return state ? { key: canonical, state } : null;
  };

  const credentialStateKey = (credentialID: string): string | null => {
    const recorded = credentialStateKeys.get(credentialID);
    if (recorded) {
      const canonical = resolveStateKey(recorded);
      if (states.has(canonical)) return canonical;
    }
    for (const candidate of [`credential:${credentialID}`, credentialID]) {
      const canonical = resolveStateKey(candidate);
      if (states.has(canonical)) return canonical;
    }
    return null;
  };

  const findCredentialState = (credentialID: string): ResolvedAccountState | null => {
    const key = credentialStateKey(credentialID);
    if (!key) return null;
    const state = states.get(key);
    return state ? { key, state } : null;
  };

  const clearCredentialState = (credentialID: string, protectedKeys: ReadonlySet<string> = new Set()): boolean => {
    const found = findCredentialState(credentialID);
    if (!found || protectedKeys.has(found.key)) return false;
    const { state } = found;
    const changed = state.owner !== null || state.waiters.length > 0 || state.fairnessKey !== null;
    state.owner = null;
    state.waiters = [];
    state.fairnessKey = null;
    return changed;
  };

  const activeStateKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const activeKey of lastActiveAccountKey.values()) {
      const resolved = resolveStateKey(activeKey);
      if (states.has(resolved)) keys.add(resolved);
    }
    return keys;
  };

  const setAlias = (alias: string, target: string) => {
    if (!alias || alias === target) return;
    stateAliases.delete(alias);
    stateAliases.set(alias, target);
    while (stateAliases.size > MAX_STATE_ALIASES) {
      const oldest = stateAliases.keys().next().value;
      if (oldest === undefined) break;
      stateAliases.delete(oldest);
    }
  };

  const remapAliases = (from: string, to: string) => {
    for (const [alias, target] of [...stateAliases]) {
      if (alias !== from && target === from) setAlias(alias, to);
    }
    setAlias(from, to);
    for (const [providerID, key] of lastActiveAccountKey) {
      if (resolveStateKey(key) === to) lastActiveAccountKey.set(providerID, to);
    }
    for (const [credentialID, key] of credentialStateKeys) {
      if (resolveStateKey(key) === to) credentialStateKeys.set(credentialID, to);
    }
  };

  const deleteState = (key: string) => {
    states.delete(key);
    for (const [alias, target] of [...stateAliases]) {
      if (alias === key || target === key) stateAliases.delete(alias);
    }
    for (const [credentialID, target] of [...credentialStateKeys]) {
      if (target === key) credentialStateKeys.delete(credentialID);
    }
  };

  const resolveNormalAccount = async (providerID: string): Promise<AccountResolution> => {
    try {
      return await deps.resolveAccount(providerID);
    } catch {
      return { key: `provider:${providerID}`, label: null };
    }
  };

  const activeBorrow = (providerID: string, at: number) => {
    const borrow = borrowedAccounts.get(providerID);
    if (!borrow) return null;
    if (borrow.until <= at) {
      borrowedAccounts.delete(providerID);
      clearCredentialState(borrow.credentialID, activeStateKeys());
      return null;
    }
    return borrow;
  };

  const activeProviderState = (providerID: string, at: number): ResolvedAccountState | null => {
    const borrow = activeBorrow(providerID, at);
    if (borrow) {
      const activeKey = lastActiveAccountKey.get(providerID);
      if (borrow.primaryKey !== undefined && activeKey !== undefined && activeKey !== borrow.primaryKey) {
        borrowedAccounts.delete(providerID);
        clearCredentialState(borrow.credentialID, activeStateKeys());
      } else {
        return findCredentialState(borrow.credentialID);
      }
    }
    const activeKey = lastActiveAccountKey.get(providerID);
    return activeKey ? findState(activeKey) : null;
  };

  const resolveEffectiveAccount = async (providerID: string): Promise<AccountResolution> => {
    const normal = await resolveNormalAccount(providerID);
    lastActiveAccountKey.set(providerID, normal.key);
    const at = now();
    const borrow = activeBorrow(providerID, at);
    if (!borrow) return normal;
    if (borrow.primaryKey === undefined) borrow.primaryKey = normal.key;
    else if (normal.key !== borrow.primaryKey) {
      borrowedAccounts.delete(providerID);
      clearCredentialState(borrow.credentialID, activeStateKeys());
      return normal;
    }
    let target: AccountResolution | null = null;
    if (deps.resolveCredentialAccount) {
      try {
        target = await deps.resolveCredentialAccount(borrow.credentialID, providerID);
      } catch {
        target = null;
      }
    }
    return target ?? { key: `credential:${borrow.credentialID}`, label: null, credentialID: borrow.credentialID };
  };

  const createOwner = (state: AccountState, sessionId: string, kind: string, at: number, requestKey?: string | null): OwnerLease => {
    const cooled = state.limitedUntil !== null && state.limitedUntil > at;
    const owner: OwnerLease = {
      sessionId,
      kind,
      acquiredAt: at,
      holdStartedAt: at,
      lastHeartbeatAt: at,
      leaseUntil: Math.max(at + ownerLeaseTtlMs, cooled && state.limitedUntil !== null ? state.limitedUntil + ownerLeaseTtlMs : 0),
      cooldownUntil: cooled ? state.limitedUntil : null,
      activeMembers: new Map([[sessionId, at]]),
      requestKey: requestKey ?? null,
    };
    state.owner = owner;
    state.fairnessKey = null;
    state.lastActivityAt = at;
    return owner;
  };

  const touchOwner = (state: AccountState, at: number, sessionId: string) => {
    const owner = state.owner;
    if (!owner) return;
    if (lineageOf(sessionId) !== lineageOf(owner.sessionId)) return;
    owner.lastHeartbeatAt = at;
    owner.leaseUntil = Math.max(owner.leaseUntil, at + ownerLeaseTtlMs);
    owner.activeMembers.set(sessionId, at);
    state.lastActivityAt = at;
  };

  const retainOwnerThroughCooldown = (state: AccountState, at: number) => {
    const owner = state.owner;
    if (!owner || state.limitedUntil === null || state.limitedUntil <= at) return;
    owner.cooldownUntil = Math.max(owner.cooldownUntil ?? 0, state.limitedUntil);
    owner.leaseUntil = Math.max(owner.leaseUntil, state.limitedUntil + ownerLeaseTtlMs);
  };

  const pruneWaitersAndOwner = (state: AccountState, at: number) => {
    state.waiters = state.waiters.filter((waiter) => waiter.lastSeenAt + WAITING_TTL_MS > at);
    if (state.fairnessKey !== null && !state.waiters.some((waiter) => waiter.key === state.fairnessKey)) {
      state.fairnessKey = null;
    }
    const owner = state.owner;
    if (!owner) return;
    for (const [sessionId, seenAt] of [...owner.activeMembers]) {
      if (sessionId !== owner.sessionId && seenAt + ownerLeaseTtlMs <= at) owner.activeMembers.delete(sessionId);
    }
    if (owner.leaseUntil <= at) state.owner = null;
  };

  const promoteNext = (state: AccountState, at: number) => {
    if (state.owner) return;
    if (state.fairnessKey !== null) {
      const target = state.waiters.find((waiter) => waiter.key === state.fairnessKey);
      if (target && !isPriorityKind(target.kind)) return;
      state.fairnessKey = null;
    }
    const head = state.waiters[0];
    if (!head) return;
    const priorityWaiter = state.waiters.find((waiter) => isPriorityKind(waiter.kind));
    if (!priorityWaiter) {
      head.retryAt = Math.min(head.retryAt, at);
      return;
    }
    createOwner(state, priorityWaiter.sessionId, priorityWaiter.kind, at, priorityWaiter.requestKey);
    priorityWaiter.retryAt = Math.min(priorityWaiter.retryAt, at);
  };

  const fairnessYield = (state: AccountState, at: number) => {
    const owner = state.owner;
    if (!owner) return;
    if (state.limitedUntil !== null && state.limitedUntil > at) return;
    if (at - owner.holdStartedAt < maxOwnerHoldMs) return;
    const ownerLineage = lineageOf(owner.sessionId);
    const priorityChallenger = state.waiters.find((waiter) => isPriorityKind(waiter.kind) && lineageOf(waiter.sessionId) !== ownerLineage);
    const challenger = priorityChallenger
      ?? state.waiters.find((waiter) => lineageOf(waiter.sessionId) !== ownerLineage);
    if (!challenger) return;
    state.owner = null;
    challenger.retryAt = Math.min(challenger.retryAt, at);
    if (isPriorityKind(challenger.kind)) {
      state.fairnessKey = null;
      createOwner(state, challenger.sessionId, challenger.kind, at, challenger.requestKey);
      return;
    }
    const index = state.waiters.indexOf(challenger);
    if (index > 0) state.waiters.unshift(...state.waiters.splice(index, 1));
    state.fairnessKey = challenger.key;
  };

  const reconcile = (state: AccountState, at: number, windowMs: number) => {
    prune(state, at, windowMs);
    if (state.owner) {
      if (state.owner.cooldownUntil !== null
        && at >= state.owner.cooldownUntil
        && (state.limitedUntil === null || state.limitedUntil <= at)) {
        state.owner.holdStartedAt = at;
        state.owner.cooldownUntil = null;
      }
      fairnessYield(state, at);
    }
    if (!state.owner) promoteNext(state, at);
  };

  const sameLineageOwner = (owner: OwnerLease) => {
    owner.activeMembers = new Map(
      [...owner.activeMembers].filter(([sessionId]) => lineageOf(sessionId) === lineageOf(owner.sessionId)),
    );
    if (!owner.activeMembers.has(owner.sessionId)) owner.activeMembers.set(owner.sessionId, owner.lastHeartbeatAt);
  };

  const mergeOwners = (intoOwner: OwnerLease, fromOwner: OwnerLease): OwnerLease => {
    const intoLineage = lineageOf(intoOwner.sessionId);
    const fromLineage = lineageOf(fromOwner.sessionId);
    let survivor: OwnerLease;
    let other: OwnerLease;
    if (intoLineage === fromLineage) {
      if (fromOwner.leaseUntil > intoOwner.leaseUntil) {
        survivor = fromOwner;
        other = intoOwner;
      } else {
        survivor = intoOwner;
        other = fromOwner;
      }
      survivor.acquiredAt = Math.min(survivor.acquiredAt, other.acquiredAt);
      survivor.holdStartedAt = Math.min(survivor.holdStartedAt, other.holdStartedAt);
      survivor.lastHeartbeatAt = Math.max(survivor.lastHeartbeatAt, other.lastHeartbeatAt);
      survivor.leaseUntil = Math.max(survivor.leaseUntil, other.leaseUntil);
      survivor.requestKey = survivor.requestKey ?? other.requestKey;
      if (survivor.cooldownUntil === null) survivor.cooldownUntil = other.cooldownUntil;
      else if (other.cooldownUntil !== null) survivor.cooldownUntil = Math.max(survivor.cooldownUntil, other.cooldownUntil);
    } else {
      const fromWins = fromOwner.leaseUntil > intoOwner.leaseUntil
        || (fromOwner.leaseUntil === intoOwner.leaseUntil && fromOwner.acquiredAt < intoOwner.acquiredAt);
      survivor = fromWins ? fromOwner : intoOwner;
      other = fromWins ? intoOwner : fromOwner;
      survivor.requestKey = survivor.requestKey ?? other.requestKey;
    }
    const survivorLineage = lineageOf(survivor.sessionId);
    for (const [sessionId, seenAt] of other.activeMembers) {
      if (lineageOf(sessionId) !== survivorLineage) continue;
      const current = survivor.activeMembers.get(sessionId);
      if (current === undefined || seenAt > current) survivor.activeMembers.set(sessionId, seenAt);
    }
    sameLineageOwner(survivor);
    return survivor;
  };

  const mergeStates = (fromKey: string, intoKey: string) => {
    if (fromKey === intoKey) return;
    const from = states.get(fromKey);
    const into = states.get(intoKey);
    if (!from || !into) return;
    for (const providerID of from.providerIds) into.providerIds.add(providerID);
    if (!into.label && from.label) into.label = from.label;
    into.grants = [...into.grants, ...from.grants].sort((left, right) => left - right);
    if (from.limitedUntil !== null) {
      into.limitedUntil = into.limitedUntil === null ? from.limitedUntil : Math.max(into.limitedUntil, from.limitedUntil);
    }
    into.lastActivityAt = Math.max(into.lastActivityAt, from.lastActivityAt);
    if (from.authoritative) {
      if (!into.authoritative || from.authoritative.resetAt > into.authoritative.resetAt) {
        into.authoritative = { ...from.authoritative };
      } else if (from.authoritative.resetAt === into.authoritative.resetAt) {
        into.authoritative = {
          remaining: Math.min(into.authoritative.remaining, from.authoritative.remaining),
          resetAt: into.authoritative.resetAt,
        };
      }
    }
    into.consecutive429 = Math.max(into.consecutive429, from.consecutive429);
    for (const waiter of from.waiters) {
      const existing = into.waiters.find((candidate) => candidate.key === waiter.key);
      if (!existing) {
        into.waiters.push(waiter);
      } else {
        existing.enqueuedAt = Math.min(existing.enqueuedAt, waiter.enqueuedAt);
        existing.sequence = Math.min(existing.sequence, waiter.sequence);
        existing.lastSeenAt = Math.max(existing.lastSeenAt, waiter.lastSeenAt);
        existing.retryAt = Math.min(existing.retryAt, waiter.retryAt);
      }
    }
    into.waiters.sort((left, right) => left.enqueuedAt - right.enqueuedAt || left.sequence - right.sequence);
    if (into.fairnessKey === null && from.fairnessKey !== null) {
      const target = into.waiters.find((waiter) => waiter.key === from.fairnessKey);
      if (target) into.fairnessKey = target.key;
    }
    if (!into.owner && from.owner) {
      into.owner = from.owner;
      sameLineageOwner(into.owner);
    } else if (into.owner && from.owner) {
      into.owner = mergeOwners(into.owner, from.owner);
    } else if (into.owner) {
      sameLineageOwner(into.owner);
    }
    if (into.owner) {
      if (into.limitedUntil !== null) {
        into.owner.cooldownUntil = Math.max(into.owner.cooldownUntil ?? 0, into.limitedUntil);
        into.owner.leaseUntil = Math.max(into.owner.leaseUntil, into.limitedUntil + ownerLeaseTtlMs);
      }
    }
    states.delete(fromKey);
    remapAliases(fromKey, intoKey);
  };

  const getOrCreate = (account: AccountResolution, providerID: string): ResolvedAccountState => {
    const candidates: string[] = [];
    const collect = (key: string) => {
      const canonical = resolveStateKey(key);
      if (states.has(canonical) && !candidates.includes(canonical)) candidates.push(canonical);
    };
    collect(account.key);
    for (const alias of account.aliases ?? []) collect(alias);
    const provisionalKey = `provider:${providerID}`;
    if (account.key !== provisionalKey) collect(provisionalKey);
    if (account.credentialID) {
      const previousCredentialKey = credentialStateKeys.get(account.credentialID);
      if (previousCredentialKey) collect(previousCredentialKey);
    }

    let canonical = candidates.find((key) => key.startsWith('credential:'));
    if (!canonical && account.key.startsWith('credential:')) canonical = account.key;
    if (!canonical && !account.key.startsWith('provider:')) canonical = account.key;
    if (!canonical) canonical = candidates[0] ?? account.key;

    let state = states.get(canonical);
    if (!state) {
      const existingKey = candidates.find((key) => key !== canonical);
      const existing = existingKey ? states.get(existingKey) : undefined;
      if (existingKey && existing) {
        state = existing;
        states.delete(existingKey);
        states.set(canonical, state);
        remapAliases(existingKey, canonical);
      } else {
        state = {
          label: null,
          providerIds: new Set(),
          grants: [],
          authoritative: null,
          limitedUntil: null,
          consecutive429: 0,
          waiters: [],
          owner: null,
          fairnessKey: null,
          lastActivityAt: now(),
        };
        states.set(canonical, state);
      }
    }
    for (const candidate of candidates) {
      const resolved = resolveStateKey(candidate);
      if (resolved !== canonical && states.has(resolved)) mergeStates(resolved, canonical);
    }
    if (account.key !== canonical) setAlias(account.key, canonical);
    for (const alias of account.aliases ?? []) {
      if (alias !== canonical) setAlias(alias, canonical);
    }
    state.providerIds.add(providerID);
    state.lastActivityAt = now();
    if (!state.label && account.label) state.label = account.label;
    if (account.credentialID) credentialStateKeys.set(account.credentialID, canonical);
    return { key: canonical, state };
  };

  const prune = (state: AccountState, at: number, windowMs: number) => {
    state.grants = state.grants.filter((grantedAt) => grantedAt > at - windowMs);
    if (state.limitedUntil !== null && state.limitedUntil <= at) state.limitedUntil = null;
    if (state.authoritative && state.authoritative.resetAt <= at) state.authoritative = null;
    pruneWaitersAndOwner(state, at);
  };

  const invalidateAccount = (providerID?: string): boolean => {
    let changed = false;
    const protectedKeys = activeStateKeys();
    if (providerID) {
      const borrow = borrowedAccounts.get(providerID);
      borrowedAccounts.delete(providerID);
      lastActiveAccountKey.delete(providerID);
      if (borrow && clearCredentialState(borrow.credentialID, protectedKeys)) changed = true;
      deps.invalidateAccount?.(providerID);
      return changed;
    }
    for (const borrow of borrowedAccounts.values()) {
      if (clearCredentialState(borrow.credentialID, protectedKeys)) changed = true;
    }
    borrowedAccounts.clear();
    lastActiveAccountKey.clear();
    deps.invalidateAccount?.();
    return changed;
  };

  return {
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
    invalidateAccount,
  };
};
