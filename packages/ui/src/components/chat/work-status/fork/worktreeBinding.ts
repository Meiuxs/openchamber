import React from 'react';

import { findWorktreeHoldingDirectory } from '@/lib/worktrees/worktreePaths';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { WorktreeMetadata } from '@/types/worktree';

export const useWorktreeBinding = (
  sessionId: string | null,
  directory: string | null,
): WorktreeMetadata | null => {
  const attached = useSessionUIStore(
    React.useCallback(
      (state) => (sessionId ? state.worktreeMetadata.get(sessionId) ?? null : null),
      [sessionId],
    ),
  );
  const availableWorktrees = useSessionUIStore((state) => state.availableWorktrees);

  return React.useMemo(() => {
    if (!directory) return null;
    const inAttached = attached
      ? findWorktreeHoldingDirectory([attached], directory) ?? null
      : null;
    if (inAttached) return inAttached;
    return findWorktreeHoldingDirectory(availableWorktrees, directory) ?? null;
  }, [attached, availableWorktrees, directory]);
};
