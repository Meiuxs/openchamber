import { create } from 'zustand';
import { z } from 'zod';

import type { SharedDbDefinition, SharedDbInput, SharedDbProblem } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';

type MutationResult = { ok: true } | { ok: false; error: string };

interface DbSharedState {
  definitionsBySlug: Record<string, SharedDbDefinition>;
  problems: SharedDbProblem[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  ensureLoaded: () => Promise<boolean>;
  reload: () => Promise<boolean>;
  createShared: (input: SharedDbInput) => Promise<MutationResult>;
  updateShared: (alias: string, input: SharedDbInput) => Promise<MutationResult>;
  removeShared: (alias: string) => Promise<MutationResult>;
  resetForRuntimeSwitch: () => void;
}

const sslModes = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
const definitionSchema = z.object({
  alias: z.string(),
  engine: z.enum(['mysql', 'postgresql']),
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  password: z.string(),
  sslMode: z.enum(sslModes),
  version: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  readonlyConfigPath: z.string(),
  readwriteConfigPath: z.string(),
  projectIds: z.array(z.string()).optional(),
});
const problemSchema = z.object({
  alias: z.string(),
  kind: z.enum(['json', 'toml-missing', 'toml-invalid', 'toml-unsafe']),
  mode: z.enum(['readonly', 'readwrite']).optional(),
  error: z.string(),
});
const sharedPayloadSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  definitions: z.array(definitionSchema).optional(),
  problems: z.array(problemSchema).optional(),
});
const mutationPayloadSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
});

const failureOf = (response: Response, payload: { error?: string } | null): MutationResult => ({
  ok: false,
  error: payload?.error ?? `HTTP ${response.status}`,
});

export const useDbSharedStore = create<DbSharedState>()((set, get) => {
  let generation = 0;
  let inFlight: Promise<boolean> | null = null;

  const refreshFailure = (): string => get().error ?? 'The shared library could not be refreshed';

  const performReload = async (): Promise<boolean> => {
    const request = ++generation;
    set({ loading: true, error: null });
    try {
      const response = await runtimeFetch('/api/db/shared');
      const payload = sharedPayloadSchema.safeParse(await response.json().catch(() => null));
      const definitions = payload.success ? payload.data.definitions ?? null : null;
      if (!response.ok || !payload.success || payload.data.ok !== true || definitions === null) {
        throw new Error(payload.success && payload.data.error ? payload.data.error : `HTTP ${response.status}`);
      }
      if (request !== generation) return false;
      set({
        definitionsBySlug: Object.fromEntries(definitions.map((definition): [string, SharedDbDefinition] => [definition.alias, definition])),
        problems: payload.data.problems ?? [],
        loaded: true,
        loading: false,
        error: null,
      });
      return true;
    } catch (error) {
      if (request !== generation) return false;
      set({
        loading: false,
        loaded: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  const reload = (): Promise<boolean> => {
    const promise = performReload();
    inFlight = promise;
    void promise.finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    return promise;
  };

  const afterMutation = async (): Promise<MutationResult> => {
    const reloaded = await reload();
    return reloaded ? { ok: true } : { ok: false, error: refreshFailure() };
  };

  return {
    definitionsBySlug: {},
    problems: [],
    loaded: false,
    loading: false,
    error: null,

    ensureLoaded: async () => {
      if (get().loaded) return true;
      if (inFlight) return await inFlight;
      return await reload();
    },

    reload,

    createShared: async (input) => {
      try {
        const response = await runtimeFetch('/api/db/shared', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        const payload = mutationPayloadSchema.safeParse(await response.json().catch(() => null));
        if (!response.ok || !payload.success || payload.data.ok !== true) {
          return failureOf(response, payload.success ? payload.data : null);
        }
        return await afterMutation();
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    updateShared: async (alias, input) => {
      try {
        const response = await runtimeFetch(`/api/db/shared/${encodeURIComponent(alias)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        const payload = mutationPayloadSchema.safeParse(await response.json().catch(() => null));
        if (!response.ok || !payload.success || payload.data.ok !== true) {
          return failureOf(response, payload.success ? payload.data : null);
        }
        return await afterMutation();
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    removeShared: async (alias) => {
      try {
        const response = await runtimeFetch(`/api/db/shared/${encodeURIComponent(alias)}`, { method: 'DELETE' });
        const payload = mutationPayloadSchema.safeParse(await response.json().catch(() => null));
        if (!response.ok || !payload.success || payload.data.ok !== true) {
          return failureOf(response, payload.success ? payload.data : null);
        }
        return await afterMutation();
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    resetForRuntimeSwitch: () => {
      generation += 1;
      inFlight = null;
      set({
        definitionsBySlug: {},
        problems: [],
        loaded: false,
        loading: false,
        error: null,
      });
    },
  };
});
