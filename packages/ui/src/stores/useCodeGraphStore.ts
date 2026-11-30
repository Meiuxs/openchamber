import { create } from 'zustand';

import { fetchCodeGraphStatus, requestCodeGraphIndex, saveCodeGraphDecision } from '@/lib/codegraph/api';
import type { CodeGraphDecision, CodeGraphStatus } from '@/lib/codegraph/types';

type CodeGraphStore = {
  statusByDirectory: Record<string, CodeGraphStatus>;
  applyStatus: (status: CodeGraphStatus) => void;
  refresh: (directory: string) => Promise<void>;
  index: (directory: string, targets: string[]) => Promise<void>;
  decide: (directory: string, decision: CodeGraphDecision) => Promise<void>;
};

export const useCodeGraphStore = create<CodeGraphStore>((set) => ({
  statusByDirectory: {},

  applyStatus: (status) => set((state) => ({
    statusByDirectory: { ...state.statusByDirectory, [status.directory]: status },
  })),

  refresh: async (directory) => {
    try {
      const status = await fetchCodeGraphStatus(directory);
      set((state) => ({ statusByDirectory: { ...state.statusByDirectory, [directory]: status } }));
    } catch {
      return;
    }
  },

  index: async (directory, targets) => {
    try {
      const status = await requestCodeGraphIndex(directory, targets);
      set((state) => ({ statusByDirectory: { ...state.statusByDirectory, [directory]: status } }));
    } catch {
      return;
    }
  },

  decide: async (directory, decision) => {
    const status = await saveCodeGraphDecision(directory, decision);
    set((state) => ({ statusByDirectory: { ...state.statusByDirectory, [directory]: status } }));
  },
}));
