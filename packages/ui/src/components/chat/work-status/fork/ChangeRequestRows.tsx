import React from 'react';

import { useBranchPullRequestRequest } from '@/hooks/useBranchPullRequestRequest';
import { useMarkProjectSourceUpdated, useRunOnProjectRefreshToken } from '@/hooks/useProjectSourceRefresh';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useI18n } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { formatChangeRequestReference } from '@/lib/source-control/providers/terminology';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { useProjectRefreshToken } from '@/lib/work-status/fork/projectRefresh';
import {
  getSourceControlStatusKey,
  useFreshestSourceControlVisualSummaryForBranch,
  useGitHubPrStatusStore,
} from '@/stores/useGitHubPrStatusStore';
import { prChecksTooltip } from '../prChecks';
import { PrChecksValue } from '../PrChecksValue';
import {
  WorkStatusPill,
  WorkStatusRow,
  WorkStatusRowAction,
} from '../WorkStatusPrimitives';
import { openOnlyPullRequest } from './pullRequest';

const isSettledChangeRequest = (prState: string): boolean => {
  const state = prState.trim().toLowerCase();
  return state === 'merged' || state === 'closed';
};

export const ForkChangeRequestRows: React.FC<{
  gitDirectory: string | null;
  branch: string | null;
  openPr?: () => void;
}> = ({ gitDirectory, branch, openPr }) => {
  const { t } = useI18n();
  const { sourceControl } = useRuntimeAPIs();
  const binding = useRepositoryBinding(gitDirectory, sourceControl);
  useBranchPullRequestRequest(gitDirectory, branch, binding);
  const refreshToken = useProjectRefreshToken(gitDirectory);
  const summary = useFreshestSourceControlVisualSummaryForBranch(gitDirectory, branch);
  const openSummary = openOnlyPullRequest(summary);
  const readContext = binding.contexts[0] ?? null;
  const statusKey = readContext && branch ? getSourceControlStatusKey(readContext, branch) : null;
  const entry = useGitHubPrStatusStore(
    React.useCallback((state) => (statusKey ? state.entries[statusKey] ?? null : null), [statusKey]),
  );
  const refreshTargets = useGitHubPrStatusStore((state) => state.refreshTargets);
  const descriptor = useSourceControlProvider(summary?.provider);
  const term = descriptor.terminology.changeRequest;

  const retry = React.useCallback(() => {
    if (!readContext || !branch) return;
    void refreshTargets([{ context: readContext, branch }]);
  }, [branch, readContext, refreshTargets]);

  const hasResolvedStatus = Boolean(entry?.isInitialStatusResolved && !entry.isLoading && !entry.error);
  useRunOnProjectRefreshToken(refreshToken, Boolean(readContext && branch), retry);
  useMarkProjectSourceUpdated(gitDirectory, 'changeRequest', hasResolvedStatus);

  if (openSummary) {
    return (
      <>
        <WorkStatusRow
          icon="git-pull-request"
          onClick={openPr}
          ariaLabel={t(changeRequestCopy('chat.workStatus.action.openPr', term))}
          iconColor={`var(--pr-${openSummary.visualState})`}
          label={openSummary.title ?? t(changeRequestCopy('chat.workStatus.pr.untitled', term))}
          labelDir={openSummary.title ? 'auto' : undefined}
          value={(
            <WorkStatusPill
              color={`var(--pr-${openSummary.visualState})`}
              background={`color-mix(in srgb, var(--pr-${openSummary.visualState}) 18%, transparent)`}
            >
              {openSummary.draft ? t('chat.workStatus.pr.draft') : formatChangeRequestReference(descriptor, openSummary.number)}
            </WorkStatusPill>
          )}
        />
        {openSummary.checks && openSummary.checks.total > 0 ? (
          <WorkStatusRow
            icon="checkbox-circle"
            onClick={openPr}
            ariaLabel={t(changeRequestCopy('chat.workStatus.action.openPr', term))}
            label={t('chat.workStatus.pr.checks')}
            muted
            tooltip={prChecksTooltip(openSummary.checks, t)}
            value={<PrChecksValue checks={openSummary.checks} />}
          />
        ) : null}
      </>
    );
  }

  if (summary && isSettledChangeRequest(summary.prState)) {
    const merged = summary.prState.trim().toLowerCase() === 'merged';
    return (
      <WorkStatusRow
        icon={merged ? 'git-merge' : 'git-close-pull-request'}
        onClick={openPr}
        ariaLabel={openPr ? t(changeRequestCopy('chat.workStatus.action.openPr', term)) : undefined}
        label={summary.title ?? t(changeRequestCopy('chat.workStatus.pr.untitled', term))}
        labelDir={summary.title ? 'auto' : undefined}
        muted
        value={(
          <WorkStatusPill>
            {merged
              ? t('sessions.sidebar.group.pr.status.merged')
              : t('sessions.sidebar.group.pr.status.closed')}
          </WorkStatusPill>
        )}
      />
    );
  }

  if (entry?.error) {
    return (
      <WorkStatusRow
        icon="error-warning"
        muted
        label={t('chat.workStatus.fork.changeRequest.failed')}
        tooltip={entry.error}
        value={<WorkStatusRowAction onClick={retry} ariaLabel={t('diffView.actions.retry')}>{t('diffView.actions.retry')}</WorkStatusRowAction>}
      />
    );
  }

  return null;
};
