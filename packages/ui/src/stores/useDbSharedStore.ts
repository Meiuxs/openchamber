import { create } from 'zustand';

import type { SharedDbDefinition, SharedDbInput } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';

export type { SharedDbDefinition, SharedDbInput } from '@/lib/db-bindings/dsn';

type MutationResult = { ok: true } | { ok: false; error: string };

interface DbSharedState {
  definitionsBySlug: Record<string, SharedDbDefinition>;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  ensureLoaded: () => Promise<void>;
  reload: () => Promise<void>;
  createShared: (input: SharedDbInput) => Promise<MutationResult>;
  updateShared: (alias: string, input: SharedDbInput) => Promise<MutationResult>;
  removeShared: (alias: string) => Promise<MutationResult>;
}

const jsonOf = async (response: Response): Promise<Record<string, unknown> | null> =>
  await response.json().catch(() => null) as Record<string, unknown> | null;

const failureOf = (response: Response, payload: Record<string, unknown> | null): MutationResult => ({
  ok: false,
  error: typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`,
});

export const useDbSharedStore = create<DbSharedState>()((set, get) => ({
  definitionsBySlug: {},
  loaded: false,
  loading: false,
  error: null,

  ensureLoaded: async () => {
    if (get().loaded || get().loading) return;
    await get().reload();
  },

  reload: async () => {
    set({ loading: true, error: null });
    try {
      const response = await runtimeFetch('/api/db/shared');
      const payload = await jsonOf(response);
      const definitions = Array.isArray(payload?.definitions)
        ? payload.definitions as SharedDbDefinition[]
        : null;
      if (!response.ok || payload?.ok !== true || !definitions) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`);
      }
      set({
        definitionsBySlug: Object.fromEntries(definitions.map((definition) => [definition.alias, definition])),
        loaded: true,
        loading: false,
        error: null,
      });
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  },

  createShared: async (input) => {
    try {
      const response = await runtimeFetch('/api/db/shared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const payload = await jsonOf(response);
      if (!response.ok || payload?.ok !== true) return failureOf(response, payload);
      await get().reload();
      return { ok: true };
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
      const payload = await jsonOf(response);
      if (!response.ok || payload?.ok !== true) return failureOf(response, payload);
      await get().reload();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  removeShared: async (alias) => {
    try {
      const response = await runtimeFetch(`/api/db/shared/${encodeURIComponent(alias)}`, { method: 'DELETE' });
      const payload = await jsonOf(response);
      if (!response.ok || payload?.ok !== true) return failureOf(response, payload);
      await get().reload();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
}));
