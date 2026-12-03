/**
 * The sessions one run opened, grouped by the stop they served.
 *
 * The ledger keeps its record after a session is deleted; the row stays and
 * says the session is gone, because the run is still the same run. Opening a
 * session leaves for its chat tab, with the run's workspace as the directory
 * hint, since an automation session is hidden from the sidebar.
 *
 * The groups follow the rail, not the order sessions happened to open, so the
 * list reads as the run's own sequence: one heading per stop, and a round
 * number when a stop opened more than one session (a second review, a feedback
 * round). A title is shown when it is known; until then the stop's name stands
 * in, so a row is never blank.
 */
import * as React from 'react';

import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';

import { sessionGroupsOf } from '../sessionGroups';
import { clockOf, phaseLabelKey, sessionTrailOf, type Phase, type Run } from '../runModel';
import { SessionDot } from '../RunRail';
import { SessionRenameDialog, type RenameTarget } from './SessionRenameDialog';
import { useRemoveAutomationSession } from './useRemoveAutomationSession';
import { useSessionTitles } from './useSessionTitles';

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
  const { removingSessionIds, remove, dialog } = useRemoveAutomationSession({
    runs,
    projects,
    removedSessionIds,
    onSessionRemoved,
  });
  const [renaming, setRenaming] = React.useState<RenameTarget | null>(null);

  const groups = React.useMemo(() => sessionGroupsOf(run), [run]);
  const titleRequests = React.useMemo(
    () => sessionTrailOf(run).map((session) => ({ sessionId: session.sessionId, directory: run.worktreePath })),
    [run],
  );
  const titles = useSessionTitles(titleRequests);

  if (groups.length === 0) {
    return <p className="typography-meta text-muted-foreground">{t('gitlabRuns.event.none')}</p>;
  }

  return (
    <div className="space-y-2">
      <ol className="space-y-2">
        {groups.map((group) => {
          const heading = group.stage
            // SAFETY: a known stage comes from the rail, which lists phases.
            ? t(phaseLabelKey(group.stage as Phase))
            : t('gitlabRuns.workbench.sessions');
          return (
            <li
              key={group.stage ?? 'unknown'}
              data-session-group={group.stage ?? 'unknown'}
              className="overflow-hidden rounded-md border border-edge-muted/60"
            >
              <div className="flex items-baseline gap-2 bg-[var(--surface-elevated)]/60 px-2.5 py-1">
                <span className="w-4 shrink-0 text-end typography-meta tabular-nums text-muted-foreground">
                  {group.number ?? '·'}
                </span>
                <span className="min-w-0 flex-1 truncate typography-meta font-medium text-foreground">
                  {heading}
                </span>
                {group.sessions.length > 1 ? (
                  <span className="shrink-0 typography-meta text-muted-foreground">
                    {t('gitlabRuns.archive.sessionsCount', { count: group.sessions.length })}
                  </span>
                ) : null}
              </div>
              <ol className="divide-y divide-edge-muted/50">
                {group.sessions.map(({ session, round }) => {
                  const removed = removedSessionIds.has(session.sessionId);
                  const removing = removingSessionIds.has(session.sessionId);
                  const title = titles.get(session.sessionId) ?? null;
                  return (
                    <li
                      key={session.sessionId}
                      data-session-id={session.sessionId}
                      className={cn(
                        'flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 typography-meta',
                        removed && 'line-through text-muted-foreground',
                      )}
                    >
                      {round !== null ? (
                        <span className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t('gitlabRuns.archive.round')} {round}
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1 truncate text-foreground" title={title ?? undefined}>
                        {title ?? (session.stage
                          // SAFETY: `sessionTrailOf` only returns rail phase names.
                          ? t(phaseLabelKey(session.stage as Phase))
                          : run.title ?? run.key)}
                      </span>
                      {session.at ? <span className="shrink-0 tabular-nums text-muted-foreground">{clockOf(session.at)}</span> : null}
                      {session.sessionId === run.sessionId ? <SessionDot status={run.sessionStatus} /> : null}
                      {removed ? (
                        <span className="shrink-0 text-muted-foreground">{t('gitlabRuns.archive.deleted')}</span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="shrink-0 text-foreground hover:underline"
                            onClick={() => onOpenSession(session.sessionId)}
                          >
                            {t('gitlabRuns.archive.openSession')}
                          </button>
                          <button
                            type="button"
                            className="shrink-0 text-muted-foreground hover:underline"
                            aria-label={t('gitlabRuns.session.rename.aria', { iid: run.iid })}
                            onClick={() => setRenaming({
                              sessionId: session.sessionId,
                              directory: run.worktreePath,
                              iid: run.iid,
                              currentTitle: title,
                              titleKnown: titles.has(session.sessionId),
                            })}
                          >
                            {t('gitlabRuns.session.rename')}
                          </button>
                          <button
                            type="button"
                            className="shrink-0 text-muted-foreground hover:underline"
                            aria-label={t('gitlabRuns.archive.deleteSession', { iid: run.iid })}
                            disabled={removing}
                            onClick={() => { void remove(run, session.sessionId); }}
                          >
                            {t('gitlabRuns.archive.delete.action')}
                          </button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
      <SessionRenameDialog target={renaming} onClose={() => setRenaming(null)} />
      {dialog}
    </div>
  );
};
