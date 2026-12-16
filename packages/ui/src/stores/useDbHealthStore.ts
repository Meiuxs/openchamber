import { create } from 'zustand';

import {
  DB_HEALTH_TTL_MS,
  healthKeyOf,
  isHealthFresh,
  probeBindingHealth,
  probeSharedHealth,
  sharedHealthKeyOf,
  type DbHealthEntry,
  type DbHealthKind,
  type DbHealthSource,
} from '@/lib/db-bindings/health';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';

interface DbHealthProbeInput {
  directory: string;
  /** MCP entry name, used as the cache key. */
  name: string;
  /** Binding name without the `dbhub-` prefix, what the server resolves. */
  alias: string;
  dbhubVersion?: string;
  force?: boolean;
}

interface DbHealthProbeDeps {
  probeBinding: (input: DbHealthProbeInput) => Promise<DbHealthEntry>;
  probeShared: (definition: SharedDbDefinition) => Promise<DbHealthEntry>;
}

interface DbHealthStoreOptions {
  now?: () => number;
  ttlMs?: number;
}

interface DbHealthState {
  byKey: Record<string, DbHealthEntry>;
  probing: Record<string, boolean>;
  getHealth: (directory: string | null, name: string) => DbHealthEntry | undefined;
  probe: (input: DbHealthProbeInput) => Promise<DbHealthEntry | null>;
  probeShared: (
    definition: SharedDbDefinition,
    options?: { force?: boolean },
  ) => Promise<DbHealthEntry | null>;
  /** A real query's transport-level outcome, no probe process involved. */
  recordQuery: (input: {
    directory: string;
    name: string;
    ok: boolean;
    error?: string;
    kind?: DbHealthKind;
  }) => void;
  recordEntry: (directory: string | null, name: string, entry: DbHealthEntry) => void;
  forget: (directory: string | null, name: string) => void;
  forgetShared: (alias: string) => void;
  resetForRuntimeSwitch: () => void;
}

const defaultDeps: DbHealthProbeDeps = {
  probeBinding: (input) => probeBindingHealth(runtimeFetch, input),
  probeShared: (definition) => probeSharedHealth(runtimeFetch, definition),
};

/**
 * Health results are per session and in memory only: a probe spawns dbhub and
 * opens a database connection, so nothing here polls in the background. Probes
 * run on demand (page open, refresh, an explicit test) and stay cached for
 * {@link DB_HEALTH_TTL_MS}; concurrent callers share one in-flight probe.
 */
export const createDbHealthStore = (
  deps: DbHealthProbeDeps = defaultDeps,
  options: DbHealthStoreOptions = {},
) => {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DB_HEALTH_TTL_MS;
  const inFlight = new Map<string, { generation: number; promise: Promise<DbHealthEntry> }>();
  const generations = new Map<string, number>();
  let epoch = 0;

  return create<DbHealthState>()((set, get) => {
    const bumpGeneration = (key: string): number => {
      const next = (generations.get(key) ?? 0) + 1;
      generations.set(key, next);
      return next;
    };

    const runProbe = async (
      key: string,
      source: DbHealthSource,
      task: () => Promise<DbHealthEntry>,
      force = false,
    ): Promise<DbHealthEntry> => {
      const pending = inFlight.get(key);
      if (pending && !force) return await pending.promise;

      const generation = bumpGeneration(key);
      const startedEpoch = epoch;
      set((state) => ({ probing: { ...state.probing, [key]: true } }));

      const promise: Promise<DbHealthEntry> = (async (): Promise<DbHealthEntry> => {
        let entry: DbHealthEntry;
        try {
          entry = await task();
        } catch (error) {
          entry = {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            at: now(),
            source,
          };
        }
        if (generations.get(key) === generation && startedEpoch === epoch) {
          set((state) => ({ byKey: { ...state.byKey, [key]: entry } }));
        }
        return entry;
      })().finally(() => {
        if (generations.get(key) !== generation) return;
        if (inFlight.get(key)?.generation === generation) inFlight.delete(key);
        set((state) => ({ probing: { ...state.probing, [key]: false } }));
      });
      inFlight.set(key, { generation, promise });
      return await promise;
    };

    return {
      byKey: {},
      probing: {},

      getHealth: (directory, name) => get().byKey[healthKeyOf(directory, name)],

      probe: async (input) => {
        const key = healthKeyOf(input.directory, input.name);
        const cached = get().byKey[key];
        if (!input.force && isHealthFresh(cached, now(), ttlMs)) return cached ?? null;
        return await runProbe(key, 'probe', () => deps.probeBinding(input), input.force === true);
      },

      probeShared: async (definition, probeOptions) => {
        const key = sharedHealthKeyOf(definition.alias);
        const cached = get().byKey[key];
        if (!probeOptions?.force && isHealthFresh(cached, now(), ttlMs)) return cached ?? null;
        return await runProbe(key, 'probe', () => deps.probeShared(definition), probeOptions?.force === true);
      },

      recordQuery: ({ directory, name, ok, error, kind }) => {
        const key = healthKeyOf(directory, name);
        bumpGeneration(key);
        inFlight.delete(key);
        set((state) => {
          const probing = { ...state.probing };
          delete probing[key];
          return {
            byKey: {
              ...state.byKey,
              [key]: {
                ok,
                at: now(),
                source: 'execute',
                ...(error ? { error } : {}),
                ...(kind ? { kind } : {}),
              },
            },
            probing,
          };
        });
      },

      recordEntry: (directory, name, entry) => {
        const key = healthKeyOf(directory, name);
        set((state) => ({ byKey: { ...state.byKey, [key]: entry } }));
      },

      forget: (directory, name) => {
        const key = healthKeyOf(directory, name);
        bumpGeneration(key);
        inFlight.delete(key);
        set((state) => {
          const byKey = { ...state.byKey };
          delete byKey[key];
          const probing = { ...state.probing };
          delete probing[key];
          return { byKey, probing };
        });
      },

      forgetShared: (alias) => {
        const key = sharedHealthKeyOf(alias);
        bumpGeneration(key);
        inFlight.delete(key);
        set((state) => {
          const byKey = { ...state.byKey };
          delete byKey[key];
          const probing = { ...state.probing };
          delete probing[key];
          return { byKey, probing };
        });
      },

      resetForRuntimeSwitch: () => {
        epoch += 1;
        inFlight.clear();
        generations.clear();
        set({ byKey: {}, probing: {} });
      },
    };
  });
};

export const useDbHealthStore = createDbHealthStore();
