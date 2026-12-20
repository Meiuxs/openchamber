import fs from 'node:fs';
import path from 'node:path';

import { createCodeGraphDecisionStore } from './store.js';
import { hasCodeGraphDataDirectory, isCodeGraphIndexRoot, resolveCodeGraphProject } from './resolve.js';
import {
  codegraphIncompleteMarkerPath,
  codegraphIndexDirectory,
} from './index-location.js';
import { acquireCodeGraphRootLocks } from './locks.js';
import { stopCodeGraphDaemon } from './daemon.js';
import type { CodeGraphDecision, CodeGraphIndexHealth, CodeGraphPhase, CodeGraphResolution, CodeGraphStatus } from './contracts.js';
import type { CodeGraphRuntimeManager } from './runtime-manager.js';
import { CODEGRAPH_HEALTH_TTL_MS } from './version.js';

export type CodeGraphRunResult = { code: number | null; stderr: string };

export type CodeGraphRun = (
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<CodeGraphRunResult>;

export type CodeGraphService = {
  status(directory: string): Promise<CodeGraphStatus>;
  setDecision(directory: string, decision: CodeGraphDecision): Promise<void>;
  index(directory: string, targets: string[]): Promise<CodeGraphStatus>;
  reindex(directory: string, root: string): Promise<CodeGraphStatus>;
  cleanup(directory: string, root: string): Promise<CodeGraphStatus>;
};

export type CodeGraphServiceDeps = {
  storePath: string;
  runtime: CodeGraphRuntimeManager | null;
  run: CodeGraphRun;
  onChange?: (directory: string) => void;
  resolve?: typeof resolveCodeGraphProject;
  probeHealth?: (root: string) => Promise<CodeGraphIndexHealth | null>;
  now?: () => number;
  healthTtlMs?: number;
  stopDaemon?: (root: string) => Promise<string>;
  lockDirectory?: string;
};

const STDERR_TAIL_LIMIT = 500;
const CACHE_LIMIT = 256;

const canonical = (directory: string) => {
  try {
    return fs.realpathSync.native(directory);
  } catch {
    return path.resolve(directory);
  }
};

const errorTail = (stderr: string) => {
  const trimmed = stderr.trim();
  return trimmed.length > STDERR_TAIL_LIMIT ? `…${trimmed.slice(-STDERR_TAIL_LIMIT)}` : trimmed;
};

const messageOf = (error: Error) => error.message;

const childEnvironment = () => ({ ...process.env, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' });

const UNSUPPORTED_UNINIT = /unknown command|unknown argument|not a command|invalid command|unrecognized/i;

const allowedRootsOf = (resolution: CodeGraphResolution): string[] => {
  if (resolution.kind === 'indexed') return [resolution.root];
  if (resolution.kind === 'candidates') return resolution.candidates.map((candidate) => candidate.path);
  if (resolution.kind === 'empty') return [resolution.base];
  return [];
};

const pruneMap = <Key, Value>(map: Map<Key, Value>) => {
  while (map.size > CACHE_LIMIT) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
};

const removePath = async (target: string) => {
  await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
};

export const createCodeGraphService = ({
  storePath,
  runtime,
  run,
  onChange = () => {},
  resolve = resolveCodeGraphProject,
  probeHealth,
  now = Date.now,
  healthTtlMs = CODEGRAPH_HEALTH_TTL_MS,
  stopDaemon = (root) => stopCodeGraphDaemon(root),
  lockDirectory = path.join(path.dirname(storePath), 'codegraph-locks'),
}: CodeGraphServiceDeps): CodeGraphService => {
  const store = createCodeGraphDecisionStore(storePath);
  const phases = new Map<string, { phase: CodeGraphPhase; error: string | null }>();
  const inFlight = new Map<string, Promise<CodeGraphStatus>>();
  const healthCache = new Map<string, { at: number; value: CodeGraphIndexHealth | null }>();
  const healthProbes = new Map<string, Promise<CodeGraphIndexHealth | null>>();

  const startHealthProbe = (root: string): Promise<CodeGraphIndexHealth | null> => {
    const existing = healthProbes.get(root);
    if (existing) return existing;
    const previous = healthCache.get(root)?.value ?? null;
    const pending = (probeHealth ? probeHealth(root) : Promise.resolve(null))
      .catch(() => null)
      .then((value) => {
        const kept = value ?? previous;
        healthCache.set(root, { at: now(), value: kept });
        pruneMap(healthCache);
        return kept;
      })
      .finally(() => {
        healthProbes.delete(root);
      });
    healthProbes.set(root, pending);
    return pending;
  };

  const statusOf = async (directory: string): Promise<CodeGraphStatus> => {
    const resolution = await resolve(directory);
    const runtimeInfo = runtime ? await runtime.refresh() : null;
    const current = phases.get(directory);
    if (current?.phase === 'failed' && /CLI was not found/i.test(current.error ?? '') && runtimeInfo?.found) {
      phases.delete(directory);
    }
    const active = phases.get(directory);
    const phase = active?.phase ?? (resolution.kind === 'indexed' ? 'ready' : 'idle');

    let health: CodeGraphIndexHealth | null = null;
    let healthProbing = false;
    if (resolution.kind === 'indexed') {
      const root = canonical(resolution.root);
      const cached = healthCache.get(root);
      if (cached && now() - cached.at < healthTtlMs) {
        health = cached.value;
      } else {
        healthProbing = true;
        void startHealthProbe(root).then(() => onChange(directory));
      }
    }

    return {
      directory,
      resolution,
      phase,
      decision: store.read(directory),
      error: active?.error ?? null,
      runtime: runtimeInfo,
      health,
      healthProbing,
    };
  };

  const forCaller = (status: CodeGraphStatus, requested: string): CodeGraphStatus => (
    status.directory === requested ? status : { ...status, directory: requested }
  );

  const setPhase = (directory: string, phase: CodeGraphPhase, error: string | null = null) => {
    phases.set(directory, { phase, error });
    onChange(directory);
  };

  const assertAllowedRoot = async (directory: string, root: string): Promise<string> => {
    const resolution = await resolve(directory);
    const allowed = allowedRootsOf(resolution).map(canonical);
    const target = canonical(root);
    if (!allowed.includes(target)) throw new Error('this root is not part of the project');
    return target;
  };

  const runtimeProblem = async (): Promise<string | null> => {
    const activeRuntime = runtime;
    const runtimeInfo = activeRuntime ? await activeRuntime.refresh() : null;
    if (!runtimeInfo?.found || !activeRuntime?.runtime()) return 'CodeGraph CLI was not found on this machine.';
    if (!runtimeInfo.node.supported) return 'CodeGraph needs Node.js 20–24. Install a supported Node.js or the managed CodeGraph copy.';
    return null;
  };

  const runSafe = async (args: string[], target: string): Promise<CodeGraphRunResult> => {
    try {
      return await run(args, { cwd: target, env: childEnvironment() });
    } catch (error) {
      return { code: null, stderr: error instanceof Error ? messageOf(error) : String(error) };
    }
  };

  const restoreBackup = async (indexDirectory: string, backup: string | null): Promise<string> => {
    await removePath(indexDirectory).catch(() => undefined);
    if (!backup) return '';
    try {
      await fs.promises.rename(backup, indexDirectory);
      return '';
    } catch (error) {
      return ` The previous index could not be restored from ${backup}: ${error instanceof Error ? messageOf(error) : String(error)}`;
    }
  };

  const buildFreshTarget = async (target: string): Promise<string | null> => {
    try {
      await stopDaemon(target);
    } catch (error) {
      return `Could not stop the CodeGraph daemon for this project: ${error instanceof Error ? messageOf(error) : String(error)}`;
    }
    const indexDirectory = codegraphIndexDirectory(target);
    const markerPath = codegraphIncompleteMarkerPath(target);
    let backup: string | null = null;
    try {
      if (fs.existsSync(indexDirectory)) {
        backup = path.join(target, `.codegraph-openchamber-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        await fs.promises.rename(indexDirectory, backup);
      }
      await fs.promises.mkdir(indexDirectory, { recursive: true });
      await fs.promises.writeFile(markerPath, `started ${new Date().toISOString()}\n`, 'utf8');
    } catch (error) {
      if (backup) {
        await fs.promises.rename(backup, indexDirectory).catch(() => undefined);
      }
      return `Could not prepare the CodeGraph index: ${error instanceof Error ? messageOf(error) : String(error)}`;
    }

    const result = await runSafe(['init', target, '--yes'], target);
    if (result.code !== 0) {
      const restoreFailure = await restoreBackup(indexDirectory, backup);
      const tail = errorTail(result.stderr);
      return `${tail || `codegraph init exited with code ${result.code ?? 'unknown'}`}${restoreFailure}`;
    }

    try {
      await fs.promises.rm(markerPath, { force: true });
    } catch {
      return 'The CodeGraph index finished but its completion marker could not be cleared.';
    }
    if (backup) await removePath(backup).catch(() => undefined);
    healthCache.delete(canonical(target));
    return null;
  };

  const refreshTarget = async (target: string): Promise<string | null> => {
    if (!(await isCodeGraphIndexRoot(target))) return buildFreshTarget(target);
    const synced = await runSafe(['sync', target, '--quiet'], target);
    if (synced.code === 0) {
      healthCache.delete(canonical(target));
      return null;
    }
    if (synced.code === null) {
      const tail = errorTail(synced.stderr);
      return tail || 'codegraph sync timed out';
    }
    return buildFreshTarget(target);
  };

  const recordIndexed = (directory: string) => {
    if (store.read(directory) !== 'skipped') store.write(directory, 'indexed');
  };

  const runIndex = async (directory: string, targets: string[]): Promise<CodeGraphStatus> => {
    const uniqueTargets = [...new Map(targets.map((target) => {
      const resolved = canonical(target);
      return [resolved, resolved] as const;
    })).values()];
    if (uniqueTargets.length === 0) throw new Error('at least one index target is required');
    for (const target of uniqueTargets) {
      await assertAllowedRoot(directory, target);
    }
    const locks = acquireCodeGraphRootLocks(uniqueTargets, lockDirectory);
    try {
      const problem = await runtimeProblem();
      if (problem) {
        setPhase(directory, 'failed', problem);
        return statusOf(directory);
      }
      setPhase(directory, 'indexing');
      for (const target of uniqueTargets) {
        const failure = await buildFreshTarget(target);
        if (failure) {
          setPhase(directory, 'failed', failure);
          return statusOf(directory);
        }
      }
      recordIndexed(directory);
      setPhase(directory, 'ready');
      return statusOf(directory);
    } finally {
      locks.release();
    }
  };

  const reindex = async (directory: string, root: string): Promise<CodeGraphStatus> => {
    const target = await assertAllowedRoot(directory, root);
    const locks = acquireCodeGraphRootLocks([target], lockDirectory);
    try {
      const problem = await runtimeProblem();
      if (problem) {
        setPhase(directory, 'failed', problem);
        return statusOf(directory);
      }
      setPhase(directory, 'indexing');
      const failure = await refreshTarget(target);
      if (failure) {
        setPhase(directory, 'failed', failure);
        return statusOf(directory);
      }
      recordIndexed(directory);
      setPhase(directory, 'ready');
      return statusOf(directory);
    } finally {
      locks.release();
    }
  };

  const cleanupRoot = async (directory: string, root: string): Promise<CodeGraphStatus> => {
    const target = await assertAllowedRoot(directory, root);
    const locks = acquireCodeGraphRootLocks([target], lockDirectory);
    try {
      const indexDirectory = codegraphIndexDirectory(target);
      const present = (await isCodeGraphIndexRoot(target)) || (await hasCodeGraphDataDirectory(target));
      if (!present) throw new Error('this root has no CodeGraph index');

      await stopDaemon(target).catch(() => undefined);

      const runtimeInfo = runtime ? await runtime.refresh() : null;
      if (runtimeInfo?.found && runtimeInfo.node.supported && runtime?.runtime()) {
        const result = await runSafe(['uninit', target, '--force'], target);
        if (result.code !== 0) {
          if (!UNSUPPORTED_UNINIT.test(result.stderr)) {
            const tail = errorTail(result.stderr);
            setPhase(directory, 'failed', tail || `codegraph uninit exited with code ${result.code ?? 'unknown'}`);
            return statusOf(directory);
          }
          await removePath(indexDirectory);
        }
      } else {
        await removePath(indexDirectory);
      }

      healthCache.delete(canonical(target));
      const resolution = await resolve(directory);
      if (resolution.kind !== 'indexed') {
        if (resolution.kind === 'empty' && resolution.eligible) store.write(directory, 'dismissed');
        else store.clear(directory);
      }
      setPhase(directory, 'idle');
      return statusOf(directory);
    } finally {
      locks.release();
    }
  };

  const flight = (
    directory: string,
    operation: (resolved: string) => Promise<CodeGraphStatus>,
  ): Promise<CodeGraphStatus> => {
    const resolved = canonical(directory);
    const pending = inFlight.get(resolved);
    if (pending) return pending.then((status) => forCaller(status, directory));
    const started = operation(resolved).finally(() => {
      inFlight.delete(resolved);
    });
    inFlight.set(resolved, started);
    return started.then((status) => forCaller(status, directory));
  };

  return {
    status: async (directory) => {
      const status = await statusOf(canonical(directory));
      return forCaller(status, directory);
    },
    setDecision: async (directory, decision) => {
      const resolved = canonical(directory);
      store.write(resolved, decision);
      onChange(resolved);
    },
    index: (directory, targets) => flight(directory, (resolved) => runIndex(resolved, targets)),
    reindex: (directory, root) => flight(directory, (resolved) => reindex(resolved, root)),
    cleanup: async (directory, root) => {
      const resolved = canonical(directory);
      if (inFlight.has(resolved)) throw new Error('a CodeGraph index operation is already running for this project');
      return flight(directory, (target) => cleanupRoot(target, root));
    },
  };
};
