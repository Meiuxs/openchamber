/**
 * The automation sessions archive: every session an automation opened, under
 * the project and run that own it.
 *
 * These sessions are hidden from the main sidebar, so this is the only place a
 * person can find one by itself. Each row shows the stop the session served and
 * its title, and offers the two things the main list cannot: open it (with the
 * run's workspace as the hint) and rename it.
 */
import * as React from 'react';

import { useI18n } from '@/lib/i18n';
import type { ProjectEntry } from '@/lib/api/types';

import { clockOf, phaseLabelKey, projectLabelOf, type Phase, type Run } from '../runModel';
import { SessionRenameDialog, type RenameTarget } from './SessionRenameDialog';
import { archiveSessionRequests, sessionArchiveOf, hasArchivedSessions } from './sessionArchive';
import { useRemoveAutomationSession } from './useRemoveAutomationSession';
import { useSessionTitles } from './useSessionTitles';

export const SessionsTab: React.FC<{
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onOpenRun: (runKey: string) => void;
}> = ({ runs, projects, removedSessionIds, onSessionRemoved, onOpenSession, onOpenRun }) => {
  const { t } = useI18n();
  const { removingSessionIds, remove, dialog } = useRemoveAutomationSession({
    runs,
    projects,
    removedSessionIds,
    onSessionRemoved,
  });
  const [renaming, setRenaming] = React.useState<RenameTarget | null>(null);

  const labelOf = React.useCallback(
    (run: Run) => projectLabelOf(projects.find((entry) => entry.id === run.projectEntryId)),
    [projects],
  );
  const projectsWithSessions = React.useMemo(
    () => sessionArchiveOf(runs, labelOf).map((project) => ({
      ...project,
      label: project.label || t('gitlabRuns.archive.otherProject'),
    })),
    [labelOf, runs, t],
  );
  const titleRequests = React.useMemo(
    () => archiveSessionRequests(projectsWithSessions),
    [projectsWithSessions],
  );
  const titles = useSessionTitles(titleRequests);

  if (!hasArchivedSessions(runs)) {
    return (
      <div className="mx-4 mt-8 rounded-lg px-4 py-6">
        <p className="typography-ui-label font-medium">{t('gitlabRuns.archive.empty.title')}</p>
        <p className="mt-1 typography-meta text-muted-foreground">{t('gitlabRuns.archive.empty.description')}</p>
      </div>
    );
  }

  return (
    <div className="divide-y divide-edge-muted/60">
      {projectsWithSessions.map((project) => (
        <section
          key={project.id ?? 'other'}
          data-archive-project={project.id ?? 'other'}
          className="px-3 py-2"
        >
          <div className="sticky top-0 z-[1] flex items-baseline gap-2 bg-[var(--surface-subtle)] py-1">
            <h3 className="min-w-0 flex-1 truncate typography-ui-label font-medium">{project.label}</h3>
            <span className="shrink-0 typography-meta text-muted-foreground">
              {t('gitlabRuns.archive.sessionsCount', { count: project.sessionCount })}
            </span>
          </div>
          <ol className="mt-1 space-y-1.5">
            {project.runs.map(({ run, sessions }) => (
              <li
                key={run.key}
                data-archive-run={run.key}
                className="overflow-hidden rounded-md border border-edge-muted/60"
              >
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 bg-[var(--surface-elevated)]/60 px-2.5 py-1">
                  <span className="min-w-0 flex-1 truncate typography-meta font-medium text-foreground" title={run.title ?? run.key}>
                    {run.title ?? run.key}
                  </span>
                  <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">#{run.iid}</span>
                  <span className="shrink-0 typography-meta text-muted-foreground">
                    {t('gitlabRuns.archive.sessionsCount', { count: sessions.length })}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 typography-meta text-[var(--primary-text)] hover:underline"
                    onClick={() => onOpenRun(run.key)}
                  >
                    {t('gitlabRuns.archive.viewRun')}
                  </button>
                </div>
                <ol className="divide-y divide-edge-muted/50">
                  {sessions.map(({ session, stage, number, round }) => {
                    const removed = removedSessionIds.has(session.sessionId);
                    const removing = removingSessionIds.has(session.sessionId);
                    const title = titles.get(session.sessionId) ?? null;
                    return (
                      <li
                        key={session.sessionId}
                        data-archive-session={session.sessionId}
                        className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 typography-meta${removed ? ' line-through text-muted-foreground' : ''}`}
                      >
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          <span className="tabular-nums">{number ?? '·'}</span>
                          <span>
                            {stage
                              // SAFETY: a known stage comes from the rail, which lists phases.
                              ? t(phaseLabelKey(stage as Phase))
                              : t('gitlabRuns.workbench.sessions')}
                          </span>
                        </span>
                        {round !== null ? (
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {t('gitlabRuns.archive.round')} {round}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-foreground" title={title ?? undefined}>
                          {title ?? (stage
                            // SAFETY: same rail-stage guarantee as above.
                            ? t(phaseLabelKey(stage as Phase))
                            : session.sessionId)}
                        </span>
                        {session.at ? <span className="shrink-0 tabular-nums text-muted-foreground">{clockOf(session.at)}</span> : null}
                        {removed ? (
                          <span className="shrink-0 text-muted-foreground">{t('gitlabRuns.archive.deleted')}</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="shrink-0 text-foreground hover:underline"
                              onClick={() => onOpenSession(run, session.sessionId)}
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
            ))}
          </ol>
        </section>
      ))}
      <SessionRenameDialog target={renaming} onClose={() => setRenaming(null)} />
      {dialog}
    </div>
  );
};
