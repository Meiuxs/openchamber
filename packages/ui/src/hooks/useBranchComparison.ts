import React from 'react';

import {
  readBranchComparison,
  type BranchComparison,
} from '@/lib/work-status/fork/branchComparison';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { gitBaseBranchEntryKey, useGitBaseBranchStore } from '@/stores/useGitBaseBranchStore';
import { useGitStore } from '@/stores/useGitStore';

const requestKeyOf = (
  directory: string,
  branch: string,
  base: string | null,
): string => JSON.stringify([getRuntimeKey(), directory, branch, base]);

export const useBranchComparison = (
  directory: string | null,
  branch: string | null,
  requestedBase: string | null,
): BranchComparison | null => {
  const override = useGitBaseBranchStore(
    React.useCallback(
      (state) => (directory && branch
        ? state.overrides[gitBaseBranchEntryKey(directory, branch)] ?? null
        : null),
      [branch, directory],
    ),
  );
  const base = override ?? requestedBase;
  const statusFetchedAt = useGitStore(
    React.useCallback(
      (state) => (directory ? state.directories.get(directory)?.lastStatusFetch ?? 0 : 0),
      [directory],
    ),
  );

  const requestKey = directory && branch
    ? requestKeyOf(directory, branch, base)
    : null;
  const [state, setState] = React.useState<{ key: string; value: BranchComparison } | null>(null);

  React.useEffect(() => {
    if (!requestKey || !directory || !branch) return undefined;
    let cancelled = false;
    void readBranchComparison({ directory, branch, base })
      .then((value) => {
        if (!cancelled) setState({ key: requestKey, value });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [base, branch, directory, requestKey, statusFetchedAt]);

  return state && state.key === requestKey ? state.value : null;
};
