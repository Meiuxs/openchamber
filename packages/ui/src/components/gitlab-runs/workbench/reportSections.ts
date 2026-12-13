/**
 * Which parts of a delivery report a run actually produced.
 *
 * The report and the pane that folds it open must agree on whether there is
 * anything to show; one answer here keeps them from disagreeing about an empty
 * run, which would either fold an empty box or hide a report that exists.
 */
import type { Run } from '../runModel';
import type { ChangedFile } from '../useRunFiles';

export type ReportSections = {
  triage: boolean;
  implementation: boolean;
  review: boolean;
  impact: boolean;
  tests: boolean;
};

export const reportSectionsOf = (
  run: Run,
  files: readonly ChangedFile[],
  filesLoading: boolean,
): ReportSections => ({
  triage: Boolean(run.triage || run.triageVerdict || run.plan?.dataFlow),
  implementation: Boolean(run.plan || run.evidence || run.changeSummary || filesLoading || files.length > 0),
  review: Boolean(run.reviewVerdict || run.reviewFindings.length > 0),
  impact: Boolean(run.reviewImpact),
  tests: Boolean(run.plan?.verification || run.evidence),
});

export const hasReportOf = (sections: ReportSections): boolean => Object.values(sections).some(Boolean);
