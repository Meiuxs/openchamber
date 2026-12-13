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
import { isAutoRetrying, stateOf } from './runCopy';
import { timelineOf, type TimelineStop, type TimelineStopState } from '../runTimeline';
import { SessionDot } from '../SessionDot';
import { SessionRenameDialog, type RenameTarget } from './SessionRenameDialog';
import { useRemoveAutomationSession } from './useRemoveAutomationSession';
import { useSessionTitles } from './useSessionTitles';

const markerClass = (state: TimelineStopState): string => cn(
  'relative z-[1] flex size-5 shrink-0 items-center justify-center rounded-full typography-micro font-medium tabular-nums',
  state === 'done' && 'bg-[var(--surface-elevated)] text-muted-foreground',
  state === 'current' && 'bg-[var(--status-info)] text-[var(--primary-foreground)]',
  state === 'blocked' && 'bg-[var(--status-error-background)] text-[var(--status-error-text)]',
  state === 'pending' && 'border border-edge text-muted-foreground',
);

const timelineTimeOf = (iso: string | null): string => {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const time = clockOf(iso);
  if (sameDay) return time;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
};

const fullTimeOf = (iso: string | null): string | undefined => {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? new Date(at).toLocaleString() : undefined;
};

export const RunTimeline: React.FC<{
  run: Run;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  /** Every session already deleted from this machine. */
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (sessionId: string, title?: string | null) => void;
}> = ({ run, runs, projects, removedSessionIds, onSessionRemoved, onOpenSession }) => {
  const { t } = useI18n();
  const { removingSessionIds, remove, dialog } = useRemoveAutomationSession({
    runs,
    projects,
    removedSessionIds,
    onSessionRemoved,
  });
  const [renaming, setRenaming] = React.useState<RenameTarget | null>(null);

  const completed = stateOf(run) === 'done';
  const stops = React.useMemo(() => timelineOf(run, { completed }), [run, completed]);
  const retrying = isAutoRetrying(run);
  const titleRequests = React.useMemo(
    () => sessionTrailOf(run).map((session) => ({
      sessionId: session.sessionId,
      directory: run.worktreePath ?? run.projectDirectory ?? null,
    })),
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="typography-ui-label font-medium">{t('gitlabRuns.workbench.timeline')}</h3>
        {titleRequests.length > 0 ? (
          <span className="typography-meta text-muted-foreground">
            {t('gitlabRuns.archive.sessionsCount', { count: titleRequests.length })}
          </span>
        ) : null}
      </div>

      {run.events.length === 0 && titleRequests.length === 0 ? (
        <p className="typography-meta text-muted-foreground">{t('gitlabRuns.workbench.noEvents')}</p>
      ) : null}

      <ol>
        {stops.map((stop, position) => (
          <li
            key={stop.stage ?? `off-rail-${position}`}
            data-timeline-stop={stop.stage ?? 'unknown'}
            data-state={stop.state}
            aria-current={stop.state === 'current' ? 'step' : undefined}
            className="relative grid grid-cols-[20px_minmax(0,1fr)] gap-3"
          >
            {position < stops.length - 1 ? (
              <span aria-hidden="true" className="absolute start-[9px] top-5 bottom-0 w-px bg-border" />
            ) : null}
            <span className={stop.state === 'blocked' && retrying
              ? 'relative z-[1] flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-muted-foreground'
              : markerClass(stop.state)}
            >
              {stop.state === 'done' ? (
                <Icon name="check" className="size-3" />
              ) : stop.state === 'blocked' ? (
                <Icon name="error-warning" className="size-3" />
              ) : (
                stop.index ?? '·'
              )}
            </span>

            <div className="min-w-0 pb-4">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                <span
                  className={cn(
                    'typography-meta',
                    stop.state === 'blocked' && !retrying && 'font-medium text-[var(--status-error-text)]',
                    stop.state === 'blocked' && retrying && 'text-muted-foreground',
                    stop.state === 'current' && 'font-medium text-foreground',
                    stop.state === 'done' && 'text-muted-foreground',
                    stop.state === 'pending' && 'text-muted-foreground',
                  )}
                >
                  {labelOf(stop)}
                </span>
                {stop.state === 'done' ? <span className="sr-only">{t('gitlabRuns.phase.done')}</span> : null}
                {stop.state === 'current' ? <span className="sr-only">{t('gitlabRuns.caption.active')}</span> : null}
                {stop.state === 'pending' ? <span className="sr-only">{t('gitlabRuns.workbench.timeline.pending')}</span> : null}
                {stop.state === 'blocked' ? (
                  <span className={cn(
                    'typography-meta',
                    retrying ? 'text-muted-foreground' : 'text-[var(--status-error-text)]',
                  )}
                  >
                    {t(retrying ? 'gitlabRuns.workbench.autoRetrying' : 'gitlabRuns.caption.blocked')}
                  </span>
                ) : null}
                <span
                  className="ms-auto shrink-0 typography-meta tabular-nums text-muted-foreground"
                  title={fullTimeOf(stop.at)}
                >
                  {timelineTimeOf(stop.at)}
                </span>
              </div>

              {stop.sessions.length > 0 ? (
                <ol className="mt-2 space-y-1 border-s border-edge ps-3">
                  {stop.sessions.map(({ session, round }) => {
                    const removed = removedSessionIds.has(session.sessionId);
                    const removing = removingSessionIds.has(session.sessionId);
                    const title = titles.get(session.sessionId) ?? null;
                    // An automation session is auto-named after its first
                    // prompt, which is the phase itself; printing "Implementing"
                    // under the "Implementing" stop above it reads as a second
                    // state. The row keeps the title only when it says something
                    // the stop does not.
                    const name = title && title.trim().toLowerCase() !== labelOf(stop).trim().toLowerCase()
                      ? title
                      : null;
                    return (
                      <li
                        key={session.sessionId}
                        data-session-id={session.sessionId}
                        className={cn(
                          'flex flex-wrap items-center gap-x-2 gap-y-1 py-1 typography-meta',
                          removed && 'line-through text-muted-foreground',
                        )}
                      >
                        <span className="flex shrink-0" title={title ?? undefined}>
                          <Icon name="chat-3" className="size-3.5 text-muted-foreground" data-session-icon="" />
                        </span>
                        {round !== null ? (
                          <span className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 typography-micro text-muted-foreground">
                            {t('gitlabRuns.archive.round')} {round}
                          </span>
                        ) : null}
                        {name ? (
                          <span className="min-w-0 flex-1 truncate text-foreground" title={name}>{name}</span>
                        ) : (
                          // Keeps the clock and the actions on the far edge
                          // when there is no name to take the space.
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">{t('gitlabRuns.workbench.session')}</span>
                        )}
                        {session.at ? (
                          <span className="shrink-0 tabular-nums text-muted-foreground" title={fullTimeOf(session.at)}>
                            {timelineTimeOf(session.at)}
                          </span>
                        ) : null}
                        {session.sessionId === run.sessionId ? (
                          <SessionDot
                            status={run.sessionStatus}
                            label={t(run.sessionStatus === 'busy' ? 'gitlabRuns.session.busy' : 'gitlabRuns.session.idle')}
                          />
                        ) : null}
                        {removed ? (
                          <span className="shrink-0 text-muted-foreground">{t('gitlabRuns.archive.deleted')}</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="inline-flex min-h-9 shrink-0 items-center rounded px-1.5 text-foreground hover:bg-[var(--surface-elevated)] hover:underline md:min-h-6"
                              onClick={() => onOpenSession(session.sessionId, title)}
                            >
                              {t('gitlabRuns.archive.openSession')}
                            </button>
                            <button
                              type="button"
                              className="inline-flex min-h-9 shrink-0 items-center rounded px-1.5 text-muted-foreground hover:bg-[var(--surface-elevated)] hover:underline md:min-h-6"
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
                            {session.sessionId === run.sessionId ? null : (
                              <button
                                type="button"
                                className="inline-flex min-h-9 shrink-0 items-center rounded px-1.5 text-[var(--status-error-text)] hover:bg-[var(--surface-elevated)] hover:underline md:min-h-6"
                                aria-label={t('gitlabRuns.archive.deleteSession', { iid: run.iid })}
                                disabled={removing}
                                onClick={() => { void remove(run, session.sessionId); }}
                              >
                                {t('gitlabRuns.archive.delete.action')}
                              </button>
                            )}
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
