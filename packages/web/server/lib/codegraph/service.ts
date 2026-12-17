import fs from 'node:fs';
import path from 'node:path';

import { createCodeGraphDecisionStore } from './store.js';
import { isCodeGraphIndexRoot, resolveCodeGraphProject } from './resolve.js';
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
};

const STDERR_TAIL_LIMIT = 500;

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

const childEnvironment = () => ({ ...process.env, DO_NOT_TRACK: '1', CODEGRAPH_TELEMETRY: '0' });

const UNSUPPORTED_UNINIT = /unknown command|unknown argument|not a command|invalid command|unrecognized/i;

const allowedRootsOf = (resolution: CodeGraphResolution): string[] => {
  if (resolution.kind === 'indexed') return [resolution.root];
  if (resolution.kind === 'candidates') return resolution.candidates.map((candidate) => candidate.path);
  return [];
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

  const runIndex = async (directory: string, targets: string[]): Promise<CodeGraphStatus> => {
    const activeRuntime = runtime;
    const runtimeInfo = activeRuntime ? await activeRuntime.refresh() : null;
    if (!runtimeInfo?.found || !activeRuntime?.runtime()) {
      setPhase(directory, 'failed', 'CodeGraph CLI was not found on this machine.');
      return statusOf(directory);
    }
    if (!runtimeInfo.node.supported) {
      setPhase(directory, 'failed', 'CodeGraph needs Node.js 20–24. Install a supported Node.js or the managed CodeGraph copy.');
      return statusOf(directory);
    }
    setPhase(directory, 'indexing');
    for (const target of targets) {
      const alreadyIndexed = await isCodeGraphIndexRoot(target);
      const command = alreadyIndexed ? ['index', target] : ['init', target, '--yes'];
      const result = await run(command, {
        cwd: target,
        env: childEnvironment(),
      });
      if (result.code !== 0) {
        const tail = errorTail(result.stderr);
        setPhase(directory, 'failed', tail || `codegraph ${alreadyIndexed ? 'index' : 'init'} exited with code ${result.code ?? 'unknown'}`);
        return statusOf(directory);
      }
      healthCache.delete(canonical(target));
    }
    store.write(directory, 'indexed');
    setPhase(directory, 'ready');
    return statusOf(directory);
  };

  const reindex = async (directory: string, root: string): Promise<CodeGraphStatus> => {
    const resolvedDirectory = canonical(directory);
    const target = await assertAllowedRoot(resolvedDirectory, root);
    const activeRuntime = runtime;
    const runtimeInfo = activeRuntime ? await activeRuntime.refresh() : null;
    if (!runtimeInfo?.found || !activeRuntime?.runtime()) {
      setPhase(resolvedDirectory, 'failed', 'CodeGraph CLI was not found on this machine.');
      return statusOf(resolvedDirectory);
    }
    if (!runtimeInfo.node.supported) {
      setPhase(resolvedDirectory, 'failed', 'CodeGraph needs Node.js 20–24. Install a supported Node.js or the managed CodeGraph copy.');
      return statusOf(resolvedDirectory);
    }
    const alreadyIndexed = await isCodeGraphIndexRoot(target);
    setPhase(resolvedDirectory, 'indexing');
    const result = await run(alreadyIndexed ? ['index', target] : ['init', target, '--yes'], {
      cwd: target,
      env: childEnvironment(),
    });
    if (result.code !== 0) {
      const tail = errorTail(result.stderr);
      setPhase(resolvedDirectory, 'failed', tail || `codegraph reindex exited with code ${result.code ?? 'unknown'}`);
      return statusOf(resolvedDirectory);
    }
    healthCache.delete(target);
    store.write(resolvedDirectory, 'indexed');
    setPhase(resolvedDirectory, 'ready');
    return statusOf(resolvedDirectory);
  };

  const cleanupRoot = async (directory: string, root: string): Promise<CodeGraphStatus> => {
    const resolvedDirectory = canonical(directory);
    const target = await assertAllowedRoot(resolvedDirectory, root);
    const indexDirectory = path.join(target, '.codegraph');
    const present = await isCodeGraphIndexRoot(target);
    if (!present) throw new Error('this root has no CodeGraph index');

    const runtimeInfo = runtime ? await runtime.refresh() : null;
    if (runtimeInfo?.found && runtimeInfo.node.supported && runtime?.runtime()) {
      const result = await run(['uninit', target, '--force'], { cwd: target, env: childEnvironment() });
      if (result.code !== 0) {
        if (!UNSUPPORTED_UNINIT.test(result.stderr)) {
          const tail = errorTail(result.stderr);
          setPhase(resolvedDirectory, 'failed', tail || `codegraph uninit exited with code ${result.code ?? 'unknown'}`);
          return statusOf(resolvedDirectory);
        }
        await fs.promises.rm(indexDirectory, { recursive: true, force: true });
      }
    } else {
      await fs.promises.rm(indexDirectory, { recursive: true, force: true });
    }

    healthCache.delete(target);
    const resolution = await resolve(resolvedDirectory);
    if (resolution.kind !== 'indexed') {
      if (resolution.kind === 'empty' && resolution.eligible) store.write(resolvedDirectory, 'dismissed');
      else store.clear(resolvedDirectory);
    }
    setPhase(resolvedDirectory, 'idle');
    return statusOf(resolvedDirectory);
  };

  return {
    status: (directory) => statusOf(canonical(directory)),
    setDecision: async (directory, decision) => {
      const resolved = canonical(directory);
      store.write(resolved, decision);
      onChange(resolved);
    },
    index: async (directory, targets) => {
      const resolved = canonical(directory);
      const pending = inFlight.get(resolved);
      if (pending) return pending;
      const started = runIndex(resolved, targets).finally(() => {
        inFlight.delete(resolved);
      });
      inFlight.set(resolved, started);
      return started;
    },
    reindex: async (directory, root) => {
      const resolved = canonical(directory);
      const pending = inFlight.get(resolved);
      if (pending) return pending;
      const started = reindex(resolved, root).finally(() => {
        inFlight.delete(resolved);
      });
      inFlight.set(resolved, started);
      return started;
    },
    cleanup: async (directory, root) => {
      const resolved = canonical(directory);
      const pending = inFlight.get(resolved);
      if (pending) throw new Error('a CodeGraph index operation is already running for this project');
      const started = cleanupRoot(resolved, root).finally(() => {
        inFlight.delete(resolved);
      });
      inFlight.set(resolved, started);
      return started;
    },
  };
};
