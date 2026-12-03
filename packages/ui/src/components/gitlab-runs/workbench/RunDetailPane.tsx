/**
 * One run in full: what it is, what is happening now, and what it produced.
 *
 * The fixed head and the Now block answer "is this mine to act on, and what do I
 * press". Everything the run produced is folded below, so an operator deciding
 * what to do is not first made to scroll a delivery report.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';
import { useUIStore } from '@/stores/useUIStore';

import { guideKey, type Run } from '../runModel';
import { useRunFiles } from '../useRunFiles';
import {
  actionsOf,
  formatDuration,
  intentLabelKey,
  isAutoRetrying,
  isRunAction,
  nextStepOf,
  stateOf,
  type RunIntent,
  type WorkbenchTab,
} from './runCopy';
import { RunReport } from './RunReport';
import { hasReportOf, reportSectionsOf } from './reportSections';
import { RunTimeline } from './RunTimeline';

const pillClass = (state: ReturnType<typeof stateOf>): string => cn(
  'rounded-full px-2 py-0.5 typography-meta',
  state === 'blocked' && 'bg-[var(--status-error-background)] text-[var(--status-error-text)]',
  state === 'waiting' && 'bg-[var(--status-warning-background)] text-[var(--status-warning-text)]',
  state === 'done' && 'bg-[var(--status-success-background)] text-[var(--status-success)]',
  state === 'active' && 'bg-[var(--status-info-background)] text-[var(--status-info-foreground)]',
);

export const RunDetailPane: React.FC<{
  run: Run;
  projectLabel: string;
  runs: readonly Run[];
  projects: readonly ProjectEntry[];
  tab: WorkbenchTab;
  onSelectTab: (tab: WorkbenchTab) => void;
  accountCount: number;
  now: number;
  stacked: boolean;
  onBack: () => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onBindAccount: () => void;
  onOpenSession: (sessionId: string, title?: string | null) => void;
  onOpenSettings: () => void;
  removedSessionIds: ReadonlySet<string>;
  onSessionRemoved: (sessionId: string) => void;
}> = ({
  run,
  projectLabel,
  runs,
  projects,
  tab,
  onSelectTab,
  accountCount,
  now,
  stacked,
  onBack,
  onIntent,
  onBindAccount,
  onOpenSession,
  removedSessionIds,
  onSessionRemoved,
}) => {
  const { t } = useI18n();
  const { files, loading } = useRunFiles(run);
  const state = stateOf(run);
  const retrying = isAutoRetrying(run);
  const plan = actionsOf(run);
  // Without a bound account every write would fail on the server; the pane asks
  // for one instead of drawing buttons that cannot work.
  const usable = (intent: RunIntent | null): intent is RunIntent => (
    intent !== null && (accountCount > 0 || !isRunAction(intent))
  );
  const primary = usable(plan.primary) ? plan.primary : null;
  const secondary = usable(plan.secondary) ? plan.secondary : null;
  const more = plan.more.filter(usable);
  const needsAccount = accountCount === 0
    && [plan.primary, plan.secondary, ...plan.more].some((intent) => intent !== null && isRunAction(intent));
  const ageAt = state === 'blocked' ? (run.updatedAt ?? run.since) : run.since;
  // The pill carries the state once; the line beside it only says how long.
  const age = formatDuration(ageAt, now);
  // The pill answers "where is it" in the same words at every phase: the four
  // states a person acts on, not the twelve phase names the ledger uses.
  const stateLabel: I18nKey = retrying
    ? 'gitlabRuns.workbench.autoRetrying' as I18nKey
    : state === 'waiting'
      ? 'gitlabRuns.caption.waiting' as I18nKey
      : state === 'blocked'
        ? 'gitlabRuns.caption.blocked' as I18nKey
        : state === 'active'
          ? 'gitlabRuns.caption.active' as I18nKey
          : 'gitlabRuns.phase.done' as I18nKey;
  const step = nextStepOf(run);
  const todoKey = state === 'waiting'
    ? 'gitlabRuns.workbench.todo.waiting' as const
    : state === 'active'
      ? 'gitlabRuns.workbench.todo.active' as const
      : state === 'done'
        ? 'gitlabRuns.workbench.todo.done' as const
        : (step?.key ?? guideKey(run.blockedReason));
  const sections = reportSectionsOf(run, files, loading);
  const hasReport = hasReportOf(sections);
  const kindKey = run.kind ? `gitlabRuns.kind.${run.kind}` as I18nKey : null;
  const recordPath = run.recordPath ?? null;
  const projectDirectory = run.projectDirectory ?? null;
  const hasNote = Boolean(recordPath && projectDirectory);
  const showsReport = state === 'done' || hasReport || hasNote;

  const intentButton = (intent: RunIntent, variant: 'default' | 'outline') => (
    <Button size="sm" variant={variant} onClick={() => onIntent(run, intent)}>
      {intent === 'open-issue' ? t(intentLabelKey(intent), { iid: run.iid }) : t(intentLabelKey(intent))}
    </Button>
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="border-b border-edge-muted px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          {stacked ? (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 typography-meta text-muted-foreground hover:bg-[var(--surface-elevated)] hover:text-foreground"
            >
              <Icon name="arrow-left" className="size-3.5" />
              {t('gitlabRuns.workbench.back')}
            </button>
          ) : null}
          <h2 className="min-w-0 flex-1 truncate typography-ui-label font-medium" title={run.title ?? run.key}>
            {run.title ?? run.key}
          </h2>
          <span className={retrying
            ? 'rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground'
            : pillClass(state)}
          >
            {t(stateLabel)}
            {run.triageVerdict === 'not-an-issue' || run.blockedReason === 'not-an-issue' || run.outcome === 'not-an-issue'
              ? ` · ${t('gitlabRuns.workbench.conclusion.notAnIssue')}`
              : null}
          </span>
          <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">{age}</span>
        </div>

        {state === 'done' && tab === 'workbench' ? (
          <button
            type="button"
            onClick={() => onSelectTab('history')}
            className="mt-2 rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground hover:text-foreground"
          >
            {t('gitlabRuns.workbench.movedToHistory')}
          </button>
        ) : null}
        {state !== 'done' && tab === 'history' ? (
          <button
            type="button"
            onClick={() => onSelectTab('workbench')}
            className="mt-2 rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground hover:text-foreground"
          >
            {t('gitlabRuns.workbench.notInList')}
          </button>
        ) : null}

        {/* Where the run lives: its number and project, the issue it serves and
            the merge request it opened. The delivery note is an output, so it
            sits with the report instead of in this identity row. */}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 typography-meta text-muted-foreground">
          {run.issueUrl ? (
            <a href={run.issueUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[var(--primary-text)] hover:underline">
              {t('gitlabRuns.action.issue', { iid: run.iid })}
            </a>
          ) : (
            <span className="shrink-0 tabular-nums">#{run.iid}</span>
          )}
          {kindKey ? (
            <span className="shrink-0 rounded-full bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[11px]">
              {/* SAFETY: `kind` is a ledger enum with one dictionary entry each. */}
              {t(kindKey)}
            </span>
          ) : null}
          <span className="min-w-0 max-w-40 truncate" title={projectLabel}>{projectLabel}</span>
          {run.mrUrl ? (
            <a href={run.mrUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[var(--primary-text)] hover:underline">
              MR !{run.mrIid}
            </a>
          ) : null}
          {run.branch ? (
            <span className="ms-auto flex min-w-0 max-w-full items-center gap-1" title={run.branch}>
              <Icon name="git-branch" className="size-3.5 shrink-0" />
              <code className="truncate text-[11px]">{run.branch}</code>
            </span>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <section className="rounded-lg bg-[var(--surface-subtle)] px-4 py-4">
          <h3 className="typography-ui-label font-medium">{t('gitlabRuns.workbench.now')}</h3>
          <p className={cn(
            'mt-2 typography-meta',
            state === 'blocked' && !retrying ? 'text-[var(--status-error-text)]' : 'text-foreground',
          )}
          >
            {t(todoKey)}
          </p>
          {state === 'blocked' && run.lastError ? (
            <p className="mt-1 break-words typography-meta text-muted-foreground">{run.lastError}</p>
          ) : null}
          {needsAccount || primary || secondary || more.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {needsAccount ? (
                <Button size="sm" variant="outline" onClick={onBindAccount}>
                  {t('gitlabRuns.workbench.bindAccount')}
                </Button>
              ) : null}
              {primary ? intentButton(primary, 'default') : null}
              {secondary ? intentButton(secondary, 'outline') : null}
              {more.length > 0 ? (
                <details className="relative">
                  <summary className="cursor-pointer list-none rounded-md px-2 py-1 typography-meta text-muted-foreground hover:bg-[var(--surface-elevated)]">
                    {t('gitlabRuns.workbench.more')}
                  </summary>
                  <div className="absolute start-0 z-10 mt-1 min-w-32 rounded-lg border border-edge bg-[var(--surface-elevated)] p-1 shadow-lg">
                    {more.map((intent) => (
                      <button
                        key={intent}
                        type="button"
                        className="block w-full rounded px-2 py-1 text-start typography-meta text-foreground hover:bg-[var(--surface-subtle)]"
                        onClick={() => onIntent(run, intent)}
                      >
                        {t(intentLabelKey(intent))}
                      </button>
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}
        </section>

        <section className="mt-4 rounded-lg bg-[var(--surface-subtle)] px-4 py-4">
          <RunTimeline
            run={run}
            runs={runs}
            projects={projects}
            removedSessionIds={removedSessionIds}
            onSessionRemoved={onSessionRemoved}
            onOpenSession={onOpenSession}
          />
        </section>

        {showsReport ? (
          <div className="relative mt-4 rounded-lg bg-[var(--surface-subtle)]">
            {recordPath && projectDirectory ? (
              <button
                type="button"
                onClick={() => useUIStore.getState().openContextFile(projectDirectory, recordPath)}
                className="absolute end-4 top-4 z-[1] rounded px-1.5 py-0.5 typography-meta text-[var(--primary-text)] hover:underline"
              >
                {t('gitlabRuns.detail.deliveryRecord')}
              </button>
            ) : null}
            <details open={state === 'done'} className="px-4 py-4">
              <summary className={cn(
                'cursor-pointer typography-ui-label font-medium',
                // Keep the summary text clear of the note action beside it.
                recordPath && projectDirectory && 'pe-24',
              )}
              >
                {t('gitlabRuns.workbench.report')}
              </summary>
              <div className="mt-3">
                <RunReport run={run} files={files} filesLoading={loading} onOpenSession={onOpenSession} />
              </div>
            </details>
          </div>
        ) : null}
      </div>
    </div>
  );
};
