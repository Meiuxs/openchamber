/**
 * The runs that have finished, with the conclusion the ledger can prove.
 *
 * History answers "what happened", not "what do I press": a row carries the
 * outcome, when it ended, and the links that let a person read the rest. A
 * merge state is never claimed, because the ledger does not record one.
 */
import * as React from 'react';

import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import type { ProjectEntry } from '@/lib/api/types';

import { projectLabelOf, type Run } from '../runModel';
import {
  ageKeyOf,
  completionAt,
  conclusionOf,
  filterHistory,
  formatDuration,
  type HistoryFilter,
  type RunConclusion,
} from './runCopy';

const conclusionKey = (conclusion: RunConclusion): I18nKey => {
  switch (conclusion) {
    case 'not-an-issue': return 'gitlabRuns.workbench.conclusion.notAnIssue' as I18nKey;
    case 'issue-closed': return 'gitlabRuns.workbench.conclusion.issueClosed' as I18nKey;
    case 'mr-opened': return 'gitlabRuns.workbench.conclusion.mrOpened' as I18nKey;
    case 'no-mr': return 'gitlabRuns.workbench.conclusion.noMr' as I18nKey;
  }
};

const FILTERS: readonly { id: HistoryFilter; label: I18nKey }[] = [
  { id: 'all', label: 'gitlabRuns.filter.all' as I18nKey },
  { id: 'not-an-issue', label: 'gitlabRuns.workbench.conclusion.notAnIssue' as I18nKey },
  { id: 'has-mr', label: 'gitlabRuns.workbench.filter.hasMr' as I18nKey },
  { id: 'no-mr', label: 'gitlabRuns.workbench.conclusion.noMr' as I18nKey },
];

export const HistoryTab: React.FC<{
  /** Already searched and project-filtered; finished runs are picked from here. */
  runs: readonly Run[];
  showProject: boolean;
  selectedKey: string | null;
  projects: readonly ProjectEntry[];
  /** Session titles a search matched, so a row can say why it is here. */
  matchedSessionOf?: ReadonlyMap<string, string>;
  onSelect: (key: string) => void;
}> = ({ runs, showProject, selectedKey, projects, matchedSessionOf, onSelect }) => {
  const { t } = useI18n();
  const now = useDurationTickerNow(true);
  const [filter, setFilter] = React.useState<HistoryFilter>('all');
  const visible = filterHistory(runs, filter);

  return (
    <div className="px-1 pb-8">
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-2">
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={filter === entry.id}
            onClick={() => setFilter(entry.id)}
            className={cn(
              'rounded-full px-2.5 py-1 typography-meta',
              filter === entry.id
                ? 'bg-[var(--surface-elevated)] font-medium text-foreground'
                : 'text-muted-foreground hover:bg-[var(--surface-subtle)]',
            )}
          >
            {t(entry.label)}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="px-3 py-6 typography-meta text-muted-foreground">{t('gitlabRuns.workbench.empty.history')}</p>
      ) : (
        <div className="space-y-0.5">
          {visible.map((run) => {
            const conclusion = conclusionOf(run);
            const project = projects.find((entry) => entry.id === run.projectEntryId);
            const matchedSession = matchedSessionOf?.get(run.key) ?? null;
            const recordPath = run.recordPath ?? null;
            const projectDirectory = run.projectDirectory ?? null;
            return (
              <div
                key={run.key}
                role="button"
                tabIndex={0}
                aria-current={selectedKey === run.key ? 'true' : undefined}
                onClick={() => onSelect(run.key)}
                onKeyDown={(event) => {
                  // The links and the note inside the row are interactive on
                  // their own; a key pressed on them must not select the row.
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelect(run.key);
                  }
                }}
                style={selectedKey === run.key ? { boxShadow: 'inset 2px 0 0 var(--status-success)' } : undefined}
                className={cn(
                  'flex w-full cursor-pointer flex-col gap-1 rounded-md px-3 py-2 text-start hover:bg-[var(--surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                  selectedKey === run.key && 'bg-[var(--surface-subtle)]',
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">#{run.iid}</span>
                  <span className="truncate typography-ui-label font-medium text-foreground" title={run.title ?? run.key}>
                    {run.title ?? run.key}
                  </span>
                  {showProject && project ? (
                    <span className="ms-auto shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 typography-meta text-muted-foreground">
                      {projectLabelOf(project)}
                    </span>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 ps-4 typography-meta text-muted-foreground">
                  <span className="rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 text-foreground">
                    {t(conclusionKey(conclusion))}
                  </span>
                  <span>{t(ageKeyOf('done'), { duration: formatDuration(completionAt(run), now) })}</span>
                  {matchedSession ? (
                    <span className="min-w-0 truncate" title={matchedSession}>
                      {t('gitlabRuns.filter.sessionMatch', { title: matchedSession })}
                    </span>
                  ) : null}
                  {run.mrUrl ? (
                    <a
                      href={run.mrUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--primary-text)] hover:underline"
                      onClick={(event) => event.stopPropagation()}
                    >
                      MR !{run.mrIid}
                    </a>
                  ) : null}
                  {recordPath && projectDirectory ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        useUIStore.getState().openContextFile(projectDirectory, recordPath);
                      }}
                      className="text-[var(--primary-text)] hover:underline"
                    >
                      {t('gitlabRuns.detail.deliveryRecord')}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
