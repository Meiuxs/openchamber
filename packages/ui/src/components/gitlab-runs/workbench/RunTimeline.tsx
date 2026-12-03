/**
 * The run as one vertical flow: every stop in rail order, the sessions it opened
 * underneath the stop they served, and the one time each stop was entered.
 *
 * The rail and the session list used to be two separate orders, so a person
 * reading the detail had to match a number in one against a heading in the
 * other. One list removes that match, and the stop that needs attention is the
 * only row that is coloured.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';

import { clockOf, phaseLabelKey, sessionTrailOf, type Phase, type Run } from '../runModel';
import { timelineOf, type TimelineStop, type TimelineStopState } from '../runTimeline';
import { SessionDot } from '../SessionDot';
import { SessionRenameDialog, type RenameTarget } from './SessionRenameDialog';
import { useRemoveAutomationSession } from './useRemoveAutomationSession';
import { useSessionTitles } from './useSessionTitles';

const markerClass = (state: TimelineStopState): string => cn(
  'relative z-[1] flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium tabular-nums',
  state === 'done' && 'bg-[var(--surface-elevated)] text-muted-foreground',
  state === 'current' && 'bg-[var(--status-info)] text-[var(--primary-foreground)]',
  state === 'blocked' && 'bg-[var(--status-error-background)] text-[var(--status-error-text)]',
  state === 'pending' && 'border border-edge text-muted-foreground/60',
);

export const RunTimeline: React.FC<{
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

  const stops = React.useMemo(() => timelineOf(run), [run]);
  const titleRequests = React.useMemo(
    () => sessionTrailOf(run).map((session) => ({ sessionId: session.sessionId, directory: run.worktreePath })),
    [run],
  );
  const titles = useSessionTitles(titleRequests);

  const labelOf = (stop: TimelineStop): string => (
    stop.stage && stop.index !== null
      // SAFETY: a numbered stop came from the rail, which lists phases.
      ? t(phaseLabelKey(stop.stage as Phase))
      : t('gitlabRuns.workbench.sessions')
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="typography-ui-label font-medium">{t('gitlabRuns.workbench.timeline')}</h3>
        {titleRequests.length > 0 ? (
          <span className="typography-meta text-muted-foreground">
            {t('gitlabRuns.archive.sessionsCount', { count: titleRequests.length })}
          </span>
        ) : null}
      </div>

      <ol className="mt-1">
        {stops.map((stop, position) => (
          <li
            key={stop.stage ?? `off-rail-${position}`}
            data-timeline-stop={stop.stage ?? 'unknown'}
            data-state={stop.state}
            className="relative grid grid-cols-[20px_minmax(0,1fr)] gap-2.5"
          >
            {position < stops.length - 1 ? (
              <span aria-hidden="true" className="absolute start-[9px] top-5 bottom-0 w-px bg-border" />
            ) : null}
            <span className={markerClass(stop.state)}>
              {stop.state === 'done' ? (
                <Icon name="check" className="size-3" />
              ) : stop.state === 'blocked' ? (
                <Icon name="error-warning" className="size-3" />
              ) : (
                stop.index ?? '·'
              )}
            </span>

            <div className="min-w-0 pb-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span
                  className={cn(
                    'typography-meta',
                    stop.state === 'blocked' && 'font-medium text-[var(--status-error-text)]',
                    stop.state === 'current' && 'font-medium text-foreground',
                    stop.state === 'done' && 'text-muted-foreground',
                    stop.state === 'pending' && 'text-muted-foreground/70',
                  )}
                >
                  {labelOf(stop)}
                </span>
                {stop.state === 'blocked' ? (
                  <span className="typography-meta text-[var(--status-error-text)]">{t('gitlabRuns.caption.blocked')}</span>
                ) : null}
                <span className="ms-auto shrink-0 typography-meta tabular-nums text-muted-foreground">
                  {clockOf(stop.at)}
                </span>
              </div>

              {stop.sessions.length > 0 ? (
                <ol className="ms-0.5 mt-1 space-y-0.5 border-s border-edge ps-2.5">
                  {stop.sessions.map(({ session, round }) => {
                    const removed = removedSessionIds.has(session.sessionId);
                    const removing = removingSessionIds.has(session.sessionId);
                    const title = titles.get(session.sessionId) ?? null;
                    return (
                      <li
                        key={session.sessionId}
                        data-session-id={session.sessionId}
                        className={cn(
                          'flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 typography-meta',
                          removed && 'line-through text-muted-foreground',
                        )}
                      >
                        {round !== null ? (
                          <span className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 text-[10px] text-muted-foreground">
                            {t('gitlabRuns.archive.round')} {round}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-foreground" title={title ?? undefined}>
                          {title ?? labelOf(stop)}
                        </span>
                        {session.at ? (
                          <span className="shrink-0 tabular-nums text-muted-foreground">{clockOf(session.at)}</span>
                        ) : null}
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
              ) : null}
            </div>
          </li>
        ))}
      </ol>

      <SessionRenameDialog target={renaming} onClose={() => setRenaming(null)} />
      {dialog}
    </div>
  );
};
