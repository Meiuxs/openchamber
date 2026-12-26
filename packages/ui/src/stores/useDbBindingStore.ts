import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import {
  requestDbState,
  requestSessionSelection,
  savePrimaryRequest,
  saveSessionSelection,
  type DbDirectoryState,
} from '@/lib/db-bindings/api';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { createDeferredSafeJSONStorage } from '@/stores/utils/safeStorage';

const EMPTY_STATE: DbDirectoryState = {
  bindings: [],
  primaryId: null,
  sharedBySlug: {},
  sharedProblems: [],
  migrationProblems: [],
};

/**
 * Project bindings from `GET /api/db/v2/state` (keyed by project directory),
 * the primary choice (`primaryId`), and which binding id a session is pinned to.
 */
interface DbBindingState {
  stateByDirectory: Record<string, DbDirectoryState>;
  /** Kept in sync with the loaded state so light callers can read it directly. */
  primaryByDirectory: Record<string, string | null>;
  selectionBySession: Record<string, string | null>;
  announcedBySession: Record<string, string | null>;
  loadState: (directory: string | null) => Promise<boolean>;
  ensureState: (directory: string | null) => Promise<boolean>;
  loadPrimary: (directory: string | null) => Promise<void>;
  setPrimary: (directory: string | null, bindingId: string | null) => Promise<{ ok: boolean; error?: string }>;
  setSelection: (
    sessionId: string,
    bindingId: string | null,
    directory?: string | null,
  ) => Promise<{ ok: boolean; error?: string }>;
  loadSelection: (directory: string | null, sessionId: string) => Promise<void>;
  markAnnounced: (sessionId: string, key: string | null) => void;
  forgetSession: (sessionId: string) => void;
  resetForRuntimeSwitch: () => void;
}

const stateGeneration = new Map<string, number>();
let runtimeEpoch = 0;

const nextGeneration = (directory: string): number => {
  const next = (stateGeneration.get(directory) ?? 0) + 1;
  stateGeneration.set(directory, next);
  return next;
};

export const useDbBindingStore = create<DbBindingState>()(
  persist(
    (set, get) => ({
      stateByDirectory: {},
      primaryByDirectory: {},
      selectionBySession: {},
      announcedBySession: {},

      loadState: async (directory) => {
        if (!directory) return false;
        const generation = nextGeneration(directory);
        const epoch = runtimeEpoch;
        try {
          const state = await requestDbState(runtimeFetch, directory);
          if (runtimeEpoch !== epoch || stateGeneration.get(directory) !== generation) return false;
          set((current) => ({
            stateByDirectory: { ...current.stateByDirectory, [directory]: state },
            primaryByDirectory: { ...current.primaryByDirectory, [directory]: state.primaryId },
          }));
          return true;
        } catch {
          return false;
        }
      },

      ensureState: async (directory) => {
        if (!directory) return false;
        if (get().stateByDirectory[directory]) return true;
        return await get().loadState(directory);
      },

      loadPrimary: async (directory) => {
        if (!directory) return;
        await get().loadState(directory);
      },

      setPrimary: async (directory, bindingId) => {
        if (!directory) return { ok: false, error: 'A project directory is required' };
        const generation = nextGeneration(directory);
        const epoch = runtimeEpoch;
        const result = await savePrimaryRequest(runtimeFetch, directory, bindingId);
        if (!result.ok) return result;
        if (runtimeEpoch !== epoch || stateGeneration.get(directory) !== generation) {
          return { ok: false, error: 'A newer primary update won' };
        }
        set((state) => {
          const previous = state.stateByDirectory[directory];
          return {
            stateByDirectory: previous
              ? { ...state.stateByDirectory, [directory]: { ...previous, primaryId: bindingId } }
              : state.stateByDirectory,
            primaryByDirectory: { ...state.primaryByDirectory, [directory]: bindingId },
          };
        });
        return { ok: true };
      },

      setSelection: async (sessionId, bindingId, directory) => {
        const previous = get().selectionBySession[sessionId] ?? null;
        if (previous !== bindingId) {
          set((state) => {
            const selectionBySession = { ...state.selectionBySession, [sessionId]: bindingId };
            const announcedBySession = { ...state.announcedBySession };
            // A different pick has to be announced again.
            delete announcedBySession[sessionId];
            return { selectionBySession, announcedBySession };
          });
        }
        if (!directory) return { ok: true };
        const result = await saveSessionSelection(runtimeFetch, directory, sessionId, bindingId);
        if (!result.ok && (get().selectionBySession[sessionId] ?? null) === bindingId) {
          set((state) => ({ selectionBySession: { ...state.selectionBySession, [sessionId]: previous } }));
        }
        return result;
      },

      loadSelection: async (directory, sessionId) => {
        if (!sessionId) return;
        try {
          const bindingId = await requestSessionSelection(runtimeFetch, directory, sessionId);
          set((state) => {
            if ((state.selectionBySession[sessionId] ?? null) === bindingId) return state;
            return { selectionBySession: { ...state.selectionBySession, [sessionId]: bindingId } };
          });
        } catch {
          // Selection persistence is best-effort; the local choice still applies.
        }
      },

      markAnnounced: (sessionId, key) => {
        set((state) => ({
          announcedBySession: { ...state.announcedBySession, [sessionId]: key },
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
        runtimeEpoch += 1;
        for (const [directory] of stateGeneration) {
          stateGeneration.set(directory, (stateGeneration.get(directory) ?? 0) + 1);
        }
        set({
          stateByDirectory: {},
          primaryByDirectory: {},
          selectionBySession: {},
          announcedBySession: {},
        });
      },
    }),
    {
      name: 'openchamber-db-bindings',
      storage: createDeferredSafeJSONStorage(),
      version: 2,
      partialize: (state) => ({
        selectionBySession: state.selectionBySession,
        announcedBySession: state.announcedBySession,
      }),
    },
  ),
);

export const emptyDbDirectoryState = EMPTY_STATE;
