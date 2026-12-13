import { create } from 'zustand';

import { normalizePath } from '@/lib/pathNormalization';
import { useGitStore } from '@/stores/useGitStore';

export const commitFocusKey = (directory: string, runtimeKey: string): string =>
  JSON.stringify([runtimeKey, normalizePath(directory) ?? directory]);

interface CommitFocusState {
  requests: Map<string, string>;
  request: (key: string, hash: string) => void;
  clear: (key: string) => void;
}

export const useCommitFocusStore = create<CommitFocusState>((set) => ({
  requests: new Map(),
  request: (key, hash) => set((state) => {
    if (state.requests.get(key) === hash) return state;
    const requests = new Map(state.requests);
    requests.delete(key);
    requests.set(key, hash);
    return { requests };
  }),
  clear: (key) => set((state) => {
    if (!state.requests.has(key)) return state;
    const requests = new Map(state.requests);
    requests.delete(key);
    return { requests };
  }),
}));

export const requestCommitFocus = (directory: string, hash: string): void => {
  useCommitFocusStore.getState().request(commitFocusKey(directory, useGitStore.getState().runtimeKey), hash);
};
