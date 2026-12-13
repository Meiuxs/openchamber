import {
  parseBoolean, parseFiniteNumber, parseIntegerWithin, parseNonEmptyTrimmedString,
} from '@/lib/settings/parsers';

interface GitlabProjectMetaCandidate {
  gitlabIssueBranchPrefix?: unknown;
  gitlabIssueBotAccountId?: unknown;
  gitlabIssueTimeoutMinutes?: unknown;
  gitlabIssueReviewModel?: unknown;
  gitlabIssueReviewVariant?: unknown;
  gitlabIssueReviewAgent?: unknown;
  gitlabIssueSecondReview?: unknown;
  gitlabIssueAutoCloseNotAnIssue?: unknown;
  gitlabIssueVerifyCommand?: unknown;
  gitlabIssueReviewRules?: unknown;
  gitlabIssueSensitivePaths?: unknown;
  gitlabIssueSimpleMaxFiles?: unknown;
  gitlabIssueSimpleMaxLines?: unknown;
  gitlabIssueComplexMinFiles?: unknown;
  gitlabIssueComplexMinLines?: unknown;
  gitlabIssueReviewParallel?: unknown;
  gitlabIssueReviewLegacy?: unknown;
  gitlabIssueDiffReport?: unknown;
}

interface GitlabProjectMetaTarget {
  gitlabIssueBranchPrefix?: string;
  gitlabIssueBotAccountId?: string;
  gitlabIssueTimeoutMinutes?: number;
  gitlabIssueReviewModel?: string;
  gitlabIssueReviewVariant?: string;
  gitlabIssueReviewAgent?: string;
  gitlabIssueSecondReview?: boolean;
  gitlabIssueAutoCloseNotAnIssue?: boolean;
  gitlabIssueVerifyCommand?: string;
  gitlabIssueReviewRules?: string;
  gitlabIssueSensitivePaths?: string;
  gitlabIssueSimpleMaxFiles?: number;
  gitlabIssueSimpleMaxLines?: number;
  gitlabIssueComplexMinFiles?: number;
  gitlabIssueComplexMinLines?: number;
  gitlabIssueReviewParallel?: boolean;
  gitlabIssueReviewLegacy?: boolean;
  gitlabIssueDiffReport?: boolean;
}

export const applyGitlabProjectMeta = (
  candidate: GitlabProjectMetaCandidate,
  project: GitlabProjectMetaTarget,
): void => {
  const gitlabPrefix = parseNonEmptyTrimmedString(candidate.gitlabIssueBranchPrefix, {});
  if (gitlabPrefix) project.gitlabIssueBranchPrefix = gitlabPrefix;
  const gitlabBotAccountId = parseNonEmptyTrimmedString(candidate.gitlabIssueBotAccountId, {});
  if (gitlabBotAccountId) project.gitlabIssueBotAccountId = gitlabBotAccountId;
  const gitlabTimeout = parseFiniteNumber(candidate.gitlabIssueTimeoutMinutes, {});
  if (gitlabTimeout !== undefined) project.gitlabIssueTimeoutMinutes = gitlabTimeout;
  const gitlabReviewModel = parseNonEmptyTrimmedString(candidate.gitlabIssueReviewModel, {});
  if (gitlabReviewModel) project.gitlabIssueReviewModel = gitlabReviewModel;
  const gitlabReviewVariant = parseNonEmptyTrimmedString(candidate.gitlabIssueReviewVariant, {});
  if (gitlabReviewVariant) project.gitlabIssueReviewVariant = gitlabReviewVariant;
  const gitlabReviewAgent = parseNonEmptyTrimmedString(candidate.gitlabIssueReviewAgent, {});
  if (gitlabReviewAgent) project.gitlabIssueReviewAgent = gitlabReviewAgent;
  // These gates default to on, so an explicit `false` is a real value and
  // must survive the sanitizer instead of being read as "unset".
  if (typeof candidate.gitlabIssueSecondReview === 'boolean') {
    project.gitlabIssueSecondReview = candidate.gitlabIssueSecondReview;
  }
  if (typeof candidate.gitlabIssueAutoCloseNotAnIssue === 'boolean') {
    project.gitlabIssueAutoCloseNotAnIssue = candidate.gitlabIssueAutoCloseNotAnIssue;
  }
  const gitlabVerifyCommand = parseNonEmptyTrimmedString(candidate.gitlabIssueVerifyCommand, {});
  if (gitlabVerifyCommand) project.gitlabIssueVerifyCommand = gitlabVerifyCommand;
  const gitlabReviewRules = parseNonEmptyTrimmedString(candidate.gitlabIssueReviewRules, {});
  if (gitlabReviewRules) project.gitlabIssueReviewRules = gitlabReviewRules;
  const gitlabSensitivePaths = parseNonEmptyTrimmedString(candidate.gitlabIssueSensitivePaths, {});
  if (gitlabSensitivePaths) project.gitlabIssueSensitivePaths = gitlabSensitivePaths;
  const readThreshold = parseIntegerWithin(1, 1000);
  const simpleMaxFiles = readThreshold(candidate.gitlabIssueSimpleMaxFiles, {});
  if (simpleMaxFiles !== undefined) project.gitlabIssueSimpleMaxFiles = simpleMaxFiles;
  const simpleMaxLines = readThreshold(candidate.gitlabIssueSimpleMaxLines, {});
  if (simpleMaxLines !== undefined) project.gitlabIssueSimpleMaxLines = simpleMaxLines;
  const complexMinFiles = readThreshold(candidate.gitlabIssueComplexMinFiles, {});
  if (complexMinFiles !== undefined) project.gitlabIssueComplexMinFiles = complexMinFiles;
  const complexMinLines = readThreshold(candidate.gitlabIssueComplexMinLines, {});
  if (complexMinLines !== undefined) project.gitlabIssueComplexMinLines = complexMinLines;
  const reviewParallel = parseBoolean(candidate.gitlabIssueReviewParallel, {});
  if (reviewParallel !== undefined) project.gitlabIssueReviewParallel = reviewParallel;
  const reviewLegacy = parseBoolean(candidate.gitlabIssueReviewLegacy, {});
  if (reviewLegacy !== undefined) project.gitlabIssueReviewLegacy = reviewLegacy;
  const diffReport = parseBoolean(candidate.gitlabIssueDiffReport, {});
  if (diffReport !== undefined) project.gitlabIssueDiffReport = diffReport;
};
