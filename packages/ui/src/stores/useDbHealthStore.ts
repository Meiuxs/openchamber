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

export interface DbHealthProbeInput {
  directory: string;
  /** MCP entry name, used as the cache key. */
  name: string;
  /** Binding name without the `dbhub-` prefix, what the server resolves. */
  alias: string;
  dbhubVersion?: string;
  force?: boolean;
}

export interface DbHealthProbeDeps {
  probeBinding: (input: DbHealthProbeInput) => Promise<DbHealthEntry>;
  probeShared: (definition: SharedDbDefinition) => Promise<DbHealthEntry>;
}

export interface DbHealthStoreOptions {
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
  const inFlight = new Map<string, Promise<DbHealthEntry>>();

  return create<DbHealthState>()((set, get) => {
    const runProbe = async (
      key: string,
      source: DbHealthSource,
      task: () => Promise<DbHealthEntry>,
    ): Promise<DbHealthEntry> => {
      const pending = inFlight.get(key);
      if (pending) return await pending;

      set((state) => ({ probing: { ...state.probing, [key]: true } }));
      const promise = (async (): Promise<DbHealthEntry> => {
        try {
          return await task();
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            at: now(),
            source,
          };
        }
      })().finally(() => {
        inFlight.delete(key);
        set((state) => ({ probing: { ...state.probing, [key]: false } }));
      });
      inFlight.set(key, promise);

      const entry = await promise;
      set((state) => ({ byKey: { ...state.byKey, [key]: entry } }));
      return entry;
    };

    return {
      byKey: {},
      probing: {},

      getHealth: (directory, name) => get().byKey[healthKeyOf(directory, name)],

      probe: async (input) => {
        const key = healthKeyOf(input.directory, input.name);
        const cached = get().byKey[key];
        if (!input.force && isHealthFresh(cached, now(), ttlMs)) return cached ?? null;
        return await runProbe(key, 'probe', () => deps.probeBinding(input));
      },

      probeShared: async (definition, probeOptions) => {
        const key = sharedHealthKeyOf(definition.alias);
        const cached = get().byKey[key];
        if (!probeOptions?.force && isHealthFresh(cached, now(), ttlMs)) return cached ?? null;
        return await runProbe(key, 'probe', () => deps.probeShared(definition));
      },

      recordQuery: ({ directory, name, ok, error, kind }) => {
        const key = healthKeyOf(directory, name);
        set((state) => ({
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
        }));
      },

      recordEntry: (directory, name, entry) => {
        const key = healthKeyOf(directory, name);
        set((state) => ({ byKey: { ...state.byKey, [key]: entry } }));
      },

      forget: (directory, name) => {
        const key = healthKeyOf(directory, name);
        set((state) => {
          if (!(key in state.byKey)) return state;
          const byKey = { ...state.byKey };
          delete byKey[key];
          return { byKey };
        });
      },
    };
  });
};

export const useDbHealthStore = createDbHealthStore();
