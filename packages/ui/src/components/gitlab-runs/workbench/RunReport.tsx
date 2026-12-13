/**
 * What a run produced, read as a delivery report: what was asked, what was
 * built, what the review said, what merging touches, and what was verified.
 *
 * A section with nothing in it is not drawn — an empty heading tells the person
 * nothing and makes the report look longer than it is. The pane decides whether
 * the report folds open; this file only renders its content.
 */
import * as React from 'react';

import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import type { Run } from '../runModel';
import type { ChangedFile } from '../useRunFiles';
import { commentUrlOf } from './runCopy';
import { hasReportOf, reportSectionsOf } from './reportSections';

const Section: React.FC<{
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, right, children }) => (
  <section className="border-t border-edge-muted py-3 first:border-t-0 first:pt-0">
    <div className="mb-2 flex flex-wrap items-baseline gap-2">
      <h3 className="typography-ui-label font-medium">{title}</h3>
      {right ? <div className="ms-auto">{right}</div> : null}
    </div>
    {children}
  </section>
);

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-1 gap-0.5 py-1 typography-meta sm:grid-cols-[minmax(5.5rem,auto)_1fr] sm:gap-2">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-foreground">{children}</dd>
  </div>
);

const triageVerdictKey = (verdict: Run['triageVerdict'] | NonNullable<Run['triage']>['verdict']): I18nKey => {
  switch (verdict) {
    case 'valid': return 'gitlabRuns.detail.summary.valid' as I18nKey;
    case 'not-an-issue': return 'gitlabRuns.outcome.not-an-issue' as I18nKey;
    default: return 'gitlabRuns.detail.summary.insufficient' as I18nKey;
  }
};

const fileStatusKey = (status: ChangedFile['status']): I18nKey => {
  switch (status) {
    case 'added': return 'gitlabRuns.detail.added' as I18nKey;
    case 'deleted': return 'gitlabRuns.detail.deleted' as I18nKey;
    case 'renamed': return 'gitlabRuns.detail.renamed' as I18nKey;
    default: return 'gitlabRuns.detail.modified' as I18nKey;
  }
};

