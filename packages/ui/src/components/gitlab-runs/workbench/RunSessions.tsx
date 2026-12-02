/**
 * The sessions one run opened, with the cleanup that only this machine can do.
 *
 * The ledger keeps its record after a session is deleted; the row stays and
 * says the session is gone, because the run is still the same run. Opening a
 * session leaves for its chat tab, with the run's workspace as the directory
 * hint, since an automation session is hidden from the sidebar.
 */
import * as React from 'react';

import { toast } from '@/components/ui';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { removeProjectWorktree } from '@/lib/worktrees/worktreeManager';
import type { ProjectEntry } from '@/lib/api/types';
import { useSessionUIStore } from '@/sync/session-ui-store';

import { removeAutomationSession } from '../automationSessionRemoval';
import { clockOf, phaseLabelKey, sessionTrailOf, type Phase, type Run } from '../runModel';
import { SessionDot } from '../RunRail';

export const RunSessions: React.FC<{
  run: Run;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  /** Every session already deleted from this machine. */
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (sessionId: string) => void;
}> = ({ run, runs, projects, removedSessionIds, onSessionRemoved, onOpenSession }) => {
  const { t } = useI18n();
  const { confirm, dialog } = useConfirmDialog();
  const [removingSessionIds, setRemovingSessionIds] = React.useState<ReadonlySet<string>>(() => new Set());
  // A second deletion may be confirmed while the first request is in flight, so
  // the worktree decision reads the latest set rather than this render's copy.
  const removedSessionIdsRef = React.useRef<ReadonlySet<string>>(removedSessionIds);
  React.useEffect(() => {
    removedSessionIdsRef.current = removedSessionIds;
  }, [removedSessionIds]);

  const sessions = sessionTrailOf(run);

  const remove = React.useCallback(async (sessionId: string) => {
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
          removeWorktree: (target, worktree) => removeProjectWorktree(target, worktree, { deleteLocalBranch: true }),
        },
      );
      if (!result.deleted) {
        toast.error(t('gitlabRuns.archive.delete.failed'));
        return;
      }
      removedSessionIdsRef.current = removed;
      onSessionRemoved(sessionId);
      toast.success(t('gitlabRuns.archive.delete.done'));
      if (result.worktree === 'failed') toast.error(t('gitlabRuns.archive.delete.worktreeFailed'));
    } finally {
      setRemovingSessionIds((previous) => {
        const next = new Set(previous);
        next.delete(sessionId);
        return next;
      });
    }
  }, [confirm, onSessionRemoved, projects, run, runs, t]);

  if (sessions.length === 0) {
    return <p className="typography-meta text-muted-foreground">{t('gitlabRuns.event.none')}</p>;
  }

  return (
    <div className="space-y-1">
      {sessions.map((session) => {
        const removed = removedSessionIds.has(session.sessionId);
        const removing = removingSessionIds.has(session.sessionId);
        const stage = session.stage;
        return (
          <div
            key={session.sessionId}
            className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 typography-meta', removed && 'line-through text-muted-foreground')}
          >
            <span className="font-medium text-foreground">
              {/* SAFETY: `sessionTrailOf` only returns rail phase names. */}
              {stage ? t(phaseLabelKey(stage as Phase)) : null}
            </span>
            {session.at ? <span className="tabular-nums text-muted-foreground">{clockOf(session.at)}</span> : null}
            {session.sessionId === run.sessionId ? <SessionDot status={run.sessionStatus} /> : null}
            {removed ? (
              <span className="text-muted-foreground">{t('gitlabRuns.archive.deleted')}</span>
            ) : (
              <>
                <button
                  type="button"
                  className="text-foreground hover:underline"
                  onClick={() => onOpenSession(session.sessionId)}
                >
                  {t('gitlabRuns.archive.openSession')}
                </button>
                <button
                  type="button"
                  className="text-muted-foreground hover:underline"
                  aria-label={t('gitlabRuns.archive.deleteSession', { iid: run.iid })}
                  disabled={removing}
                  onClick={() => { void remove(session.sessionId); }}
                >
                  {t('gitlabRuns.archive.delete.action')}
                </button>
              </>
            )}
          </div>
        );
      })}
      {dialog}
    </div>
  );
};
