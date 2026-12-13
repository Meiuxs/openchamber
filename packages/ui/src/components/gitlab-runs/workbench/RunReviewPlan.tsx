import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';

import type { Run } from '../runModel';

const tierLabelKey = (tier: string): I18nKey => (
  tier === 'simple'
    ? 'gitlabRuns.detail.tierSimple'
    : tier === 'complex'
      ? 'gitlabRuns.detail.tierComplex'
      : 'gitlabRuns.detail.tierStandard'
);

const acceptanceLabelKey = (status: string): I18nKey => (
  status === 'met'
    ? 'gitlabRuns.detail.met'
    : status === 'not-met'
      ? 'gitlabRuns.detail.notMet'
      : 'gitlabRuns.detail.unverified'
);

const manualLabelKey = (status: string): I18nKey => (
  status === 'confirmed' ? 'gitlabRuns.detail.confirmed' : 'gitlabRuns.detail.pending'
);

const acceptanceClass = (status: string): string => cn(
  'rounded-full px-2 py-0.5 typography-meta',
  status === 'met' && 'bg-[var(--status-success-background)] text-[var(--status-success)]',
  status === 'not-met' && 'bg-[var(--status-error-background)] text-[var(--status-error-text)]',
  status === 'unverified' && 'bg-[var(--status-warning-background)] text-[var(--status-warning-text)]',
);

const manualClass = (status: string): string => cn(
  'rounded-full px-2 py-0.5 typography-meta',
  status === 'confirmed'
    ? 'bg-[var(--status-success-background)] text-[var(--status-success)]'
    : 'bg-[var(--status-info-background)] text-[var(--status-info-foreground)]',
);

const formatSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const RunReviewPlan: React.FC<{ run: Run }> = ({ run }) => {
  const { t } = useI18n();
  const tier = run.reviewTier;
  const acceptance = run.acceptanceChecklist;
  const manual = run.manualVerification;
  const attachments = run.attachments;
  const attachmentsDirectory = run.attachmentsDirectory;
  const conflict = run.effectiveRules?.conflict ?? false;
  if (!tier && acceptance.length === 0 && manual.length === 0 && attachments.length === 0
    && !conflict && !run.diffReportName && !run.diffReportError) {
    return null;
  }

  return (
    <section className="mt-4 rounded-lg bg-[var(--surface-subtle)] px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="typography-ui-label font-medium">{t('gitlabRuns.detail.reviewPlan')}</h3>
        {tier ? (
          <span className="inline-flex items-center gap-1.5 typography-meta text-muted-foreground">
            {t('gitlabRuns.detail.reviewTier')}
            <span className="rounded-full bg-[var(--surface-base)] px-2 py-0.5 font-medium text-foreground">
              {t(tierLabelKey(tier))}
            </span>
          </span>
        ) : null}
        {run.reviewEscalations > 0 ? (
          <span className="typography-meta text-[var(--status-warning-text)]">
            {t('gitlabRuns.detail.reviewEscalated', { count: run.reviewEscalations })}
          </span>
        ) : null}
      </div>

      {conflict ? (
        <p className="mt-2 typography-meta text-[var(--status-error-text)]">{t('gitlabRuns.detail.ruleConflict')}</p>
      ) : null}

      {run.diffReportName ? (
        <p className="mt-2 typography-meta">
          <span className="text-muted-foreground">{t('gitlabRuns.detail.diffReport')}：</span>
          {run.diffReportUrl ? (
            <a href={run.diffReportUrl} target="_blank" rel="noreferrer" className="text-[var(--primary-text)] hover:underline">
              {run.diffReportName}
            </a>
          ) : (
            <span>{run.diffReportName}</span>
          )}
        </p>
      ) : run.diffReportError ? (
        <p className="mt-2 typography-meta text-[var(--status-warning-text)]">{run.diffReportError}</p>
      ) : null}

      {acceptance.length > 0 ? (
        <div className="mt-3">
          <h4 className="typography-meta font-medium text-muted-foreground">{t('gitlabRuns.detail.acceptance')}</h4>
          <ul className="mt-1 space-y-1">
            {acceptance.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline gap-2 typography-meta">
                <span className={acceptanceClass(entry.status)}>{t(acceptanceLabelKey(entry.status))}</span>
                <span className="min-w-0 flex-1">{entry.criterion}</span>
                {entry.evidence ? (
                  <span className="w-full text-muted-foreground md:w-auto">{entry.evidence}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {manual.length > 0 ? (
        <div className="mt-3">
          <h4 className="typography-meta font-medium text-muted-foreground">{t('gitlabRuns.detail.manualChecks')}</h4>
          <ul className="mt-1 space-y-1">
            {manual.map((entry) => (
              <li key={`${entry.item}\u0000${entry.owner}`} className="flex flex-wrap items-baseline gap-2 typography-meta">
                <span className={manualClass(entry.status)}>{t(manualLabelKey(entry.status))}</span>
                <span className="min-w-0 flex-1">{entry.item}</span>
                {entry.steps ? (
                  <span className="w-full text-muted-foreground md:w-auto">{entry.steps}</span>
                ) : null}
                {entry.owner ? <span className="text-muted-foreground">@{entry.owner}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div className="mt-3">
          <h4 className="typography-meta font-medium text-muted-foreground">{t('gitlabRuns.detail.attachments')}</h4>
          <ul className="mt-1 space-y-1">
            {attachments.map((entry) => (
              <li key={entry.name} className="flex items-baseline gap-2 typography-meta">
                <Icon name="file-text" className="size-3.5 shrink-0 text-muted-foreground" />
                {attachmentsDirectory ? (
                  <button
                    type="button"
                    onClick={() => useUIStore.getState().openContextFile(
                      attachmentsDirectory,
                      `${attachmentsDirectory}/${entry.name}`,
                    )}
                    className="min-w-0 truncate text-[var(--primary-text)] hover:underline"
                  >
                    {entry.name}
                  </button>
                ) : (
                  <span className="min-w-0 truncate">{entry.name}</span>
                )}
                <span className="ms-auto shrink-0 text-muted-foreground">{formatSize(entry.size)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
};
