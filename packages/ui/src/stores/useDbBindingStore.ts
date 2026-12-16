import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';

import { bindingNameOf, bindingSlugOf } from '@/lib/db-bindings/dsn';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { createDeferredSafeJSONStorage } from '@/stores/utils/safeStorage';

/**
 * Which database binding a project prefers (shared through the project's
 * `.opencode/dbhub/primary.json`) and which one a session is pinned to. Values
 * are MCP entry names (`dbhub-orders`); the primary file stores the short alias.
 */
interface DbBindingState {
  primaryByDirectory: Record<string, string | null>;
  selectionBySession: Record<string, string | null>;
  announcedBySession: Record<string, string | null>;
  loadPrimary: (directory: string | null) => Promise<void>;
  setPrimary: (directory: string | null, entryName: string | null) => Promise<{ ok: boolean; error?: string }>;
  setSelection: (sessionId: string, entryName: string | null) => void;
  markAnnounced: (sessionId: string, entryName: string | null) => void;
  forgetSession: (sessionId: string) => void;
  resetForRuntimeSwitch: () => void;
}

const headersFor = (directory: string | null): Record<string, string> =>
  directory ? { 'x-opencode-directory': directory } : {};

const primaryRequestGeneration = new Map<string, number>();
const primaryPayloadSchema = z.object({
  ok: z.boolean().optional(),
  alias: z.string().nullable().optional(),
});
const mutationPayloadSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
});

const nextPrimaryGeneration = (directory: string): number => {
  const next = (primaryRequestGeneration.get(directory) ?? 0) + 1;
  primaryRequestGeneration.set(directory, next);
  return next;
};

export const useDbBindingStore = create<DbBindingState>()(
  persist(
    (set) => ({
      primaryByDirectory: {},
      selectionBySession: {},
      announcedBySession: {},

      loadPrimary: async (directory) => {
        if (!directory) return;
        const generation = nextPrimaryGeneration(directory);
        try {
          const response = await runtimeFetch('/api/db/primary', { headers: headersFor(directory) });
          const payload = primaryPayloadSchema.safeParse(await response.json().catch(() => null));
          if (!payload.success || payload.data.ok !== true || response.status >= 400) return;
          const alias = payload.data.alias?.trim() || null;
          if (primaryRequestGeneration.get(directory) !== generation) return;
          set((state) => ({
            primaryByDirectory: { ...state.primaryByDirectory, [directory]: alias ? bindingNameOf(alias) : null },
          }));
        } catch {
          return;
        }
      },

      setPrimary: async (directory, entryName) => {
        if (!directory) return { ok: false, error: 'A project directory is required' };
        const generation = nextPrimaryGeneration(directory);
        try {
          const clearing = entryName === null;
          const response = await runtimeFetch('/api/db/primary', clearing
            ? {
                method: 'DELETE',
                headers: headersFor(directory),
              }
            : {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', ...headersFor(directory) },
                body: JSON.stringify({ alias: bindingSlugOf(entryName) }),
              });
          const payload = mutationPayloadSchema.safeParse(await response.json().catch(() => null));
          if (!response.ok || !payload.success || payload.data.ok !== true) {
            return {
              ok: false,
              error: payload.success && payload.data.error ? payload.data.error : `HTTP ${response.status}`,
            };
          }
          if (primaryRequestGeneration.get(directory) !== generation) return { ok: false, error: 'A newer primary update won' };
          set((state) => ({
            primaryByDirectory: { ...state.primaryByDirectory, [directory]: entryName },
          }));
          return { ok: true };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },

      setSelection: (sessionId, entryName) => {
        set((state) => {
          if ((state.selectionBySession[sessionId] ?? null) === entryName) return state;
          const selectionBySession = { ...state.selectionBySession, [sessionId]: entryName };
          const announcedBySession = { ...state.announcedBySession };
          // A different pick has to be announced again.
          delete announcedBySession[sessionId];
          return { selectionBySession, announcedBySession };
        });
      },

      markAnnounced: (sessionId, entryName) => {
        set((state) => ({
          announcedBySession: { ...state.announcedBySession, [sessionId]: entryName },
        }));
      },

      forgetSession: (sessionId) => {
        set((state) => {
          const selectionBySession = { ...state.selectionBySession };
          const announcedBySession = { ...state.announcedBySession };
          delete selectionBySession[sessionId];
          delete announcedBySession[sessionId];
          return { selectionBySession, announcedBySession };
        });
      },

      resetForRuntimeSwitch: () => {
        for (const [directory, generation] of primaryRequestGeneration) {
          primaryRequestGeneration.set(directory, generation + 1);
        }
        set({ primaryByDirectory: {}, selectionBySession: {}, announcedBySession: {} });
      },
    }),
    {
      name: 'openchamber-db-bindings',
      storage: createDeferredSafeJSONStorage(),
      version: 1,
      partialize: (state) => ({
        primaryByDirectory: state.primaryByDirectory,
        selectionBySession: state.selectionBySession,
        announcedBySession: state.announcedBySession,
      }),
    },
  ),
);
