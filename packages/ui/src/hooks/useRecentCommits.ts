import React from 'react';

import type { GitLogEntry } from '@/lib/api/types';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { sessionEvents } from '@/lib/sessionEvents';
import { readRecentCommits } from '@/lib/work-status/fork/recentCommits';

const logKey = (directory: string, branch: string | null, limit: number): string =>
  JSON.stringify([getRuntimeKey(), directory, branch, limit]);

export const useRecentCommits = (
  directory: string | null,
  branch: string | null,
  limit = 5,
): GitLogEntry[] => {
  const [refreshToken, setRefreshToken] = React.useState(0);
  const forceNextRead = React.useRef(false);

  React.useEffect(() => {
    if (!directory) return undefined;
    const target = normalizePath(directory);
    const unsubscribe = sessionEvents.onGitRefreshHint((hint) => {
      if (normalizePath(hint.directory) !== target) return;
      setRefreshToken((current) => current + 1);
    });
    const onVisibilityChange = () => {
      if (globalThis.document?.visibilityState === 'visible') {
        setRefreshToken((current) => current + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [directory]);

  const requestKey = directory ? logKey(directory, branch, limit) : null;
  const [state, setState] = React.useState<{ key: string; entries: GitLogEntry[] } | null>(null);

  React.useEffect(() => {
    if (!requestKey || !directory) return undefined;
    const force = forceNextRead.current;
    forceNextRead.current = true;
    let cancelled = false;
    void readRecentCommits(directory, branch, limit, force)
      .then((entries) => {
        if (!cancelled) setState({ key: requestKey, entries });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [branch, directory, limit, refreshToken, requestKey]);

  return state && state.key === requestKey ? state.entries : [];
};
