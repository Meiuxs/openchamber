import type { Application, ExpressFactory, Request, RequestHandler } from '../shared/http-contracts.js';
import type { AccountResolution, RateGatePolicyInput, RateGateSettingsInput } from './policy.js';

export const WAITING_TTL_MS = 90_000;
export const WAIT_STAGGER_MS = 250;
export const OWNER_LEASE_TTL_MS = 90_000;
export const OWNER_HEARTBEAT_INTERVAL_MS = 15_000;
export const MAX_OWNER_HOLD_MS = 10 * 60_000;
export const WAITER_POLL_MS = 2_000;
export const FAILOVER_CARRY_TTL_MS = 60_000;
export const FALLBACK_COOLDOWN_MS = 1_000;
export const MAX_BACKOFF_MS = 5 * 60_000;
export const MAX_STAGGER_POSITIONS = 8;
export const SUPPORT_FAILURE_TTL_MS = 30_000;
export const SUPPORT_SUCCESS_TTL_MS = 5 * 60_000;
export const MAX_SESSION_PARENTS = 2048;
export const MAX_LINEAGE_DEPTH = 64;
export const MAX_STATE_ALIASES = 4096;
export const STATE_IDLE_TTL_MS = 60 * 60_000;
const AUXILIARY_KINDS = new Set(['title', 'generate']);

export const isPriorityKind = (kind: string) => !AUXILIARY_KINDS.has(kind);

export const normalizeRequestKey = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

export type RateGateLogDetails = Record<string, string | number | boolean | null | undefined>;

export type RateGateAcquireInput = {
  providerID: string;
  modelID: string;
  kind?: string | undefined;
  url?: string | undefined;
  sessionID: string;
  requestKey?: string | undefined;
  parentID?: string | undefined;
};

export type RateGateAcquireAnswer =
  | { action: 'pass'; gated: false }
  | {
    action: 'pass';
    gated: true;
    accountKey: string;
    remaining: number;
    resetAt: number;
    owner?: boolean;
    priority?: boolean;
    leaseUntil?: number | null;
  }
  | {
    action: 'wait';
    gated: true;
    accountKey: string;
    retryAt: number;
    owner?: boolean;
    priority?: boolean;
    position?: number;
    leaseUntil?: number | null;
  };

export type ParsedReport = {
  providerID: string;
  sessionID: string;
  accountKey?: string | undefined;
  url?: string | undefined;
  status: number;
  retryAfterMs?: number | undefined;
  remaining?: number | string | undefined;
  resetAt?: number | string | undefined;
  headers?: Record<string, string> | undefined;
};

export type RateGateReportInput = ParsedReport;

export type RateGateHeartbeatInput = {
  sessionID: string;
  providerID?: string | undefined;
  accountKey?: string | undefined;
  parentID?: string | undefined;
  requestKey?: string | undefined;
};

export type RateGateReleaseInput = RateGateHeartbeatInput;

export type RateGateFailoverMove = {
  sessionID: string;
  kind?: 'account' | 'model' | undefined;
  providerID?: string | undefined;
  credentialID?: string | undefined;
  resetAt?: number | undefined;
  modelID?: string | undefined;
  toProviderID?: string | undefined;
  toModelID?: string | undefined;
  borrowed?: boolean | undefined;
};

export type RateGateHeartbeatAnswer = { ok: true; owner: boolean; leaseUntil: number | null };

export type RateGateWaitingStatus = {
  sessionId: string;
  retryAt: number;
  kind: string;
  position: number;
  priority: boolean;
  owner: boolean;
  requestKey?: string;
};

export type RateGateOwnerStatus = {
  sessionId: string;
  kind: string;
  acquiredAt: number;
  leaseUntil: number;
  holdUntil: number;
};

export type RateGateAccount = {
  key: string;
  label: string | null;
  providerIds: string[];
  used: number;
  limit: number;
  remaining: number;
  resetAt: number;
  limitedUntil: number | null;
  authoritative: boolean;
  waiting: RateGateWaitingStatus[];
  owner: RateGateOwnerStatus | null;
};

export type RateGateStatus = {
  enabled: boolean;
  requests: number;
  windowMinutes: number;
  gateways: string[];
  caps: { requests: number | null; windowMinutes: number | null };
  accounts: RateGateAccount[];
};

export type WaiterEntry = {
  key: string;
  sessionId: string;
  requestKey: string | null;
  kind: string;
  enqueuedAt: number;
  lastSeenAt: number;
  retryAt: number;
  sequence: number;
};

export type OwnerLease = {
  sessionId: string;
  kind: string;
  acquiredAt: number;
  holdStartedAt: number;
  lastHeartbeatAt: number;
  leaseUntil: number;
  cooldownUntil: number | null;
  activeMembers: Map<string, number>;
  requestKey?: string | null | undefined;
};

export type AccountState = {
  label: string | null;
  providerIds: Set<string>;
  grants: number[];
  authoritative: { remaining: number; resetAt: number } | null;
  limitedUntil: number | null;
  consecutive429: number;
  waiters: WaiterEntry[];
  owner: OwnerLease | null;
  fairnessKey: string | null;
  lastActivityAt: number;
};

export type ResolvedAccountState = { key: string; state: AccountState };

export type RateGateRuntimeDependencies = {
  instanceDir: string;
  fs: {
    mkdir(path: string, options: { recursive: true }): Promise<void>;
    writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>;
  };
  path: { join(...parts: string[]): string };
  readSettings: () => Promise<RateGateSettingsInput | null>;
  readPolicy: () => RateGatePolicyInput;
  resolveAccount: (providerID: string) => Promise<AccountResolution>;
  resolveCredentialAccount?: (credentialID: string, providerID: string) => Promise<AccountResolution | null>;
  invalidateAccount?: (providerID?: string) => void;
  resolveProviderBaseUrl: (providerID: string) => string | null;
  authorizeRequest: (req: Pick<Request, 'socket' | 'headers'>) => boolean;
  isPluginSupported: () => Promise<boolean>;
  broadcast?: (status: RateGateStatus) => void;
  log?: (details: RateGateLogDetails) => void;
  now?: () => number;
  ownerLeaseTtlMs?: number;
  maxOwnerHoldMs?: number;
  waiterPollMs?: number;
};

export type RateGateRuntime = {
  pluginDirectory: string;
  isEnabled: () => Promise<boolean>;
  materializePlugin: () => Promise<string>;
  acquire: (input: RateGateAcquireInput) => Promise<RateGateAcquireAnswer>;
  report: (input: RateGateReportInput) => Promise<void>;
  heartbeat: (input: RateGateHeartbeatInput) => Promise<RateGateHeartbeatAnswer>;
  release: (input: RateGateReleaseInput) => Promise<{ ok: true }>;
  noteFailoverMove: (move: RateGateFailoverMove) => void;
  invalidateAccount: (providerID?: string) => void;
  status: () => Promise<RateGateStatus>;
  registerRoutes: (app: Application, express: Pick<ExpressFactory, 'json'>) => void;
  registerStatusRoute: (app: Application, requireApiAuth: RequestHandler) => void;
};
