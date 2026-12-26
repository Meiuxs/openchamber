import { create } from 'zustand';

import {
  deleteSharedRequest,
  requestSharedList,
  saveSharedRequest,
} from '@/lib/db-bindings/api';
import type { DbSharedView, SharedDbInput } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';

type MutationResult = { ok: true } | { ok: false; error: string };

interface DbSharedState {
  definitionsBySlug: Record<string, DbSharedView>;
  problems: string[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  ensureLoaded: () => Promise<boolean>;
  reload: () => Promise<boolean>;
  createShared: (input: SharedDbInput) => Promise<MutationResult>;
  updateShared: (slug: string, input: SharedDbInput) => Promise<MutationResult>;
  removeShared: (slug: string) => Promise<MutationResult>;
  resetForRuntimeSwitch: () => void;
}

export const useDbSharedStore = create<DbSharedState>()((set, get) => {
  let generation = 0;
  let inFlight: Promise<boolean> | null = null;

  const refreshFailure = (): string => get().error ?? 'The shared library could not be refreshed';

  const performReload = async (): Promise<boolean> => {
    const request = ++generation;
    set({ loading: true, error: null });
    try {
      const list = await requestSharedList(runtimeFetch);
      if (request !== generation) return false;
      set({
        definitionsBySlug: Object.fromEntries(list.definitions.map((definition): [string, DbSharedView] => [
          definition.slug,
          definition,
        ])),
        problems: list.problems,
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
      const result = await saveSharedRequest(runtimeFetch, { slug: null, payload: input });
      if (!result.ok) return result;
      return await afterMutation();
    },

    updateShared: async (slug, input) => {
      const result = await saveSharedRequest(runtimeFetch, { slug, payload: input });
      if (!result.ok) return result;
      return await afterMutation();
    },

    removeShared: async (slug) => {
      const result = await deleteSharedRequest(runtimeFetch, slug);
      if (!result.ok) return result;
      return await afterMutation();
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
