import React from 'react';

import { useBranchPullRequestRequest } from '@/hooks/useBranchPullRequestRequest';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useI18n } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { formatChangeRequestReference } from '@/lib/source-control/providers/terminology';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { useFreshestSourceControlVisualSummaryForBranch } from '@/stores/useGitHubPrStatusStore';
import { prChecksTooltip } from '../prChecks';
import { PrChecksValue } from '../PrChecksValue';
import {
  WorkStatusPill,
  WorkStatusRow,
} from '../WorkStatusPrimitives';
import { openOnlyPullRequest } from './pullRequest';

export const ForkChangeRequestRows: React.FC<{
  gitDirectory: string | null;
  branch: string | null;
  openPr?: () => void;
}> = ({ gitDirectory, branch, openPr }) => {
  const { t } = useI18n();
  const { sourceControl } = useRuntimeAPIs();
  const binding = useRepositoryBinding(gitDirectory, sourceControl);
  useBranchPullRequestRequest(gitDirectory, branch, binding);
  const summary = openOnlyPullRequest(useFreshestSourceControlVisualSummaryForBranch(gitDirectory, branch));
  const descriptor = useSourceControlProvider(summary?.provider);
  const term = descriptor.terminology.changeRequest;

  if (!summary) return null;

  return (
    <>
      <WorkStatusRow
        icon="git-pull-request"
        onClick={openPr}
        ariaLabel={t(changeRequestCopy('chat.workStatus.action.openPr', term))}
        iconColor={`var(--pr-${summary.visualState})`}
        label={summary.title ?? t(changeRequestCopy('chat.workStatus.pr.untitled', term))}
        labelDir={summary.title ? 'auto' : undefined}
        value={(
          <WorkStatusPill
            color={`var(--pr-${summary.visualState})`}
            background={`color-mix(in srgb, var(--pr-${summary.visualState}) 18%, transparent)`}
          >
            {summary.draft ? t('chat.workStatus.pr.draft') : formatChangeRequestReference(descriptor, summary.number)}
          </WorkStatusPill>
        )}
      />
      {summary.checks && summary.checks.total > 0 ? (
        <WorkStatusRow
          icon="checkbox-circle"
          onClick={openPr}
          ariaLabel={t(changeRequestCopy('chat.workStatus.action.openPr', term))}
          label={t('chat.workStatus.pr.checks')}
          muted
          tooltip={prChecksTooltip(summary.checks, t)}
          value={<PrChecksValue checks={summary.checks} />}
        />
      ) : null}
    </>
  );
};
