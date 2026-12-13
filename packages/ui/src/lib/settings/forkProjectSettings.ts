import { z } from 'zod';
import type { ProjectEntry } from '@/lib/api/types';

type ForkProjectEntryData = {
  autoDispatchIssues?: true | undefined;
  autoDispatchGitlabIssues?: true | undefined;
  gitlabIssueBranchPrefix?: string | undefined;
  gitlabIssueBotAccountId?: string | undefined;
  gitlabIssueTimeoutMinutes?: number | undefined;
  gitlabIssueReviewModel?: string | undefined;
  gitlabIssueReviewVariant?: string | undefined;
  gitlabIssueReviewAgent?: string | undefined;
  gitlabIssueSecondReview?: boolean | undefined;
  gitlabIssueAutoCloseNotAnIssue?: boolean | undefined;
  gitlabIssueVerifyCommand?: string | undefined;
  gitlabIssueReviewRules?: string | undefined;
  gitlabIssueSensitivePaths?: string | undefined;
  gitlabIssueSimpleMaxFiles?: number | undefined;
  gitlabIssueSimpleMaxLines?: number | undefined;
  gitlabIssueComplexMinFiles?: number | undefined;
  gitlabIssueComplexMinLines?: number | undefined;
  gitlabIssueReviewParallel?: boolean | undefined;
  gitlabIssueReviewLegacy?: boolean | undefined;
  gitlabIssueDiffReport?: boolean | undefined;
  gitlabIssueTemplates?: Array<{ id: string; name: string; kind?: 'bug' | 'feature' | null | undefined; body: string }> | undefined;
};

export const forkProjectEntryFields = (nonEmptyTrimmed: z.ZodType<string>) => ({
  autoDispatchIssues: z.literal(true).optional().catch(undefined),
  autoDispatchGitlabIssues: z.literal(true).optional().catch(undefined),
  gitlabIssueBranchPrefix: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueBotAccountId: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueTimeoutMinutes: z.number().finite().optional().catch(undefined),
  gitlabIssueReviewModel: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueReviewVariant: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueReviewAgent: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueSecondReview: z.boolean().optional().catch(undefined),
  gitlabIssueAutoCloseNotAnIssue: z.boolean().optional().catch(undefined),
  gitlabIssueVerifyCommand: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueReviewRules: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueSensitivePaths: nonEmptyTrimmed.optional().catch(undefined),
  gitlabIssueSimpleMaxFiles: z.number().int().min(1).max(1000).optional().catch(undefined),
  gitlabIssueSimpleMaxLines: z.number().int().min(1).max(1000).optional().catch(undefined),
  gitlabIssueComplexMinFiles: z.number().int().min(1).max(1000).optional().catch(undefined),
  gitlabIssueComplexMinLines: z.number().int().min(1).max(1000).optional().catch(undefined),
  gitlabIssueReviewParallel: z.boolean().optional().catch(undefined),
  gitlabIssueReviewLegacy: z.boolean().optional().catch(undefined),
  gitlabIssueDiffReport: z.boolean().optional().catch(undefined),
  gitlabIssueTemplates: z.array(z.object({
    id: nonEmptyTrimmed,
    name: nonEmptyTrimmed,
    kind: z.enum(['bug', 'feature']).nullish().catch(null),
    body: z.string().catch(''),
  })).optional().catch(undefined),
});

export const applyForkProjectFields = (data: ForkProjectEntryData, project: ProjectEntry): void => {
  if (data.autoDispatchIssues === true) project.autoDispatchIssues = true;
  if (data.autoDispatchGitlabIssues === true) project.autoDispatchGitlabIssues = true;
  if (data.gitlabIssueBranchPrefix) project.gitlabIssueBranchPrefix = data.gitlabIssueBranchPrefix;
  if (data.gitlabIssueBotAccountId) project.gitlabIssueBotAccountId = data.gitlabIssueBotAccountId;
  if (data.gitlabIssueTimeoutMinutes !== undefined) {
    project.gitlabIssueTimeoutMinutes = data.gitlabIssueTimeoutMinutes;
  }
  if (data.gitlabIssueReviewModel) project.gitlabIssueReviewModel = data.gitlabIssueReviewModel;
  if (data.gitlabIssueReviewVariant) project.gitlabIssueReviewVariant = data.gitlabIssueReviewVariant;
  if (data.gitlabIssueReviewAgent) project.gitlabIssueReviewAgent = data.gitlabIssueReviewAgent;
  if (data.gitlabIssueSecondReview !== undefined) project.gitlabIssueSecondReview = data.gitlabIssueSecondReview;
  if (data.gitlabIssueAutoCloseNotAnIssue !== undefined) {
    project.gitlabIssueAutoCloseNotAnIssue = data.gitlabIssueAutoCloseNotAnIssue;
  }
  if (data.gitlabIssueVerifyCommand) project.gitlabIssueVerifyCommand = data.gitlabIssueVerifyCommand;
  if (data.gitlabIssueReviewRules) project.gitlabIssueReviewRules = data.gitlabIssueReviewRules;
  if (data.gitlabIssueSensitivePaths) project.gitlabIssueSensitivePaths = data.gitlabIssueSensitivePaths;
  if (data.gitlabIssueSimpleMaxFiles !== undefined) {
    project.gitlabIssueSimpleMaxFiles = data.gitlabIssueSimpleMaxFiles;
  }
  if (data.gitlabIssueSimpleMaxLines !== undefined) {
    project.gitlabIssueSimpleMaxLines = data.gitlabIssueSimpleMaxLines;
  }
  if (data.gitlabIssueComplexMinFiles !== undefined) {
    project.gitlabIssueComplexMinFiles = data.gitlabIssueComplexMinFiles;
  }
  if (data.gitlabIssueComplexMinLines !== undefined) {
    project.gitlabIssueComplexMinLines = data.gitlabIssueComplexMinLines;
  }
  if (data.gitlabIssueReviewParallel !== undefined) {
    project.gitlabIssueReviewParallel = data.gitlabIssueReviewParallel;
  }
  if (data.gitlabIssueReviewLegacy !== undefined) {
    project.gitlabIssueReviewLegacy = data.gitlabIssueReviewLegacy;
  }
  if (data.gitlabIssueDiffReport !== undefined) {
    project.gitlabIssueDiffReport = data.gitlabIssueDiffReport;
  }
  if (data.gitlabIssueTemplates?.length) {
    project.gitlabIssueTemplates = data.gitlabIssueTemplates.map((template) => ({
      id: template.id,
      name: template.name,
      kind: template.kind ?? null,
      body: template.body,
    }));
  }
};
