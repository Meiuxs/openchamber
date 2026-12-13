import React from 'react';
import { create } from 'zustand';

import { useGitStore } from '@/stores/useGitStore';

export type ProjectDataSource = 'comparison' | 'commits' | 'changeRequest';

type ProjectRefreshState = {
  tokens: Record<string, number>;
  updatedAt: Record<string, Partial<Record<ProjectDataSource, number>>>;
  bump: (directory: string) => void;
  markUpdated: (directory: string, source: ProjectDataSource) => void;
};

export const useProjectRefreshStore = create<ProjectRefreshState>((set) => ({
  tokens: {},
  updatedAt: {},
  bump: (directory) => set((state) => ({
    tokens: { ...state.tokens, [directory]: (state.tokens[directory] ?? 0) + 1 },
  })),
  markUpdated: (directory, source) => set((state) => ({
    updatedAt: {
      ...state.updatedAt,
      [directory]: { ...state.updatedAt[directory], [source]: Date.now() },
    },
  })),
}));

export const useProjectRefreshToken = (directory: string | null): number =>
  useProjectRefreshStore((state) => (directory ? state.tokens[directory] ?? 0 : 0));

export const refreshProjectStatus = (directory: string | null): void => {
  if (!directory) return;
  useProjectRefreshStore.getState().bump(directory);
};

export const markProjectSourceUpdated = (directory: string | null, source: ProjectDataSource): void => {
  if (!directory) return;
  useProjectRefreshStore.getState().markUpdated(directory, source);
};

export const useProjectFreshness = (directory: string | null): number | null => {
  const updatedAtByDirectory = useProjectRefreshStore((state) => state.updatedAt);
  const updatedAt = (directory ? updatedAtByDirectory[directory] : undefined) ?? {};
  const statusFetchedAt = useGitStore(
    React.useCallback(
      (state) => (directory ? state.directories.get(directory)?.lastStatusFetch ?? 0 : 0),
      [directory],
    ),
  );
  const times = [statusFetchedAt, updatedAt.comparison, updatedAt.commits, updatedAt.changeRequest]
    .filter((value): value is number => value !== undefined && Number.isFinite(value) && value > 0);
  return times.length > 0 ? Math.min(...times) : null;
};
