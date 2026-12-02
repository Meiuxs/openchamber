/**
 * One run as the person on duty reads it: what it is, where it stands, and the
 * one thing they can do about it.
 *
 * Three lines at most. The row never carries the full rail or the session
 * trail — those belong to the detail pane — so a list of twenty runs stays
 * scannable and the row that needs a decision stands out.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { phaseLabelKey, type Phase, type Run, type RunAction } from '../runModel';
import { SessionDot } from '../RunRail';
import {
  actionsOf,
  ageKeyOf,
  formatDuration,
  isAutoRetrying,
  nextStepOf,
  type RunIntent,
  type RunState,
} from './runCopy';

const RUN_ACTIONS: readonly RunIntent[] = ['cancel', 'reset', 'approve', 'reject', 'take'];
const isRunAction = (intent: RunIntent): intent is RunAction => (RUN_ACTIONS as readonly string[]).includes(intent);

const intentLabelKey = (intent: RunIntent): I18nKey => {
  switch (intent) {
    case 'approve': return 'gitlabRuns.action.approve' as I18nKey;
    case 'reject': return 'gitlabRuns.action.reject' as I18nKey;
    case 'take': return 'gitlabRuns.action.takeOver' as I18nKey;
    case 'reset': return 'gitlabRuns.action.reset' as I18nKey;
    case 'cancel': return 'gitlabRuns.action.cancelRun' as I18nKey;
    case 'open-issue': return 'gitlabRuns.action.issue' as I18nKey;
    case 'view-comments': return 'gitlabRuns.workbench.action.viewComments' as I18nKey;
  }
};

const captionKey = (state: RunState): I18nKey => {
  switch (state) {
    case 'waiting': return 'gitlabRuns.caption.waiting' as I18nKey;
    case 'blocked': return 'gitlabRuns.caption.blocked' as I18nKey;
    case 'active': return 'gitlabRuns.caption.active' as I18nKey;
    case 'done': return 'gitlabRuns.phase.done' as I18nKey;
  }
};

export const RunRow: React.FC<{
  run: Run;
  state: RunState;
  now: number;
  selected: boolean;
  showProject: boolean;
  projectLabel: string;
  accountCount: number;
  onSelect: () => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onBindAccount: () => void;
}> = ({ run, state, now, selected, showProject, projectLabel, accountCount, onSelect, onIntent, onOpenSession, onBindAccount }) => {
  const { t } = useI18n();
  // SAFETY: the ledger only fills `phase` with a phase name (or `blocked`).
  const phase = run.phase as Phase;
  const plan = actionsOf(run);
  // Without a bound account every write would fail on the server; the row says
  // so once and leaves the links that do not write anything.
  const usable = (intent: RunIntent | null): intent is RunIntent => (
    intent !== null && (accountCount > 0 || !isRunAction(intent))
  );
  const primary = usable(plan.primary) ? plan.primary : null;
  const secondary = usable(plan.secondary) ? plan.secondary : null;
  const more = plan.more.filter(usable);
  const needsAccount = accountCount === 0
    && [plan.primary, plan.secondary, ...plan.more].some((intent) => intent !== null && isRunAction(intent));
  const step = nextStepOf(run);
  const ageAt = state === 'blocked' ? (run.updatedAt ?? run.since) : run.since;
  const age = t(ageKeyOf(state), { duration: formatDuration(ageAt, now) });
  const sessionId = run.sessionId;
  const dot = isAutoRetrying(run)
    ? 'bg-muted-foreground'
    : state === 'waiting'
      ? 'bg-[var(--status-warning-text)]'
      : state === 'blocked'
        ? 'bg-[var(--status-error-text)]'
        : state === 'done'
          ? 'bg-[var(--status-success)]'
          : 'bg-[var(--status-info)]';
  const stop = (event: React.MouseEvent) => event.stopPropagation();
  const intentButton = (intent: RunIntent, variant: 'default' | 'outline') => (
    <Button
      size="sm"
      variant={variant}
      onClick={(event) => {
        event.stopPropagation();
        onIntent(run, intent);
      }}
    >
      {intent === 'open-issue' ? t(intentLabelKey(intent), { iid: run.iid }) : t(intentLabelKey(intent))}
    </Button>
  );

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        'flex w-full cursor-pointer flex-col gap-1 rounded-lg px-3 py-2.5 text-start hover:bg-[var(--surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        selected && 'bg-[var(--surface-subtle)]',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
        <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">#{run.iid}</span>
        {run.kind ? (
          <span className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 typography-meta text-muted-foreground">
            {/* SAFETY: `kind` is a ledger enum with one dictionary entry each. */}
            {t(`gitlabRuns.kind.${run.kind}` as I18nKey)}
          </span>
        ) : null}
        <span className="truncate typography-ui-label font-medium text-foreground">{run.title ?? run.key}</span>
        {showProject && projectLabel ? (
          <span
            className="ms-auto shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 typography-meta text-muted-foreground"
            title={run.origin}
          >
            {projectLabel}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 ps-4 typography-meta text-muted-foreground">
        <span
          className={cn(
            'font-medium',
            state === 'blocked' && 'text-[var(--status-error-text)]',
            state === 'waiting' && 'text-[var(--status-warning-text)]',
          )}
        >
          {t(captionKey(state))}
        </span>
        <span>{t(phaseLabelKey(phase))}</span>
        <span>{age}</span>
        {state === 'blocked' && run.blockedFrom ? (
          // SAFETY: `blockedFrom` is the phase the run stopped in.
          <span>{t('gitlabRuns.workbench.stuckAt', { phase: t(phaseLabelKey(run.blockedFrom as Phase)) })}</span>
        ) : null}
        {run.branch ? <code className="max-w-[16rem] truncate" title={run.branch}>{run.branch}</code> : null}
        {run.issueUrl ? (
          <a
            href={run.issueUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--primary-text)] hover:underline"
            onClick={stop}
          >
            {t('gitlabRuns.action.issue', { iid: run.iid })}
          </a>
        ) : null}
        {run.mrUrl ? (
          <a
            href={run.mrUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[var(--primary-text)] hover:underline"
            onClick={stop}
          >
            MR !{run.mrIid}
            <Icon name="external-link" className="size-3" />
          </a>
        ) : null}
      </div>

      {step && (state === 'waiting' || state === 'blocked') ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 ps-4">
          <p className="line-clamp-1 min-w-0 flex-1 typography-meta text-muted-foreground" title={t(step.key)}>
            {t('gitlabRuns.workbench.next', { guide: t(step.key) })}
          </p>
          {needsAccount ? (
            <Button
              size="sm"
              variant="outline"
              onClick={(event) => {
                event.stopPropagation();
                onBindAccount();
              }}
            >
              {t('gitlabRuns.workbench.bindAccount')}
            </Button>
          ) : null}
          {primary ? intentButton(primary, 'default') : null}
          {secondary ? intentButton(secondary, 'outline') : null}
          {more.length > 0 ? (
            <details className="relative" onClick={stop}>
              <summary className="cursor-pointer list-none rounded-md px-2 py-1 typography-meta text-muted-foreground hover:bg-[var(--surface-elevated)]">
                {t('gitlabRuns.workbench.more')}
              </summary>
              <div className="absolute end-0 z-10 mt-1 min-w-32 rounded-lg border border-edge bg-[var(--surface-elevated)] p-1 shadow-lg">
                {more.map((intent) => (
                  <button
                    key={intent}
                    type="button"
                    className="block w-full rounded px-2 py-1 text-start typography-meta text-foreground hover:bg-[var(--surface-subtle)]"
                    onClick={(event) => {
                      event.stopPropagation();
                      onIntent(run, intent);
                    }}
                  >
                    {t(intentLabelKey(intent))}
                  </button>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {state === 'active' && (sessionId || more.length > 0 || needsAccount) ? (
        <div className="flex items-center gap-2 ps-4 typography-meta text-muted-foreground">
          {sessionId ? (
            <>
              <SessionDot status={run.sessionStatus} />
              <button
                type="button"
                className="text-foreground hover:underline"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenSession(run, sessionId);
                }}
              >
                {t('gitlabRuns.action.openSession')}
              </button>
            </>
          ) : null}
          {needsAccount ? (
            <Button
              size="sm"
              variant="outline"
              onClick={(event) => {
                event.stopPropagation();
                onBindAccount();
              }}
            >
              {t('gitlabRuns.workbench.bindAccount')}
            </Button>
          ) : null}
          {more.length > 0 ? (
            <details className="relative ms-auto" onClick={stop}>
              <summary className="cursor-pointer list-none rounded-md px-2 py-1 text-muted-foreground hover:bg-[var(--surface-elevated)]">
                {t('gitlabRuns.workbench.more')}
              </summary>
              <div className="absolute end-0 z-10 mt-1 min-w-32 rounded-lg border border-edge bg-[var(--surface-elevated)] p-1 shadow-lg">
                {more.map((intent) => (
                  <button
                    key={intent}
                    type="button"
                    className="block w-full rounded px-2 py-1 text-start typography-meta text-foreground hover:bg-[var(--surface-subtle)]"
                    onClick={(event) => {
                      event.stopPropagation();
                      onIntent(run, intent);
                    }}
                  >
                    {t(intentLabelKey(intent))}
                  </button>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
