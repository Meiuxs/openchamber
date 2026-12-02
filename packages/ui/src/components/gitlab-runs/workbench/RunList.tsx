/**
 * The runs that still need the person on duty, grouped by what they must do.
 *
 * A run that retries on its own is shown at the end of the blocked group so the
 * person knows it exists, but it is not counted and offers no button: there is
 * nothing to press until the automation gives up.
 */
import * as React from 'react';

import { useI18n, type I18nKey } from '@/lib/i18n';

import type { Run } from '../runModel';
import {
  isAutoRetrying,
  sortRunsOfGroup,
  type RunIntent,
} from './runCopy';
import { RunRow } from './RunRow';

export const RunList: React.FC<{
  /** Already searched and project-filtered; finished runs are left to history. */
  runs: readonly Run[];
  now: number;
  showProject: boolean;
  projectLabelOf: (run: Run) => string;
  selectedKey: string | null;
  accountCountOf: (run: Run) => number;
  onSelect: (key: string) => void;
  onIntent: (run: Run, intent: RunIntent) => void;
  onOpenSession: (run: Run, sessionId: string) => void;
  onBindAccount: () => void;
}> = ({ runs, now, showProject, projectLabelOf, selectedKey, accountCountOf, onSelect, onIntent, onOpenSession, onBindAccount }) => {
  const { t } = useI18n();
  const groups = React.useMemo(() => {
    const blocked = sortRunsOfGroup('blocked', runs);
    return {
      waiting: sortRunsOfGroup('waiting', runs),
      blocked: blocked.filter((run) => !isAutoRetrying(run)),
      retrying: blocked.filter(isAutoRetrying),
      active: sortRunsOfGroup('active', runs),
    };
  }, [runs]);

  const section = (
    key: 'waiting' | 'blocked' | 'active',
    caption: I18nKey,
    members: readonly Run[],
    trailing: readonly Run[] = [],
  ) => {
    if (members.length === 0 && trailing.length === 0) return null;
    return (
      <section key={key} aria-label={t(caption)}>
        <h3
          className="flex items-center gap-1.5 px-2 pb-1 pt-3 typography-meta font-medium text-muted-foreground"
          data-run-count={members.length}
        >
          {t(caption)}
          {members.length > 0 ? (
            <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 tabular-nums">{members.length}</span>
          ) : null}
        </h3>
        <div className="space-y-0.5">
          {[...members, ...trailing].map((run) => (
            <RunRow
              key={run.key}
              run={run}
              state={key}
              now={now}
              selected={selectedKey === run.key}
              showProject={showProject}
              projectLabel={projectLabelOf(run)}
              accountCount={accountCountOf(run)}
              onSelect={() => onSelect(run.key)}
              onIntent={onIntent}
              onOpenSession={onOpenSession}
              onBindAccount={onBindAccount}
            />
          ))}
        </div>
      </section>
    );
  };

  const empty = groups.waiting.length + groups.blocked.length + groups.retrying.length + groups.active.length === 0;
  if (empty) {
    return <p className="px-3 py-6 typography-meta text-muted-foreground">{t('gitlabRuns.workbench.empty.active')}</p>;
  }

  return (
    <div className="px-1 pb-8">
      {section('waiting', 'gitlabRuns.caption.waiting' as I18nKey, groups.waiting)}
      {section('blocked', 'gitlabRuns.caption.blocked' as I18nKey, groups.blocked, groups.retrying)}
      {section('active', 'gitlabRuns.caption.active' as I18nKey, groups.active)}
    </div>
  );
};
