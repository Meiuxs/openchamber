import React from 'react';

import {
  readBranchComparison,
  type BranchComparison,
} from '@/lib/work-status/fork/branchComparison';
import { markProjectSourceUpdated, refreshProjectStatus, useProjectRefreshToken } from '@/lib/work-status/fork/projectRefresh';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { gitBaseBranchEntryKey, useGitBaseBranchStore } from '@/stores/useGitBaseBranchStore';
import { useGitStore } from '@/stores/useGitStore';

const requestKeyOf = (
  directory: string,
  branch: string,
  base: string | null,
): string => JSON.stringify([getRuntimeKey(), directory, branch, base]);

type BranchComparisonResult = {
  comparison: BranchComparison | null;
  status: 'loading' | 'ready' | 'error';
  refresh: () => void;
};

export const useBranchComparison = (
  directory: string | null,
  branch: string | null,
  requestedBase: string | null,
): BranchComparisonResult => {
  const override = useGitBaseBranchStore(
    React.useCallback(
      (state) => (directory && branch
        ? state.overrides[gitBaseBranchEntryKey(directory, branch)] ?? null
        : null),
      [branch, directory],
    ),
  );
  const base = override ?? requestedBase;
  const refreshToken = useProjectRefreshToken(directory);
  const statusFetchedAt = useGitStore(
    React.useCallback(
      (state) => (directory ? state.directories.get(directory)?.lastStatusFetch ?? 0 : 0),
      [directory],
    ),
  );

  const requestKey = directory && branch
    ? requestKeyOf(directory, branch, base)
    : null;
  const [state, setState] = React.useState<{
    key: string;
    value: BranchComparison | null;
    failed: boolean;
  } | null>(null);

  React.useEffect(() => {
    if (!requestKey || !directory || !branch) return undefined;
    const force = refreshToken > 0;
    let cancelled = false;
    void readBranchComparison({ directory, branch, base }, undefined, force)
      .then((value) => {
        if (cancelled) return;
        setState({ key: requestKey, value, failed: false });
        markProjectSourceUpdated(directory, 'comparison');
      })
      .catch(() => {
        if (!cancelled) setState((current) => (current?.key === requestKey
          ? { ...current, failed: true }
          : { key: requestKey, value: null, failed: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [base, branch, directory, refreshToken, requestKey, statusFetchedAt]);

  const refresh = React.useCallback(() => refreshProjectStatus(directory), [directory]);
  const current = state && state.key === requestKey ? state : null;

  return {
    comparison: current?.value ?? null,
    status: current ? (current.failed ? 'error' : 'ready') : 'loading',
    refresh,
  };
};
