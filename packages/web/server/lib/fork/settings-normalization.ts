import { asNonEmptyString, isNumber, isRecord, isString } from '../shared/object-guards.js';


interface ForkProjectTarget {
  issuesDir?: string | null;
  autoDispatchIssues?: boolean;
  autoDispatchGitlabIssues?: boolean;
  gitlabIssueBranchPrefix?: string;
  gitlabIssueBotAccountId?: string;
  gitlabIssueTimeoutMinutes?: number;
  gitlabIssueReviewModel?: string;
  gitlabIssueReviewVariant?: string;
  gitlabIssueReviewAgent?: string;
  gitlabIssueSecondReview?: boolean;
  gitlabIssueAutoCloseNotAnIssue?: boolean;
  gitlabIssueVerifyCommand?: string;
  gitlabIssueTemplates?: { id: string; name: string; kind: 'bug' | 'feature' | null; body: string }[];
}

type GitlabIssueTemplateInput = {
  id?: unknown;
  name?: unknown;
  kind?: unknown;
  body?: unknown;
};

const issuesDirEscapesProject = (value: string): boolean =>
  /^[a-zA-Z]:[\\/]/.test(value)
  || value.startsWith('/')
  || value.startsWith('\\')
  || value.split(/[\\/]/).some((segment) => segment === '..' || /^\.\.\s[\s.]*$/.test(segment));

interface ForkProjectFieldsInput {
  issuesDir?: unknown;
  autoDispatchIssues?: unknown;
  autoDispatchGitlabIssues?: unknown;
  gitlabIssueBranchPrefix?: unknown;
  gitlabIssueBotAccountId?: unknown;
  gitlabIssueTimeoutMinutes?: unknown;
  gitlabIssueReviewModel?: unknown;
  gitlabIssueReviewVariant?: unknown;
  gitlabIssueReviewAgent?: unknown;
  gitlabIssueSecondReview?: unknown;
  gitlabIssueAutoCloseNotAnIssue?: unknown;
  gitlabIssueVerifyCommand?: unknown;
  gitlabIssueTemplates?: unknown;
}

export const applyForkProjectFields = (
  candidate: ForkProjectFieldsInput,
  project: ForkProjectTarget,
): void => {
  if (candidate.issuesDir !== undefined) {
    const issuesDir = asNonEmptyString(candidate.issuesDir);
    project.issuesDir = issuesDir && !issuesDirEscapesProject(issuesDir) ? issuesDir : null;
  }

  if (candidate.autoDispatchIssues === true) {
    project.autoDispatchIssues = true;
  }

  if (candidate.autoDispatchGitlabIssues === true) {
    project.autoDispatchGitlabIssues = true;
  }

  if (isString(candidate.gitlabIssueBranchPrefix)) {
    const prefix = candidate.gitlabIssueBranchPrefix.trim();
    if (prefix) project.gitlabIssueBranchPrefix = prefix;
  }
  if (isString(candidate.gitlabIssueBotAccountId)) {
    const accountId = candidate.gitlabIssueBotAccountId.trim();
    if (accountId) project.gitlabIssueBotAccountId = accountId;
  }
  const gitlabTimeout = candidate.gitlabIssueTimeoutMinutes;
  if (isNumber(gitlabTimeout) && Number.isFinite(gitlabTimeout)) {
    project.gitlabIssueTimeoutMinutes = gitlabTimeout;
  }
  if (isString(candidate.gitlabIssueReviewModel)) {
    const reviewModel = candidate.gitlabIssueReviewModel.trim();
    if (/^\S+\/\S+$/.test(reviewModel)) project.gitlabIssueReviewModel = reviewModel;
  }
  if (isString(candidate.gitlabIssueReviewVariant)) {
    const reviewVariant = candidate.gitlabIssueReviewVariant.trim();
    if (reviewVariant) project.gitlabIssueReviewVariant = reviewVariant;
  }
  if (isString(candidate.gitlabIssueReviewAgent)) {
    const reviewAgent = candidate.gitlabIssueReviewAgent.trim();
    if (reviewAgent) project.gitlabIssueReviewAgent = reviewAgent;
  }
  if (candidate.gitlabIssueSecondReview === true || candidate.gitlabIssueSecondReview === false) {
    project.gitlabIssueSecondReview = candidate.gitlabIssueSecondReview;
  }
  if (candidate.gitlabIssueAutoCloseNotAnIssue === true || candidate.gitlabIssueAutoCloseNotAnIssue === false) {
    project.gitlabIssueAutoCloseNotAnIssue = candidate.gitlabIssueAutoCloseNotAnIssue;
  }
  if (isString(candidate.gitlabIssueVerifyCommand)) {
    const verifyCommand = candidate.gitlabIssueVerifyCommand.trim().slice(0, 500);
    if (verifyCommand) project.gitlabIssueVerifyCommand = verifyCommand;
  }
  if (Array.isArray(candidate.gitlabIssueTemplates)) {
    const templates = candidate.gitlabIssueTemplates.slice(0, 50).flatMap((entry: GitlabIssueTemplateInput) => {
      if (!isRecord(entry)) return [];
      const id = asNonEmptyString(entry.id);
      const name = asNonEmptyString(entry.name);
      if (!id || !name) return [];
      const kind: 'bug' | 'feature' | null = entry.kind === 'bug' || entry.kind === 'feature' ? entry.kind : null;
      return [{ id, name, kind, body: isString(entry.body) ? entry.body : '' }];
    });
    const seen = new Set<string>();
    const unique = templates.filter((template) => {
      if (seen.has(template.id)) return false;
      seen.add(template.id);
      return true;
    });
    if (unique.length) project.gitlabIssueTemplates = unique;
  }
};
