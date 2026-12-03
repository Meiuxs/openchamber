/**
 * Every automation session, listed the way the sidebar lists a person's own
 * sessions: grouped by project, one row per session, the whole row opens it.
 *
 * These sessions are hidden from the main session list, so this is the only
 * place one can be found by itself. The row keeps the sidebar's shape — title,
 * a quiet second line, the age on the right — and puts rename, the run and
 * delete behind one menu instead of three buttons competing with the title.
 */
import * as React from 'react';

import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';

import { phaseLabelKey, projectLabelOf, type Phase, type Run } from '../runModel';
import { SessionDot } from '../SessionDot';
import { formatDuration } from './runCopy';
import { SessionRenameDialog, type RenameTarget } from './SessionRenameDialog';
import { archiveSessionRequests, sessionArchiveOf, hasArchivedSessions, type ArchiveSession } from './sessionArchive';
import { useRemoveAutomationSession } from './useRemoveAutomationSession';
import { useSessionTitles } from './useSessionTitles';

export const SessionsTab: React.FC<{
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  /** What the workbench search box holds; session titles take part once read. */
  query: string;
  now: number;
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onOpenRun: (runKey: string) => void;
}> = ({ runs, projects, query, now, removedSessionIds, onSessionRemoved, onOpenSession, onOpenRun }) => {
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

  const stageLabel = (stage: string | null): string => (stage
    // SAFETY: a known stage comes from the rail, which lists phases.
    ? t(phaseLabelKey(stage as Phase))
    : t('gitlabRuns.workbench.sessions'));

  const needle = query.trim().toLowerCase();
  const matches = (row: ArchiveSession): boolean => {
    if (!needle) return true;
    const title = titles.get(row.session.sessionId) ?? null;
    return [title, row.run.title, `#${row.run.iid}`, stageLabel(row.stage)]
      .some((value) => (value ?? '').toLowerCase().includes(needle));
  };
  const rowsOf = (project: (typeof projectsWithSessions)[number]) => project.runs
    .flatMap((entry) => entry.sessions)
    .filter(matches);
  const shown = projectsWithSessions
    .map((project) => ({ ...project, rows: rowsOf(project) }))
    .filter((project) => project.rows.length > 0);

  if (!hasArchivedSessions(runs)) {
    return (
      <div className="mx-4 mt-8 rounded-lg px-4 py-6">
        <p className="typography-ui-label font-medium">{t('gitlabRuns.archive.empty.title')}</p>
        <p className="mt-1 typography-meta text-muted-foreground">{t('gitlabRuns.archive.empty.description')}</p>
      </div>
    );
  }

  if (shown.length === 0) {
    return <p className="px-3 py-6 typography-meta text-muted-foreground">{t('gitlabRuns.filter.empty')}</p>;
  }

  return (
    <div className="divide-y divide-edge-muted/60">
      {shown.map((project) => (
        <section
          key={project.id ?? 'other'}
          data-archive-project={project.id ?? 'other'}
          className="px-3 pb-2"
        >
          <div className="sticky top-0 z-[1] flex items-baseline gap-2 bg-[var(--surface-subtle)] py-1">
            <h3 className="min-w-0 flex-1 truncate typography-ui-label font-medium">{project.label}</h3>
            <span className="shrink-0 typography-meta text-muted-foreground">
              {t('gitlabRuns.archive.sessionsCount', { count: project.rows.length })}
            </span>
          </div>

          <ol>
            {project.rows.map(({ run, session, stage, round }) => {
              const removed = removedSessionIds.has(session.sessionId);
              const removing = removingSessionIds.has(session.sessionId);
              const title = titles.get(session.sessionId) ?? null;
              const kindKey = run.kind ? `gitlabRuns.kind.${run.kind}` as I18nKey : null;
              const stopLabel = stage ? stageLabel(stage) : null;
              const rowTitle = title ?? stopLabel ?? run.title ?? run.key;
              const subtitle = [
                `#${run.iid}`,
                kindKey ? t(kindKey) : null,
                run.title ?? run.key,
                stopLabel,
                round !== null ? `${t('gitlabRuns.archive.round')} ${round}` : null,
                removed ? t('gitlabRuns.archive.deleted') : null,
              ].filter((part): part is string => Boolean(part));

              return (
                <li
                  key={session.sessionId}
                  data-archive-session={session.sessionId}
                  data-archive-run={run.key}
                  className={cn('flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--surface-subtle)]', removed && 'opacity-60')}
                >
                  <span className="mt-1.5 flex size-1.5 shrink-0 items-center justify-center">
                    {session.sessionId === run.sessionId ? <SessionDot status={run.sessionStatus} /> : null}
                  </span>

                  {removed ? (
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block truncate typography-ui-label font-medium text-muted-foreground line-through">
                        {rowTitle}
                      </span>
                      <span className="block truncate typography-meta text-muted-foreground">{subtitle.join(' · ')}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-open-session={session.sessionId}
                      onClick={() => onOpenSession(run, session.sessionId)}
                      className="min-w-0 flex-1 text-start"
                    >
                      <span className="block truncate typography-ui-label font-medium text-foreground">
                        {rowTitle}
                      </span>
                      <span className="block truncate typography-meta text-muted-foreground">{subtitle.join(' · ')}</span>
                    </button>
                  )}

                  <span className="mt-0.5 shrink-0 typography-meta tabular-nums text-muted-foreground">
                    {session.at ? formatDuration(session.at, now) : ''}
                  </span>

                  <details className="relative mt-0.5 shrink-0">
                    <summary
                      aria-label={t('gitlabRuns.workbench.more')}
                      className="cursor-pointer list-none rounded px-1 typography-ui-label leading-none text-muted-foreground hover:text-foreground"
                    >
                      ⋯
                    </summary>
                    <div className="absolute end-0 z-10 mt-1 flex min-w-32 flex-col rounded-lg border border-edge bg-[var(--surface-elevated)] p-1 shadow-lg">
                      {removed ? null : (
                        <button
                          type="button"
                          className="rounded px-2 py-1 text-start typography-meta text-foreground hover:bg-[var(--surface-subtle)]"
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
                      )}
                      <button
                        type="button"
                        className="rounded px-2 py-1 text-start typography-meta text-foreground hover:bg-[var(--surface-subtle)]"
                        onClick={() => onOpenRun(run.key)}
                      >
                        {t('gitlabRuns.archive.viewRun')}
                      </button>
                      {removed ? null : (
                        <button
                          type="button"
                          className="rounded px-2 py-1 text-start typography-meta text-[var(--status-error-text)] hover:bg-[var(--surface-subtle)]"
                          aria-label={t('gitlabRuns.archive.deleteSession', { iid: run.iid })}
                          disabled={removing}
                          onClick={() => { void remove(run, session.sessionId); }}
                        >
                          {t('gitlabRuns.archive.delete.action')}
                        </button>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <SessionRenameDialog target={renaming} onClose={() => setRenaming(null)} />
      {dialog}
    </div>
  );
};
