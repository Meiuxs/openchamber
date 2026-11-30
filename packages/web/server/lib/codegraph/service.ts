import fs from 'node:fs';
import path from 'node:path';

import { createCodeGraphDecisionStore } from './store.js';
import { resolveCodeGraphProject } from './resolve.js';
import type { CodeGraphDecision, CodeGraphPhase, CodeGraphStatus } from './contracts.js';
import type { CodeGraphRuntime } from './provider.js';

export type CodeGraphRunResult = { code: number | null; stderr: string };

export type CodeGraphRun = (
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<CodeGraphRunResult>;

export type CodeGraphService = {
  status(directory: string): Promise<CodeGraphStatus>;
  setDecision(directory: string, decision: CodeGraphDecision): Promise<void>;
  index(directory: string, targets: string[]): Promise<CodeGraphStatus>;
};

export type CodeGraphServiceDeps = {
  storePath: string;
  runtime: CodeGraphRuntime | null;
  run: CodeGraphRun;
  onChange?: (directory: string) => void;
  resolve?: typeof resolveCodeGraphProject;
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

export const createCodeGraphService = ({
  storePath,
  runtime,
  run,
  onChange = () => {},
  resolve = resolveCodeGraphProject,
}: CodeGraphServiceDeps): CodeGraphService => {
  const store = createCodeGraphDecisionStore(storePath);
  const phases = new Map<string, { phase: CodeGraphPhase; error: string | null }>();
  const inFlight = new Map<string, Promise<CodeGraphStatus>>();

  const statusOf = async (directory: string): Promise<CodeGraphStatus> => {
    const resolution = await resolve(directory);
    const current = phases.get(directory);
    const phase = current?.phase ?? (resolution.kind === 'indexed' ? 'ready' : 'idle');
    return {
      directory,
      resolution,
      phase,
      decision: store.read(directory),
      error: current?.error ?? null,
    };
  };

  const setPhase = (directory: string, phase: CodeGraphPhase, error: string | null = null) => {
    phases.set(directory, { phase, error });
    onChange(directory);
  };

  const runIndex = async (directory: string, targets: string[]): Promise<CodeGraphStatus> => {
    if (!runtime) {
      setPhase(directory, 'failed', 'CodeGraph CLI was not found on this machine.');
      return statusOf(directory);
    }
    setPhase(directory, 'indexing');
    for (const target of targets) {
      const result = await run(['init', target, '--yes'], {
        cwd: target,
        env: { ...process.env, DO_NOT_TRACK: '1' },
      });
      if (result.code !== 0) {
        const tail = errorTail(result.stderr);
        setPhase(directory, 'failed', tail || `codegraph init exited with code ${result.code ?? 'unknown'}`);
        return statusOf(directory);
      }
    }
    store.write(directory, 'indexed');
    setPhase(directory, 'ready');
    return statusOf(directory);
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
  };
};
