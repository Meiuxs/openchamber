/**
 * What the GitLab automation is doing with the item the board is showing.
 *
 * The ledger answers per directory, not per item, so one read covers the whole
 * repository and the row picks its own entry: an issue by `iid`, a change
 * request by `mrIid`. A run that already finished is not shown here — the
 * workbench keeps the history, and a board preview is about the item now.
 *
 * The card only reads. Acting on a run needs the whole list around it, so the
 * buttons live in the workbench; the card says what is happening and where to
 * go, which is all a board row can honestly say.
 */
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { formatAge, isActiveRun, isKnownPhase, phaseLabelKey, type Phase } from '@/components/gitlab-runs/runModel';
import { nextStepOf } from '@/components/gitlab-runs/workbench/runCopy';
import { useGitlabRuns } from '@/components/gitlab-runs/useGitlabRuns';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

export const SourceBoardGitlabRun: React.FC<{
  /** The repository the item was listed from; the ledger is read for it. */
  directory: string;
  /** The item's number: an issue's `iid`, or a change request's `mrIid`. */
  number: number;
  kind: 'issue' | 'pull';
}> = ({ directory, number, kind }) => {
  const { t } = useI18n();
  const { runs } = useGitlabRuns(directory, { pollWhileActive: true });

  const run = React.useMemo(() => {
    const found = (runs ?? []).find((entry) => (
      kind === 'issue' ? entry.iid === number : entry.mrIid === number
    ));
    return found && isActiveRun(found) ? found : null;
  }, [kind, number, runs]);

  if (!run) return null;

  // SAFETY: the ledger only fills `phase` with a phase name (or `blocked`).
  const phase = run.phase as Phase;
  const blocked = phase === 'blocked';
  const phaseLabel = isKnownPhase(phase) ? t(phaseLabelKey(phase)) : phase;
  const age = formatAge(run.since ?? run.updatedAt);
  const step = nextStepOf(run);
  const sessionId = run.sessionId;

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 typography-meta">
        <span className="font-medium text-foreground">{t('sourceBoard.gitlabRun.title')}</span>
        <span
          className={cn('inline-flex items-center gap-1 font-medium', !blocked && 'text-muted-foreground')}
          style={blocked
            ? { color: 'var(--status-error-text)' }
            : phase === 'waiting-approval' ? { color: 'var(--status-warning-text)' } : undefined}
        >
          {blocked ? <Icon name="error-warning" className="size-3" /> : null}
          {phaseLabel}
        </span>
        {age ? <span className="text-muted-foreground">{age}</span> : null}
      </div>
      {step ? (
        <p
          className={cn('line-clamp-1 typography-meta', blocked ? 'text-[var(--status-error-text)]' : 'text-muted-foreground')}
        >
          {t(step.key)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 typography-meta">
        {sessionId ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-foreground hover:underline"
            onClick={() => useSessionUIStore.getState().setCurrentSession(sessionId, run.worktreePath ?? undefined)}
          >
            {t('gitlabRuns.action.openSession')}
          </button>
        ) : null}
        <button
          type="button"
          className="inline-flex items-center gap-1 text-[var(--primary-text)] hover:underline"
          onClick={() => useUIStore.getState().openAutomationWorkbench({
            scope: run.projectEntryId ?? '__all__',
            selectedKey: run.key,
            tab: 'workbench',
          })}
        >
          {t('sourceBoard.gitlabRun.viewRun')}
          <Icon name="arrow-right" className="size-3" />
        </button>
      </div>
    </div>
  );
};
