import React from 'react';

import type { GitLogEntry } from '@/lib/api/types';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { sessionEvents } from '@/lib/sessionEvents';
import { markProjectSourceUpdated, refreshProjectStatus, useProjectRefreshToken } from '@/lib/work-status/fork/projectRefresh';
import { readRecentCommits } from '@/lib/work-status/fork/recentCommits';

const logKey = (directory: string, branch: string | null, limit: number): string =>
  JSON.stringify([getRuntimeKey(), directory, branch, limit]);

type RecentCommitsResult = {
  commits: GitLogEntry[];
  status: 'loading' | 'ready' | 'error';
  refresh: () => void;
};

export const useRecentCommits = (
  directory: string | null,
  branch: string | null,
  limit = 5,
): RecentCommitsResult => {
  const refreshToken = useProjectRefreshToken(directory);
  const [hintToken, setHintToken] = React.useState(0);

  React.useEffect(() => {
    if (!directory) return undefined;
    const target = normalizePath(directory);
    const unsubscribe = sessionEvents.onGitRefreshHint((hint) => {
      if (normalizePath(hint.directory) !== target) return;
      setHintToken((current) => current + 1);
    });
    const onVisibilityChange = () => {
      if (globalThis.document?.visibilityState === 'visible') {
        setHintToken((current) => current + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [directory]);

  const requestKey = directory ? logKey(directory, branch, limit) : null;
  const [state, setState] = React.useState<{ key: string; entries: GitLogEntry[]; failed: boolean } | null>(null);

  React.useEffect(() => {
    if (!requestKey || !directory) return undefined;
    const force = refreshToken > 0 || hintToken > 0;
    let cancelled = false;
    void readRecentCommits(directory, branch, limit, force)
      .then((entries) => {
        if (cancelled) return;
        setState({ key: requestKey, entries, failed: false });
        markProjectSourceUpdated(directory, 'commits');
      })
      .catch(() => {
        if (!cancelled) setState((current) => (current?.key === requestKey
          ? { ...current, failed: true }
          : { key: requestKey, entries: [], failed: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [branch, directory, hintToken, limit, refreshToken, requestKey]);

  const refresh = React.useCallback(() => refreshProjectStatus(directory), [directory]);
  const current = state && state.key === requestKey ? state : null;
  if (!directory || !branch) return { commits: [], status: 'loading', refresh };

  return {
    commits: current?.entries ?? [],
    status: current ? (current.failed ? 'error' : 'ready') : 'loading',
    refresh,
  };
};
