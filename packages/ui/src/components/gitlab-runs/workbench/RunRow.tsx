/**
 * One run as the person on duty scans it: what it is, and where it stands.
 *
 * Two lines, and nothing to press. The row answers "should I open this one" and
 * leaves every decision, link and session to the detail pane, so the list stays
 * uniform enough to read down in one pass.
 */
import * as React from 'react';

import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { isKnownPhase, phaseLabelKey, type Phase, type Run } from '../runModel';
import {
  formatDuration,
  isAutoRetrying,
  type RunState,
} from './runCopy';

const captionKey = (state: RunState): I18nKey => {
  switch (state) {
    case 'waiting': return 'gitlabRuns.caption.waiting' as I18nKey;
    case 'blocked': return 'gitlabRuns.caption.blocked' as I18nKey;
    case 'active': return 'gitlabRuns.caption.active' as I18nKey;
    case 'done': return 'gitlabRuns.phase.done' as I18nKey;
  }
};

const dotClass = (run: Run, state: RunState): string => (
  isAutoRetrying(run)
    ? 'bg-muted-foreground'
    : state === 'waiting'
      ? 'bg-[var(--status-warning-text)]'
      : state === 'blocked'
        ? 'bg-[var(--status-error-text)]'
        : state === 'done'
          ? 'bg-[var(--status-success)]'
          : 'bg-[var(--status-info)]'
);

/** The same colour as the dot, for the bar that marks the selected row. */
const stateColor = (run: Run, state: RunState): string => (
  isAutoRetrying(run)
    ? 'var(--muted-foreground)'
    : state === 'waiting'
      ? 'var(--status-warning-text)'
      : state === 'blocked'
        ? 'var(--status-error-text)'
        : state === 'done'
          ? 'var(--status-success)'
          : 'var(--status-info)'
);

export const RunRow: React.FC<{
  run: Run;
  state: RunState;
  now: number;
  selected: boolean;
  showProject: boolean;
  projectLabel: string;
  /** The session whose title the current search matched, when one did. */
  matchedSession: string | null;
  onSelect: () => void;
}> = ({ run, state, now, selected, showProject, projectLabel, matchedSession, onSelect }) => {
  const { t } = useI18n();
  // SAFETY: the ledger only fills `phase` with a phase name (or `blocked`).
  const phase = run.phase as Phase;
  // A blocked run stands at the stop it was blocked from; naming "blocked"
  // again would repeat the state word that is already on the line.
  const nodePhase: Phase | null = run.phase === 'blocked'
    ? (run.blockedFrom as Phase | null)
    : run.phase === 'done' ? null : phase;
  const nodeLabel = nodePhase
    ? (isKnownPhase(nodePhase) ? t(phaseLabelKey(nodePhase)) : nodePhase)
    : null;
  const ageAt = state === 'blocked' ? (run.updatedAt ?? run.since) : run.since;
  const duration = formatDuration(ageAt, now);
  // A run that retries on its own is still blocked, but "blocked" would invite
  // the person to act; the retry is the fact that decides not to.
  const stateLabel = isAutoRetrying(run)
    ? t('gitlabRuns.workbench.autoRetrying')
    : t(captionKey(state));

  return (
    <div
      role="button"
      data-run-row=""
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
        'relative flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-start hover:bg-[var(--surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        selected && 'bg-[var(--surface-subtle)]',
      )}
    >
      {selected ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-1 start-0 w-0.5 rounded-full"
          style={{ backgroundColor: stateColor(run, state) }}
        />
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', dotClass(run, state))} aria-hidden="true" />
        <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">#{run.iid}</span>
        {run.kind ? (
          <span className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 typography-meta text-muted-foreground">
            {/* SAFETY: `kind` is a ledger enum with one dictionary entry each. */}
            {t(`gitlabRuns.kind.${run.kind}` as I18nKey)}
          </span>
        ) : null}
        <span className="truncate typography-ui-label font-medium text-foreground" title={run.title ?? run.key}>
          {run.title ?? run.key}
        </span>
        {showProject && projectLabel ? (
          <span
            className="ms-auto shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 typography-meta text-muted-foreground"
            title={`${projectLabel} · ${run.origin}`}
          >
            {projectLabel}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap ps-4 typography-meta text-muted-foreground">
        <span
          className={cn(
            'shrink-0 font-medium',
            state === 'blocked' && 'text-[var(--status-error-text)]',
            state === 'waiting' && 'text-[var(--status-warning-text)]',
          )}
        >
          {stateLabel}
        </span>
        {nodeLabel ? (
          <>
            <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
            <span className="shrink-0">{nodeLabel}</span>
          </>
        ) : null}
        {matchedSession ? (
          <>
            <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
            <span className="min-w-0 truncate" title={matchedSession}>
              {t('gitlabRuns.filter.sessionMatch', { title: matchedSession })}
            </span>
          </>
        ) : null}
        {duration ? (
          <>
            <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
            <span className="shrink-0 tabular-nums">{duration}</span>
          </>
        ) : null}
        {run.branch ? (
          <>
            <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
            <code className="min-w-0 truncate" title={run.branch}>{run.branch}</code>
          </>
        ) : null}
        {showProject && run.automationEnabled === false ? (
          <>
            <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
            <span className="shrink-0">{t('gitlabRuns.workbench.automationOffShort')}</span>
          </>
        ) : null}
      </div>
    </div>
  );
};
