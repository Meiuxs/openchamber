/**
 * Deleting an automation session, from wherever a session is listed.
 *
 * The detail pane and the sessions archive both offer the same cleanup, so the
 * confirmation, the in-flight guard and the worktree decision live here once.
 * A second deletion may be confirmed while the first request is in flight, so
 * the worktree question reads the latest removed set rather than the set the
 * confirming render happened to hold.
 */
import * as React from 'react';

import { toast } from '@/components/ui';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { useI18n } from '@/lib/i18n';
import type { ProjectEntry } from '@/lib/api/types';
import { removeProjectWorktree } from '@/lib/worktrees/worktreeManager';
import { useSessionUIStore } from '@/sync/session-ui-store';

import { removeAutomationSession } from '../automationSessionRemoval';
import type { Run } from '../runModel';

export type RemoveAutomationSession = {
  /** Sessions whose delete request is in flight. */
  removingSessionIds: ReadonlySet<string>;
  remove: (run: Run, sessionId: string) => Promise<void>;
  /** The confirmation dialog the caller must render. */
  dialog: React.ReactNode;
};

export const useRemoveAutomationSession = ({
  runs,
  projects,
  removedSessionIds,
  onSessionRemoved,
}: {
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
}): RemoveAutomationSession => {
  const { t } = useI18n();
  const { confirm, dialog } = useConfirmDialog();
  const [removingSessionIds, setRemovingSessionIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const removedSessionIdsRef = React.useRef<ReadonlySet<string>>(removedSessionIds);
  React.useEffect(() => {
    removedSessionIdsRef.current = removedSessionIds;
  }, [removedSessionIds]);

  const remove = React.useCallback(async (run: Run, sessionId: string) => {
    const accepted = await confirm({
      title: t('gitlabRuns.archive.delete.title'),
      message: t('gitlabRuns.archive.delete.message', { iid: run.iid }),
      action: t('gitlabRuns.archive.delete.action'),
      destructive: true,
    });
    if (!accepted) return;
    setRemovingSessionIds((previous) => new Set(previous).add(sessionId));
    try {
      const project = projects.find((entry) => entry.id === run.projectEntryId) ?? null;
      const removed = new Set(removedSessionIdsRef.current).add(sessionId);
      const result = await removeAutomationSession(
        { run, sessionId, project, runs, removedSessionIds: removed },
        {
          setSessionDirectory: (id, directory) => useSessionUIStore.getState().setSessionDirectory(id, directory),
          deleteSessions: (ids) => useSessionUIStore.getState().deleteSessions(ids),
          removeWorktree: async (target, worktree) => {
            await removeProjectWorktree(target, worktree, {
              deleteLocalBranch: false,
              requireClean: true,
            });
          },
        },
      );
      if (!result.deleted) {
        toast.error(t('gitlabRuns.archive.delete.failed'));
        return;
      }
      removedSessionIdsRef.current = removed;
      onSessionRemoved(sessionId);
      toast.success(t('gitlabRuns.archive.delete.done'));
      if (result.worktree === 'failed') {
        toast.error(
          t('gitlabRuns.archive.delete.worktreeFailed'),
          result.worktreeError ? { description: result.worktreeError } : undefined,
        );
      }
    } finally {
      setRemovingSessionIds((previous) => {
        const next = new Set(previous);
        next.delete(sessionId);
        return next;
      });
    }
  }, [confirm, onSessionRemoved, projects, runs, t]);

  return { removingSessionIds, remove, dialog };
};
