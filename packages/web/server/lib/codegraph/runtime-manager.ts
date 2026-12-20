import type { CodeGraphRuntimeInfo, NodeRuntime } from './contracts.js';
import type { CodeGraphRuntime } from './provider.js';
import { CODEGRAPH_MIN_VERSION, CODEGRAPH_RECOMMENDED_VERSION, isOutdatedCodeGraph } from './version.js';

export type CodeGraphRuntimeManager = {
  current(): CodeGraphRuntimeInfo;
  runtime(): CodeGraphRuntime | null;
  refresh(): Promise<CodeGraphRuntimeInfo>;
  invalidate(): void;
  subscribe(listener: (info: CodeGraphRuntimeInfo) => void): () => void;
};

export type CodeGraphRuntimeManagerDeps = {
  resolve: () => CodeGraphRuntime | null;
  resolveNode: (runtime: CodeGraphRuntime | null) => NodeRuntime;
  probeVersion: (runtime: CodeGraphRuntime) => Promise<string | null>;
  registry: () => CodeGraphRuntimeInfo['registry'];
  userMcpConflict?: () => Promise<boolean>;
  recommendedVersion?: () => string;
  now?: () => number;
  ttlMs?: number;
};

const DEFAULT_TTL_MS = 30_000;

const idleNode = (): NodeRuntime => ({ binary: '', version: null, source: 'host', supported: false });

const idleInfo = (registry: CodeGraphRuntimeInfo['registry'], recommendedVersion: string): CodeGraphRuntimeInfo => ({
  found: false,
  source: null,
  version: null,
  minVersion: CODEGRAPH_MIN_VERSION,
  recommendedVersion,
  outdated: false,
  node: idleNode(),
  registry,
});

const signatureOf = (info: CodeGraphRuntimeInfo) => [
  info.found ? '1' : '0',
  info.source ?? '',
  info.version ?? '',
  info.node.supported ? '1' : '0',
  info.userMcpConflict ? '1' : '0',
].join('|');

export const createCodeGraphRuntimeManager = ({
  resolve,
  resolveNode,
  probeVersion,
  registry,
  userMcpConflict,
  recommendedVersion,
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
}: CodeGraphRuntimeManagerDeps): CodeGraphRuntimeManager => {
  const recommended = () => recommendedVersion?.() ?? CODEGRAPH_RECOMMENDED_VERSION;
  let info = idleInfo(registry(), recommended());
  let runtime: CodeGraphRuntime | null = null;
  let probedAt: number | null = null;
  let pending: Promise<CodeGraphRuntimeInfo> | null = null;
  const listeners = new Set<(info: CodeGraphRuntimeInfo) => void>();

  const notify = (next: CodeGraphRuntimeInfo) => {
    for (const listener of listeners) listener(next);
  };

  const probe = async (): Promise<CodeGraphRuntimeInfo> => {
    const base = resolve();
    const node = resolveNode(base);
    const effective = base ? { ...base, nodeBinary: node.binary } : null;
    runtime = effective;
    let version: string | null = null;
    if (effective) {
      try {
        version = await probeVersion(effective);
      } catch {
        version = null;
      }
    }
    const conflict = userMcpConflict
      ? await userMcpConflict().catch(() => false)
      : false;
    probedAt = now();
    const next: CodeGraphRuntimeInfo = {
      found: base !== null,
      source: base?.source ?? null,
      version,
      minVersion: CODEGRAPH_MIN_VERSION,
      recommendedVersion: recommended(),
      outdated: isOutdatedCodeGraph(version),
      node,
      registry: registry(),
    };
    if (conflict) next.userMcpConflict = true;
    return next;
  };

  const refresh = async (): Promise<CodeGraphRuntimeInfo> => {
    if (pending) return pending;
    if (probedAt !== null && now() - probedAt < ttlMs) return info;
    pending = probe()
      .then((next) => {
        const changed = signatureOf(next) !== signatureOf(info);
        info = next;
        if (changed) notify(next);
        return next;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };

  return {
    current: () => info,
    runtime: () => runtime,
    refresh,
    invalidate: () => {
      probedAt = null;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
