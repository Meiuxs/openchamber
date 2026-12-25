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
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MOBILE_HEADER_BUTTON_CLASS, MOBILE_HEADER_CLASS, MOBILE_HEADER_TITLE_CLASS } from '@/components/ui/mobileHeader';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { ProjectEntry } from '@/lib/api/types';
import { useUIStore } from '@/stores/useUIStore';

import { guideKey, isKnownPhase, phaseLabelKey, type Run } from '../runModel';
import { useRunFiles } from '../useRunFiles';
import {
  actionsOf,
  blockedDetailOf,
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
import { RunReviewPlan } from './RunReviewPlan';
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
  automationEnabled: boolean | null;
  now: number;
  stacked: boolean;
  initialScrollTop: number;
  onScroll: (top: number) => void;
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
  automationEnabled,
  now,
  stacked,
  initialScrollTop,
  onScroll,
  onBack,
  onIntent,
  onBindAccount,
  onOpenSession,
  onOpenSettings,
  removedSessionIds,
  onSessionRemoved,
}) => {
  const { t } = useI18n();
  const { files, loading } = useRunFiles(run);
  const state = stateOf(run);
  const retrying = isAutoRetrying(run);
  const detail = blockedDetailOf(run);
  const [reportOverride, setReportOverride] = React.useState<boolean | null>(null);
  const reportOpen = reportOverride ?? state === 'done';
  const [copiedBranch, setCopiedBranch] = React.useState(false);
  const focusedRunRef = React.useRef<string | null>(null);
  const scrolledRunRef = React.useRef<string | null>(null);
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
  const currentPhase = state === 'active' && isKnownPhase(run.phase)
    ? t(phaseLabelKey(run.phase))
    : null;
  const step = nextStepOf(run);
  const todoKey = state === 'waiting'
    ? 'gitlabRuns.workbench.todo.waiting' as const
    : state === 'active'
      ? 'gitlabRuns.workbench.todo.active' as const
      : state === 'done'
        ? 'gitlabRuns.workbench.todo.done' as const
        : (detail?.hintKey ?? step?.key ?? guideKey(run.blockedReason));
  const sections = reportSectionsOf(run, files, loading);
  const hasReport = hasReportOf(sections);
  const kindKey = run.kind ? `gitlabRuns.kind.${run.kind}` as I18nKey : null;
  const recordPath = run.recordPath ?? null;
  const projectDirectory = run.projectDirectory ?? null;
  const hasNote = Boolean(recordPath && projectDirectory);
  const showsReport = state === 'done' || hasReport || hasNote;

  const backButtonRef = React.useCallback((node: HTMLButtonElement | null) => {
    if (!node || !stacked || focusedRunRef.current === run.key) return;
    focusedRunRef.current = run.key;
    node.focus();
  }, [run.key, stacked]);

  const scrollContainerRef = React.useCallback((node: HTMLDivElement | null) => {
    if (!node || scrolledRunRef.current === run.key) return;
    scrolledRunRef.current = run.key;
    node.scrollTop = initialScrollTop;
  }, [initialScrollTop, run.key]);

  const intentButton = (intent: RunIntent, variant: 'default' | 'outline') => (
    <Button size="sm" variant={variant} className="h-9 md:h-7" onClick={() => onIntent(run, intent)}>
      {intent === 'open-issue' ? t(intentLabelKey(intent), { iid: run.iid }) : t(intentLabelKey(intent))}
    </Button>
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {stacked ? (
        <div className={cn(MOBILE_HEADER_CLASS, 'border-b border-edge-muted')}>
          <button
            ref={backButtonRef}
            type="button"
            onClick={onBack}
            className={MOBILE_HEADER_BUTTON_CLASS}
            aria-label={t('gitlabRuns.workbench.back')}
          >
            <Icon name="arrow-left" className="size-4" />
          </button>
          <h2 className={cn(MOBILE_HEADER_TITLE_CLASS, 'min-w-0 flex-1 truncate')} title={run.title ?? run.key}>
            {run.title ?? run.key}
          </h2>
        </div>
      ) : null}
      <div className={cn('border-b border-edge-muted px-4', stacked ? 'py-2' : 'py-4')}>
        <div className="flex flex-wrap items-center gap-2">
          {!stacked ? (
            <h2 className="min-w-0 flex-1 truncate typography-ui-label font-medium" title={run.title ?? run.key}>
              {run.title ?? run.key}
            </h2>
          ) : null}
          <span className={retrying
            ? 'rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground'
            : pillClass(state)}
          >
            {t(stateLabel)}
            {run.triageVerdict === 'not-an-issue' || run.blockedReason === 'not-an-issue' || run.outcome === 'not-an-issue'
              ? ` · ${t('gitlabRuns.workbench.conclusion.notAnIssue')}`
              : null}
          </span>
          {currentPhase ? <span className="typography-meta text-muted-foreground">{currentPhase}</span> : null}
          <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">{age}</span>
        </div>

        {state === 'done' && tab === 'workbench' ? (
          <button
            type="button"
            onClick={() => onSelectTab('history')}
            className="mt-2 inline-flex min-h-9 items-center rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground hover:text-foreground md:min-h-0"
          >
            {t('gitlabRuns.workbench.movedToHistory')}
          </button>
        ) : null}
        {state !== 'done' && tab === 'history' ? (
          <button
            type="button"
            onClick={() => onSelectTab('workbench')}
            className="mt-2 inline-flex min-h-9 items-center rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 typography-meta text-muted-foreground hover:text-foreground md:min-h-0"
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
            <span className="shrink-0 rounded-full bg-[var(--surface-elevated)] px-1.5 py-0.5 typography-micro">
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
            <button
              type="button"
              className="ms-auto flex min-h-9 min-w-0 max-w-full items-center gap-1 rounded px-1 py-0.5 text-start hover:bg-[var(--surface-elevated)] md:min-h-0"
              title={run.branch}
              aria-label={t('gitlabRuns.workbench.copyBranch')}
              onMouseLeave={() => setCopiedBranch(false)}
              onClick={() => {
                void copyTextToClipboard(run.branch ?? '').then((result) => {
                  if (!result.ok) return;
                  setCopiedBranch(true);
                });
              }}
            >
              <Icon name="git-branch" className="size-3.5 shrink-0" />
              <code className="truncate typography-micro">{run.branch}</code>
              <Icon name={copiedBranch ? 'check' : 'file-copy'} className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ) : null}
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {automationEnabled === false ? (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--status-warning-background)] px-3 py-2">
            <span className="typography-meta text-[var(--status-warning-text)]">
              {t('gitlabRuns.workbench.automationOff')}
            </span>
            <button type="button" className="typography-meta text-[var(--primary-text)] hover:underline" onClick={onOpenSettings}>
              {t('gitlabRuns.workbench.openSettings')}
            </button>
          </div>
        ) : null}
        <section className="rounded-lg bg-[var(--surface-subtle)] px-4 py-4">
          <h3 className="typography-ui-label font-medium">{t('gitlabRuns.workbench.now')}</h3>
          <p className={cn(
            'mt-2 typography-meta',
            state === 'blocked' && !retrying ? 'text-[var(--status-error-text)]' : 'text-foreground',
          )}
          >
            {t(todoKey)}
          </p>
          {state === 'blocked' && detail?.raw ? (
            <details className="mt-2">
              <DisclosureSummary className="typography-meta text-muted-foreground">
                {t('gitlabRuns.workbench.technicalDetail')}
              </DisclosureSummary>
              <p className="mt-1 break-words typography-meta text-muted-foreground">{detail.raw}</p>
            </details>
          ) : null}
          {needsAccount || primary || secondary || more.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {needsAccount ? (
                <Button size="sm" variant="outline" className="h-9 md:h-7" onClick={onBindAccount}>
                  {t('gitlabRuns.workbench.bindAccount')}
                </Button>
              ) : null}
              {primary ? intentButton(primary, 'default') : null}
              {secondary ? intentButton(secondary, 'outline') : null}
              {more.length > 0 ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost" className="h-9 md:h-7">
                      {t('gitlabRuns.workbench.more')}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {more.map((intent) => (
                      <DropdownMenuItem key={intent} onSelect={() => onIntent(run, intent)}>
                        {t(intentLabelKey(intent))}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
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

        <RunReviewPlan run={run} />

        {showsReport ? (
          <div className="mt-4 rounded-lg bg-[var(--surface-subtle)] px-4 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex min-h-9 items-center gap-1.5 typography-ui-label font-medium md:min-h-0"
                aria-expanded={reportOpen}
                onClick={() => setReportOverride(!reportOpen)}
              >
                <Icon name={reportOpen ? 'arrow-down-s' : 'arrow-right-s'} className="size-4 text-muted-foreground" />
                {t('gitlabRuns.workbench.report')}
              </button>
              {recordPath && projectDirectory ? (
                <button
                  type="button"
                  onClick={() => useUIStore.getState().openContextFile(projectDirectory, recordPath)}
                  className="ms-auto inline-flex min-h-9 shrink-0 items-center rounded px-1.5 py-0.5 typography-meta text-[var(--primary-text)] hover:underline md:min-h-0"
                >
                  {t('gitlabRuns.detail.deliveryRecord')}
                </button>
              ) : null}
            </div>
            {reportOpen ? (
              <div className="mt-3">
                <RunReport run={run} files={files} filesLoading={loading} onOpenSession={onOpenSession} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};
