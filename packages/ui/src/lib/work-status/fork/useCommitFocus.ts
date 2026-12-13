import React from 'react';

import { useLatestRef } from '@/hooks/useLatestRef';
import type { GitLogEntry } from '@/lib/api/types';
import { useGitStore } from '@/stores/useGitStore';
import { commitFocusKey, useCommitFocusStore } from './commitFocus';

type CommitFocusParams = {
  directory: string | null;
  commits: readonly GitLogEntry[];
  drillKey: (hash: string) => string | null;
  chooseCommit: (commit: GitLogEntry) => void;
  commentJump: { done: () => void };
  setDrilledCommit: (key: string | null) => void;
  setFocusTarget: (target: 'drill') => void;
};

export const useCommitFocus = (params: CommitFocusParams): void => {
  const { directory, commits } = params;
  const runtimeKey = useGitStore((state) => state.runtimeKey);
  const key = directory ? commitFocusKey(directory, runtimeKey) : null;
  const requestedHash = useCommitFocusStore((state) => (key ? state.requests.get(key) ?? null : null));
  const clear = useCommitFocusStore((state) => state.clear);
  const latest = useLatestRef(params);

  React.useEffect(() => {
    if (!key || !requestedHash) return;
    const commit = commits.find((entry) => entry.hash === requestedHash);
    if (!commit) return;
    clear(key);
    const current = latest.current;
    current.commentJump.done();
    current.chooseCommit(commit);
    current.setDrilledCommit(current.drillKey(commit.hash));
    current.setFocusTarget('drill');
  }, [clear, commits, key, latest, requestedHash]);
};
