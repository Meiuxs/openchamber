import type { AccountResolution } from './policy.js';
import { FAILOVER_CARRY_TTL_MS, MAX_LINEAGE_DEPTH, MAX_SESSION_PARENTS } from './contracts.js';

export type CarriedPriorityScope = {
  providerID?: string | undefined;
  credentialID?: string | undefined;
};

export type CarriedPriorityTarget = {
  providerID: string;
  account: AccountResolution;
};

export type SessionLineageTracker = {
  rememberParent: (sessionID: string, parentID: string | null | undefined) => void;
  lineageOf: (sessionID: string) => string;
  carryPriority: (sessionID: string, at: number, scope?: CarriedPriorityScope) => void;
  consumeCarriedPriority: (sessionID: string, at: number, target?: CarriedPriorityTarget) => boolean;
};

type CarriedPriorityEntry = {
  sessionId: string;
  expiresAt: number;
  targetProviderID?: string | undefined;
  targetCredentialID?: string | undefined;
};

type SessionLineageTrackerOptions = {
  protectedSessions?: () => Iterable<string>;
};

export const createSessionLineageTracker = (options: SessionLineageTrackerOptions = {}): SessionLineageTracker => {
  const sessionParents = new Map<string, string | null>();
  const carriedPriority = new Map<string, CarriedPriorityEntry>();

  const protectedParentKeys = () => {
    const roots = new Set<string>(options.protectedSessions?.() ?? []);
    for (const key of carriedPriority.keys()) roots.add(key);
    const keep = new Set<string>();
    for (const root of roots) {
      const seen = new Set<string>();
      let current: string | null | undefined = root;
      while (current && !seen.has(current) && seen.size <= MAX_SESSION_PARENTS) {
        seen.add(current);
        keep.add(current);
        if (!sessionParents.has(current)) break;
        current = sessionParents.get(current);
      }
    }
    return keep;
  };

  const rememberParent = (sessionID: string, parentID: string | null | undefined) => {
    if (!sessionID) return;
    if (parentID === null) {
      sessionParents.delete(sessionID);
      sessionParents.set(sessionID, null);
    } else if (parentID && parentID !== sessionID) {
      let cursor: string | null | undefined = parentID;
      let depth = 0;
      while (cursor && depth < MAX_LINEAGE_DEPTH) {
        if (cursor === sessionID) return;
        cursor = sessionParents.get(cursor);
        depth += 1;
      }
      sessionParents.delete(sessionID);
      sessionParents.set(sessionID, parentID);
    } else {
      return;
    }
    if (sessionParents.size > MAX_SESSION_PARENTS) {
      const keep = protectedParentKeys();
      while (sessionParents.size > MAX_SESSION_PARENTS) {
        let removed = false;
        for (const key of sessionParents.keys()) {
          if (keep.has(key)) continue;
          sessionParents.delete(key);
          removed = true;
          break;
        }
        if (!removed) break;
      }
    }
  };

  const lineageOf = (sessionID: string): string => {
    const seen = new Set<string>();
    let current = sessionID;
    for (let depth = 0; depth < MAX_LINEAGE_DEPTH; depth += 1) {
      if (seen.has(current)) return current;
      seen.add(current);
      const parent = sessionParents.get(current);
      if (!parent) return current;
      current = parent;
    }
    return current;
  };

  const pruneCarriedPriority = (at: number) => {
    for (const [key, entry] of carriedPriority) {
      if (entry.expiresAt <= at) carriedPriority.delete(key);
    }
  };

  const carryPriority = (sessionID: string, at: number, scope: CarriedPriorityScope = {}) => {
    pruneCarriedPriority(at);
    carriedPriority.set(sessionID, {
      sessionId: sessionID,
      expiresAt: at + FAILOVER_CARRY_TTL_MS,
      targetProviderID: scope.providerID?.trim() || undefined,
      targetCredentialID: scope.credentialID?.trim() || undefined,
    });
  };

  const matchesTarget = (entry: CarriedPriorityEntry, target: CarriedPriorityTarget | undefined) => {
    if (entry.targetProviderID && (!target || target.providerID !== entry.targetProviderID)) return false;
    if (!entry.targetCredentialID) return true;
    if (!target) return false;
    const account = target.account;
    const credentialID = entry.targetCredentialID;
    return account.credentialID === credentialID
      || account.key === credentialID
      || account.key === `credential:${credentialID}`;
  };

  const consumeCarriedPriority = (
    sessionID: string,
    at: number,
    target?: CarriedPriorityTarget,
  ): boolean => {
    pruneCarriedPriority(at);
    const lineage = lineageOf(sessionID);
    for (const [key, entry] of carriedPriority) {
      if (key !== sessionID && lineageOf(key) !== lineage) continue;
      if (!matchesTarget(entry, target)) continue;
      carriedPriority.delete(key);
      return true;
    }
    return false;
  };

  return { rememberParent, lineageOf, carryPriority, consumeCarriedPriority };
};