export const RunReport: React.FC<{
  run: Run;
  files: readonly ChangedFile[];
  filesLoading: boolean;
  onOpenSession: (sessionId: string, title?: string | null) => void;
}> = ({ run, files, filesLoading, onOpenSession }) => {
  const { t } = useI18n();
  const sections = reportSectionsOf(run, files, filesLoading);
  const hasAny = hasReportOf(sections);
  const triage = run.triage;
  const plan = run.plan;
  const evidence = run.evidence;
  const impact = run.reviewImpact;
  const totalAdded = files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const totalRemoved = files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const comments = commentUrlOf(run);
  const sessionId = run.sessionId;

  if (!hasAny) {
    return (
      <div className="space-y-2 py-1">
        <p className="typography-meta text-muted-foreground">{t('gitlabRuns.workbench.report.none')}</p>
        {run.issueUrl || comments || sessionId ? (
          <div className="flex flex-wrap items-center gap-3 typography-meta">
            {run.issueUrl ? (
              <a href={run.issueUrl} target="_blank" rel="noopener noreferrer" className="text-[var(--primary-text)] hover:underline">
                {t('gitlabRuns.action.issue', { iid: run.iid })}
              </a>
            ) : null}
            {comments ? (
              <a href={comments} target="_blank" rel="noopener noreferrer" className="text-[var(--primary-text)] hover:underline">
                {t('gitlabRuns.workbench.action.viewComments')}
              </a>
            ) : null}
            {sessionId ? (
              <button type="button" className="text-foreground hover:underline" onClick={() => onOpenSession(sessionId)}>
                {t('gitlabRuns.action.openSession')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      {sections.triage ? (
        <Section title={t('gitlabRuns.detail.triage')}>
          {triage ? (
            <dl className="m-0">
              <Row label={t('gitlabRuns.detail.triage.summary')}>{triage.summary}</Row>
              {triage.evidence ? <Row label={t('gitlabRuns.detail.triage.evidence')}>{triage.evidence}</Row> : null}
              {triage.missing ? <Row label={t('gitlabRuns.detail.triage.missing')}>{triage.missing}</Row> : null}
            </dl>
          ) : run.triageVerdict ? (
            <div className="space-y-1 typography-meta">
              <p className="m-0 font-medium text-foreground">{t(triageVerdictKey(run.triageVerdict))}</p>
              <p className="m-0 text-muted-foreground">{t('gitlabRuns.workbench.report.inComments')}</p>
            </div>
          ) : null}
          {plan?.dataFlow ? (
            <dl className="m-0">
              <Row label={t('gitlabRuns.detail.triage.design')}>{plan.dataFlow}</Row>
            </dl>
          ) : null}
        </Section>
      ) : null}

      {sections.implementation ? (
        <Section
          title={t('gitlabRuns.workbench.report.implementation')}
          right={files.length > 0 ? (
            <span className="typography-meta text-muted-foreground">
              {t('gitlabRuns.detail.files.total', { count: files.length, added: totalAdded, removed: totalRemoved })}
            </span>
          ) : undefined}
        >
          {plan || evidence ? (
            <dl className="m-0">
              {plan && plan.files.length > 0 ? (
                <Row label={t('gitlabRuns.detail.plan.files')}>
                  {plan.files.map((file) => <code key={file} className="me-1.5 typography-micro">{file}</code>)}
                </Row>
              ) : null}
              {plan?.risks ? <Row label={t('gitlabRuns.detail.plan.risks')}>{plan.risks}</Row> : null}
              {plan?.outOfScope ? <Row label={t('gitlabRuns.detail.plan.outOfScope')}>{plan.outOfScope}</Row> : null}
              {evidence?.rootCause ? <Row label={t('gitlabRuns.detail.evidence.rootCause')}>{evidence.rootCause}</Row> : null}
              {evidence?.changes ? <Row label={t('gitlabRuns.detail.evidence.changes')}>{evidence.changes}</Row> : null}
              {evidence?.risks ? <Row label={t('gitlabRuns.detail.evidence.risks')}>{evidence.risks}</Row> : null}
            </dl>
          ) : null}
          {filesLoading ? (
            <p className="typography-meta text-muted-foreground">{t('gitlabRuns.workbench.report.loadingFiles')}</p>
          ) : files.length === 0 ? (
            <p className="typography-meta text-muted-foreground">{t('gitlabRuns.detail.noFiles')}</p>
          ) : (
            <div className="mt-1 overflow-hidden rounded-md bg-[var(--surface-elevated)]">
              {files.map((file) => {
                const sessionId = file.sessionId;
                const content = (
                  <>
                    <span className="shrink-0 rounded bg-[var(--surface-subtle)] px-1.5 typography-micro text-muted-foreground">
                      {t(fileStatusKey(file.status))}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono typography-micro" title={file.path}>{file.path}</span>
                    {file.added !== null ? <span className="shrink-0 tabular-nums typography-micro text-[var(--status-success)]">+{file.added}</span> : null}
                    {file.removed !== null ? <span className="shrink-0 tabular-nums typography-micro text-[var(--status-error-text)]">−{file.removed}</span> : null}
                  </>
                );
                return sessionId ? (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => onOpenSession(sessionId)}
                    title={t('gitlabRuns.action.openSession')}
                    className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-start typography-meta hover:bg-[var(--surface-subtle)] md:min-h-0"
                  >
                    {content}
                  </button>
                ) : (
                  <div key={file.path} className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-start typography-meta md:min-h-0">
                    {content}
                  </div>
                );
              })}
            </div>
          )}
        </Section>
      ) : null}

      {sections.review ? (
        <Section
          title={t('gitlabRuns.detail.review')}
          right={run.reviewVerdict ? (
            <span className={cn(
              'rounded-full px-2 py-0.5 typography-meta',
              run.reviewVerdict === 'approve'
                ? 'bg-[var(--status-success-background)] text-[var(--status-success)]'
                : 'bg-[var(--status-warning-background)] text-[var(--status-warning-text)]',
            )}
            >
              {t(run.reviewVerdict === 'approve' ? 'gitlabRuns.review.verdict.approve' : 'gitlabRuns.review.verdict.changes')}
            </span>
          ) : undefined}
        >
          {run.reviewFindings.length > 0 ? (
            <div>
              {run.reviewFindings.map((finding, index) => (
                <div key={`${finding.file}-${finding.line ?? 0}-${index}`} className="flex gap-2 py-1.5 typography-meta">
                  <span className={cn(
                    'h-fit shrink-0 rounded px-1.5 typography-micro',
                    finding.severity === 'blocker'
                      ? 'bg-[var(--status-error-background)] text-[var(--status-error-text)]'
                      : 'bg-[var(--surface-elevated)] text-muted-foreground',
                  )}
                  >
                    {t(finding.severity === 'blocker' ? 'gitlabRuns.detail.review.blocker' : 'gitlabRuns.detail.review.minor')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <code className="typography-micro text-muted-foreground">
                      {finding.file}{finding.line ? `:${finding.line}` : ''}
                    </code>
                    <p className="m-0 mt-0.5 break-words text-foreground">{finding.note}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </Section>
      ) : null}

      {sections.impact && impact ? (
        <Section title={t('gitlabRuns.detail.impact')}>
          <dl className="m-0">
            <Row label={t('gitlabRuns.detail.impact.modules')}>{impact.modules}</Row>
            <Row label={t('gitlabRuns.detail.impact.business')}>{impact.business}</Row>
            <Row label={t('gitlabRuns.detail.impact.compatibility')}>{impact.compatibility}</Row>
            <Row label={t('gitlabRuns.detail.impact.rollback')}>{impact.rollback}</Row>
            <Row label={t('gitlabRuns.detail.impact.testScope')}>{impact.testScope}</Row>
          </dl>
        </Section>
      ) : null}

      {sections.tests ? (
        <Section title={t('gitlabRuns.detail.tests')}>
          {plan?.verification ? (
            <dl className="m-0">
              <Row label={t('gitlabRuns.detail.plan.verification')}>{plan.verification}</Row>
            </dl>
          ) : null}
          {evidence && evidence.verification.length > 0 ? (
            <div className="mt-1">
              <div className="mb-1 typography-meta text-muted-foreground">{t('gitlabRuns.detail.tests.commands')}</div>
              {evidence.verification.map((entry, index) => (
                <div key={`${entry.command}-${index}`} className="flex items-center gap-2 rounded bg-[var(--surface-elevated)] px-2.5 py-1.5 typography-meta">
                  <code className="min-w-0 flex-1 truncate typography-micro">{entry.command}</code>
                  <span className="shrink-0 text-[var(--status-success)]">{entry.result}</span>
                </div>
              ))}
            </div>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
};
