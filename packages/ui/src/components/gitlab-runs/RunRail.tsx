/**
 * How far one run has come, drawn as the stops it passes through.
 *
 * The rail reads the run alone: a blocked run is drawn at the stop it was
 * blocked from, not at one of its own, because `blocked` is a state of the run
 * rather than a place in the sequence. Every stop carries its name, so the
 * numbers are never the only thing a reader has to go on.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { phaseLabelKey, railOf, railStopOf, type Phase, type Run } from './runModel';

type StopState = 'done' | 'current' | 'blocked' | 'pending';

export const RunRail = ({ run }: { run: Run }) => {
  const { t } = useI18n();
  const stops = railOf(run);
  // SAFETY: the value came from `run.phase`/`blockedFrom`, which the ledger
  // only fills with a phase name, so it is a rail phase or `done`.
  const currentPhase = railStopOf(
    run.phase === 'blocked' ? run.blockedFrom : run.phase,
  ) as Phase | null;
  const currentIndex = currentPhase && currentPhase !== 'done' && currentPhase !== 'blocked'
    ? stops.indexOf(currentPhase)
    : run.phase === 'done' ? stops.length - 1 : -1;
  const blockedIndex = run.phase === 'blocked' ? Math.max(currentIndex, 0) : -1;
  const railColor = run.phase === 'blocked'
    ? 'var(--status-error-text)'
    : run.phase === 'waiting-approval'
      ? 'var(--status-warning-text)'
      : run.phase === 'done'
        ? 'var(--status-success)'
        : 'var(--status-info)';

  return (
    <ol className="mt-3 flex items-start overflow-x-auto pb-1">
      {stops.map((stop, index) => {
        const isDone = run.phase === 'done' || index < currentIndex;
        const isCurrent = index === currentIndex && run.phase !== 'done' && run.phase !== 'blocked';
        const isBlocked = index === blockedIndex;
        const state: StopState = isBlocked ? 'blocked' : isCurrent ? 'current' : isDone ? 'done' : 'pending';
        const label = t(phaseLabelKey(stop));
        return (
          <li
            key={stop}
            data-rail-stop={stop}
            data-state={state}
            aria-current={isCurrent || isBlocked ? 'step' : undefined}
            className="flex min-w-[52px] flex-1 shrink-0 flex-col items-center"
          >
            <div className="relative flex w-full items-center justify-center">
              {index > 0 ? (
                <span
                  className={cn('absolute start-0 top-1/2 h-px w-1/2 -translate-y-1/2', isDone ? 'bg-[var(--surface-elevated)]' : 'bg-border')}
                />
              ) : null}
              {index < stops.length - 1 ? (
                <span
                  className={cn('absolute end-0 top-1/2 h-px w-1/2 -translate-y-1/2', index < currentIndex ? 'bg-[var(--surface-elevated)]' : 'bg-border')}
                />
              ) : null}
              <span
                className={cn(
                  'relative z-10 flex size-4 shrink-0 items-center justify-center rounded text-[10px] font-medium tabular-nums',
                  isDone && 'bg-[var(--surface-elevated)] text-muted-foreground',
                  isCurrent && 'text-[var(--primary-foreground)]',
                  isBlocked && 'text-[var(--status-error-text)]',
                  !isDone && !isCurrent && !isBlocked && 'text-muted-foreground/60',
                )}
                style={isCurrent ? { backgroundColor: railColor } : isBlocked ? { backgroundColor: 'var(--status-error-background)' } : undefined}
              >
                {isDone ? <Icon name="check" className="size-3" /> : isBlocked ? <Icon name="error-warning" className="size-3" /> : index + 1}
              </span>
            </div>
            <span
              data-phase-label={stop}
              title={label}
              className={cn(
                'mt-1 w-full text-center text-[10px] leading-tight [overflow-wrap:anywhere]',
                isCurrent && 'font-medium text-foreground',
                isBlocked && 'font-medium text-[var(--status-error-text)]',
                isDone && 'text-muted-foreground',
                state === 'pending' && 'text-muted-foreground/60',
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

export const SessionDot = ({ status }: { status: 'busy' | 'idle' | null }) => {
  // A session that is working blinks every other second; a finished one stays still.
  const dim = useWaitingBlink(status === 'busy');
  if (!status) return null;
  return (
    <span
      className={cn(
        'size-1.5 rounded-full',
        status === 'busy' ? 'bg-[var(--status-info)]' : 'bg-[var(--status-success)]',
        dim,
      )}
    />
  );
};
